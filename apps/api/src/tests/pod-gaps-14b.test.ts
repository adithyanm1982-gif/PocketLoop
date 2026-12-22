import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedPods } from '../pod/seed';
import { resetRateLimits } from '../auth/middleware';
import { rows, world } from './helpers';

const MAIN = 'pod_main_gate';
const get = (w: Awaited<ReturnType<typeof world>>, url: string, user: string | null = 'u1') =>
  w.app.inject({ method: 'GET', url, ...(user ? { headers: { 'x-test-user-id': user } } : {}) }).then((r) => ({ status: r.statusCode, body: r.json() as any }));

test('GET /shop/audits: newest-first, scoped by ?pod_id=, tolerant of bad JSON, strict query, 401/403 guarded', async () => {
  const w = await world(1);
  await seedPods(w.db);
  const T = '2026-12-01T10:00:00.000Z';
  const T2 = '2026-12-02T10:00:00.000Z';
  const ins = (id: string, pod: string, counted: string, expected: string, pct: number, flagged: number, at: string) =>
    w.db.run('INSERT INTO pod_audits (id, pod_id, counted_json, expected_json, variance_pct, flagged, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, pod, counted, expected, pct, flagged, at]);
  await ins('a1', MAIN, '{"sku_x":5}', '{"sku_x":5}', 0, 0, T);
  await ins('a2', MAIN, '{"sku_x":3}', '{"sku_x":5}', 40, 1, T2);
  await ins('a3', MAIN, 'not json', '[1,2]', 1, 0, T2); // same timestamp: id DESC puts a3 before a2
  const other = (await rows(w.db, 'SELECT id FROM pods WHERE id <> ? LIMIT 1', [MAIN]))[0];
  if (other) await ins('a4', other.id, '{}', '{}', 0, 0, T2);

  const r = await get(w, `/shop/audits?pod_id=${MAIN}`);
  assert.equal(r.status, 200); assert.equal(r.body.simulated, true);
  assert.deepEqual(r.body.audits.map((a: any) => a.id), ['a3', 'a2', 'a1']);
  assert.deepEqual(r.body.audits[0].counted, {}); assert.deepEqual(r.body.audits[0].expected, {}); // malformed JSON -> {}
  assert.equal(r.body.audits[1].flagged, true); assert.equal(r.body.audits[1].variance_pct, 40);
  assert.deepEqual(r.body.audits[1].counted, { sku_x: 3 });
  assert.deepEqual(Object.keys(r.body.audits[1]).sort(), ['counted', 'created_at', 'expected', 'flagged', 'id', 'pod_id', 'variance_pct']);
  assert.equal((await get(w, `/shop/audits?pod_id=${MAIN}&limit=1`)).body.audits.length, 1);
  if (other) assert.equal((await get(w, '/shop/audits')).body.audits.length, 4);
  for (const bad of ['limit=0', 'limit=101', 'limit=abc', 'bogus=1']) assert.equal((await get(w, `/shop/audits?${bad}`)).status, 400, bad);

  assert.equal((await get(w, '/shop/audits', null)).status, 401);
  const prev = { mode: process.env.SWIGGY_MODE, demo: process.env.ALLOW_DEMO_ADMIN };
  try {
    process.env.SWIGGY_MODE = 'staging'; delete process.env.ALLOW_DEMO_ADMIN; resetRateLimits();
    assert.equal((await get(w, '/shop/audits')).status, 403);
  } finally {
    for (const [k, v] of [['SWIGGY_MODE', prev.mode], ['ALLOW_DEMO_ADMIN', prev.demo]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  await w.close();
});

test('INSUFFICIENT_STOCK quote logs one pod_quote_rejections row and drives live stockoutRate', async () => {
  const w = await world(1);
  await seedPods(w.db);
  const items = [{ sku_id: 'sku_noodles_4pk', qty: 2 }];
  assert.equal((await w.http('POST', '/pod-orders', 'u1', { pod_id: MAIN, items })).status, 201); // 1 non-cancelled order
  const short = await w.http('POST', '/pod-orders', 'u1', { pod_id: MAIN, items: [{ sku_id: 'sku_noodles_4pk', qty: 100000 }] });
  assert.equal(short.status, 409); assert.equal(short.body.error, 'INSUFFICIENT_STOCK'); // response unchanged
  const log = await rows(w.db, 'SELECT pod_id, user_id, reason FROM pod_quote_rejections');
  assert.deepEqual(log, [{ pod_id: MAIN, user_id: 'u1', reason: 'INSUFFICIENT_STOCK' }]);
  const m = await get(w, '/admin/pods/metrics');
  assert.deepEqual(m.body.stockoutRate, { value: 0.5, numerator: 1, denominator: 2, label: 'Simulated' }); // 1 / (1 + 1)
  const scoped = await get(w, `/admin/pods/metrics?pod_id=${MAIN}`);
  assert.equal(scoped.body.stockoutRate.numerator, 1);
  await w.close();
});

test('empty DB: stockoutRate is 0 with denominator 0 (no NaN)', async () => {
  const w = await world(1);
  const m = await get(w, '/admin/pods/metrics');
  assert.equal(m.status, 200);
  assert.deepEqual(m.body.stockoutRate, { value: 0, numerator: 0, denominator: 0, label: 'Simulated' });
  assert.equal(JSON.stringify(m.body).includes('NaN'), false);
  await w.close();
});
