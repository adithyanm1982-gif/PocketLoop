import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { createDb } from '../db/client';
import { migrate } from '../db/schema';
import { signSession } from '../auth/session';
import { wireInstamart } from '../mcp/instamart-wire';
import { registerCors } from '../cors';
import { registerPodRoutes } from '../pod/routes';
import { world } from './helpers';

const KEYS = ['NODE_ENV', 'SWIGGY_MODE', 'SHOP_STAFF_TOKEN', 'SWIGGY_INSTAMART_URL', 'ALLOW_DEMO_ADMIN', 'SESSION_SECRET'] as const;
async function withEnv<T>(set: Partial<Record<(typeof KEYS)[number], string>>, fn: () => Promise<T>): Promise<T> {
  const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, set);
  try { return await fn(); } finally { for (const k of KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } }
}

test('production: valid SHOP_STAFF_TOKEN opens GET /shop/orders, /admin/pods/seed stays 403', async () => {
  const w = await world(1);
  const bearer = await withEnv({ SESSION_SECRET: 's14c' }, async () => `Bearer ${signSession('u1')}`);
  await withEnv({ NODE_ENV: 'production', SWIGGY_MODE: 'mock', SESSION_SECRET: 's14c', SHOP_STAFF_TOKEN: 'staff-secret-14c' }, async () => {
    const inject = (method: 'GET' | 'POST', url: string, extra: Record<string, string> = {}) =>
      w.app.inject({ method, url, headers: { authorization: bearer, ...extra } });
    const ok = await inject('GET', '/shop/orders', { 'x-shop-staff-token': 'staff-secret-14c' });
    assert.equal(ok.statusCode, 200); assert.equal(ok.json().simulated, true);
    const seed = await inject('POST', '/admin/pods/seed', { 'x-shop-staff-token': 'staff-secret-14c' });
    assert.equal(seed.statusCode, 403); assert.equal(seed.json().error, 'ADMIN_ONLY');
  });
  await w.close();
});

test('production: wrong, missing or unconfigured shop staff token is 403 on /shop/orders; no session is 401', async () => {
  const w = await world(1);
  const bearer = await withEnv({ SESSION_SECRET: 's14c' }, async () => `Bearer ${signSession('u1')}`);
  const base = { NODE_ENV: 'production', SWIGGY_MODE: 'mock', SESSION_SECRET: 's14c' };
  const get = (extra: Record<string, string> = {}, auth = true) =>
    w.app.inject({ method: 'GET', url: '/shop/orders', headers: { ...(auth ? { authorization: bearer } : {}), ...extra } });
  await withEnv({ ...base, SHOP_STAFF_TOKEN: 'staff-secret-14c' }, async () => {
    assert.equal((await get({ 'x-shop-staff-token': 'wrong' })).statusCode, 403);
    assert.equal((await get()).statusCode, 403);
    assert.equal((await get({ 'x-shop-staff-token': 'staff-secret-14c' }, false)).statusCode, 401);
  });
  await withEnv(base, async () => { // SHOP_STAFF_TOKEN unset: even an empty/guessed header never matches
    assert.equal((await get({ 'x-shop-staff-token': '' })).statusCode, 403);
    assert.equal((await get({ 'x-shop-staff-token': 'undefined' })).statusCode, 403);
  });
  await w.close();
});

test('boots cleanly in mock mode with SWIGGY_INSTAMART_URL unset: no gateway, status disabled', async () => {
  await withEnv({ SWIGGY_MODE: 'mock', NODE_ENV: 'test' }, async () => {
    const db = await createDb('sqlite::memory:');
    await migrate(db);
    const app = Fastify();
    app.decorate('db', db);
    assert.equal(wireInstamart(app, db), null);
    registerPodRoutes(app);
    await app.ready();
    assert.equal(app.instamart, null);
    const r = await app.inject({ method: 'GET', url: '/pods/instamart/status' });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().enabled, false); assert.equal(r.json().allowRealOrders, false);
    await app.close(); await db.close();
  });
});

test('CORS: credentialed origin may send x-shop-staff-token and x-admin-demo (web calls /shop/* cross-origin on Render)', async () => {
  const prev = process.env.WEB_URL;
  process.env.WEB_URL = 'https://pocketloop-web.example.com/';
  const app = Fastify();
  registerCors(app);
  app.get('/health', async () => ({ ok: true }));
  try {
    const ok = await app.inject({ method: 'GET', url: '/health', headers: { origin: 'https://pocketloop-web.example.com' } });
    assert.equal(ok.headers['access-control-allow-origin'], 'https://pocketloop-web.example.com');
    assert.equal(ok.headers['access-control-allow-credentials'], 'true');
    const allowed = String(ok.headers['access-control-allow-headers']).toLowerCase().split(',').map((h) => h.trim());
    for (const h of ['x-shop-staff-token', 'x-admin-demo', 'idempotency-key']) assert.ok(allowed.includes(h), `missing ${h}`);
    const other = await app.inject({ method: 'GET', url: '/health', headers: { origin: 'https://evil.example.com' } });
    assert.equal(other.headers['access-control-allow-origin'], undefined); // exactly one origin
  } finally {
    if (prev === undefined) delete process.env.WEB_URL; else process.env.WEB_URL = prev;
    await app.close();
  }
});
