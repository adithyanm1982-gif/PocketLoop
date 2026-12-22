import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nowIso } from '@pocketloop/shared';
import type { Db } from '../db/client';
import { seedPods } from '../pod/seed';
import { resetRateLimits } from '../auth/middleware';
import { rows, world } from './helpers';

const MAIN = 'pod_main_gate';
const ITEMS = [{ sku_id: 'sku_noodles_4pk', qty: 2 }]; // 11200 paise, above the 9900 minimum basket

async function pool(db: Db, id: string, user: string) {
  await db.run('INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline) VALUES (?, ?, ?, ?, ?, ?)',
    [id, `main gate|rst_${id}`, 'rst_x', 'OPEN', nowIso(), new Date(Date.now() + 900_000).toISOString()]);
  await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, ?, ?, '[]', 100, 'CANCEL', 'JOINED')", [`m_${id}_${user}`, id, user]);
}

test('GET /pod-orders: own orders only, newest first, no pickup_code_hash, ?pool_id= and ?state= filter', async () => {
  const w = await world(2);
  await seedPods(w.db);
  const make = async (user: string) => { const r = await w.http('POST', '/pod-orders', user, { pod_id: MAIN, items: ITEMS }); assert.equal(r.status, 201); return r.body.order.id as string; };
  const a = await make('u1'); const b = await make('u1'); const c = await make('u1'); const other = await make('u2');
  await w.db.run('UPDATE pod_orders SET created_at = ? WHERE id = ?', ['2026-01-01T00:00:01.000Z', a]);
  await w.db.run('UPDATE pod_orders SET created_at = ? WHERE id = ?', ['2026-01-01T00:00:02.000Z', b]);
  await w.db.run('UPDATE pod_orders SET created_at = ? WHERE id = ?', ['2026-01-01T00:00:03.000Z', c]);
  await w.http('POST', `/pod-orders/${a}/pay`, 'u1'); // a gets a pickup code hash
  const list = await w.http('GET', '/pod-orders', 'u1');
  assert.equal(list.status, 200); assert.equal(list.body.simulated, true);
  assert.deepEqual(list.body.orders.map((o: any) => o.order.id), [c, b, a]); // newest first, never u2's order
  assert.equal(list.body.orders.some((o: any) => o.order.id === other), false);
  assert.equal(list.raw.includes('pickup_code_hash'), false);
  const paid = list.body.orders.find((o: any) => o.order.id === a);
  assert.equal(paid.state, 'PAID'); assert.equal(paid.pickupCodeAvailable, true);
  assert.deepEqual(Object.keys(paid).sort(), ['awaitingStudentChoice', 'coinPreview', 'fulfilment', 'items', 'order', 'pickupCodeAvailable', 'poolState', 'pool_id', 'simulated', 'state']);
  assert.deepEqual((await w.http('GET', '/pod-orders?state=PAID', 'u1')).body.orders.map((o: any) => o.order.id), [a]);
  assert.equal((await w.http('GET', '/pod-orders?limit=2', 'u1')).body.orders.length, 2);
  assert.equal((await w.http('GET', '/pod-orders?limit=51', 'u1')).status, 400);
  assert.equal((await w.http('GET', '/pod-orders?state=NOPE', 'u1')).status, 400);
  await pool(w.db, 'p_open', 'u1');
  assert.equal((await w.http('POST', `/pod-orders/${b}/attach-pool`, 'u1', { pool_id: 'p_open' })).status, 200);
  const byPool = await w.http('GET', '/pod-orders?pool_id=p_open', 'u1');
  assert.deepEqual(byPool.body.orders.map((o: any) => o.order.id), [b]); assert.equal(byPool.body.orders[0].poolState, 'OPEN');
  assert.equal((await w.http('GET', '/pod-orders?pool_id=pool_missing', 'u1')).body.orders.length, 0);
  assert.equal((await w.http('GET', '/pod-orders', 'u2')).body.orders.length, 1);
  assert.equal((await w.app.inject({ method: 'GET', url: '/pod-orders' })).statusCode, 401);
  await w.close();
});

test('POST /admin/pods/:id/unpause: PAUSED -> ACTIVE, replay is a no-op, students can order again, unknown pod 404', async () => {
  const w = await world(1);
  await seedPods(w.db);
  await w.db.run("UPDATE pods SET status = 'PAUSED' WHERE id = ?", [MAIN]);
  assert.equal((await w.http('POST', '/pod-orders', 'u1', { pod_id: MAIN, items: ITEMS })).body.error, 'POD_PAUSED');
  const a = await w.http('POST', `/admin/pods/${MAIN}/unpause`, 'u1');
  assert.equal(a.status, 200); assert.equal(a.body.replayed, false); assert.equal(a.body.simulated, true);
  assert.deepEqual(Object.keys(a.body.pod).sort(), ['gate', 'id', 'name', 'shop_name', 'status']);
  assert.equal(a.body.pod.status, 'ACTIVE');
  assert.equal((await rows(w.db, 'SELECT status FROM pods WHERE id = ?', [MAIN]))[0]!.status, 'ACTIVE');
  const b = await w.http('POST', `/admin/pods/${MAIN}/unpause`, 'u1');
  assert.equal(b.status, 200); assert.equal(b.body.replayed, true); assert.equal(b.body.pod.status, 'ACTIVE');
  assert.equal((await w.http('POST', '/pod-orders', 'u1', { pod_id: MAIN, items: ITEMS })).status, 201);
  const nope = await w.http('POST', '/admin/pods/nope/unpause', 'u1');
  assert.equal(nope.status, 404); assert.equal(nope.body.error, 'POD_NOT_FOUND');
  await w.close();
});

test('POST /admin/pods/:id/unpause: signed-out is 401, signed-in non-demo-admin is 403 and nothing changes', async () => {
  const w = await world(1);
  await seedPods(w.db);
  await w.db.run("UPDATE pods SET status = 'PAUSED' WHERE id = ?", [MAIN]);
  const prev = { mode: process.env.SWIGGY_MODE, demo: process.env.ALLOW_DEMO_ADMIN };
  try {
    assert.equal((await w.app.inject({ method: 'POST', url: `/admin/pods/${MAIN}/unpause` })).statusCode, 401);
    process.env.SWIGGY_MODE = 'staging'; delete process.env.ALLOW_DEMO_ADMIN; resetRateLimits();
    const r = await w.http('POST', `/admin/pods/${MAIN}/unpause`, 'u1');
    assert.equal(r.status, 403); assert.equal(r.body.error, 'ADMIN_ONLY'); // signed in, but neither mock mode nor the demo-admin opt-in
    assert.equal((await rows(w.db, 'SELECT status FROM pods WHERE id = ?', [MAIN]))[0]!.status, 'PAUSED');
  } finally {
    for (const [k, v] of [['SWIGGY_MODE', prev.mode], ['ALLOW_DEMO_ADMIN', prev.demo]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  await w.close();
});
