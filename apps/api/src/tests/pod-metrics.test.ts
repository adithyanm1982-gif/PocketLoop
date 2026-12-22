import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resetRateLimits } from '../auth/middleware';
import { rows, world } from './helpers';

const URL = '/admin/pods/metrics';
const get = (w: Awaited<ReturnType<typeof world>>, url = URL, user: string | null = 'u1') =>
  w.app.inject({ method: 'GET', url, ...(user ? { headers: { 'x-test-user-id': user } } : {}) }).then((r) => ({ status: r.statusCode, body: r.json() as any }));

test('metrics on an empty DB: clean zeros/nulls, simulated true, no division by zero', async () => {
  const w = await world(1);
  const r = await get(w);
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.simulated, true);
  for (const k of ['attachRate', 'redemptionRate', 'expiryRate']) {
    assert.deepEqual(b[k], { value: 0, numerator: 0, denominator: 0, label: 'Simulated' });
  }
  assert.deepEqual(b.coinsBySource, { pool: 0, essentials: 0, label: 'Simulated' });
  assert.equal(b.podOrdersPerDay.total, 0); assert.deepEqual(b.podOrdersPerDay.perPod, []); assert.equal(b.podOrdersPerDay.observedDays, 1);
  assert.equal(b.avgPickTimeSec.value, null);
  assert.deepEqual(b.stockoutRate, { value: 0, numerator: 0, denominator: 0, label: 'Simulated' });
  assert.equal(b.shrinkagePct.value, 0);
  assert.equal(b.podCostPerOrderPaise.total, 0); assert.equal(b.podCostPerOrderPaise.label, 'Assumption');
  assert.equal(b.podCostPerOrderPaise.benchmarkPaise, 5000);
  assert.deepEqual(b.shopPayoutDisplay.perPod, []);
  assert.equal(JSON.stringify(b).includes('NaN') || JSON.stringify(b).includes('Infinity'), false);
  assert.equal((await get(w, `${URL}?pod_id=nope`)).status, 404);
  await w.close();
});

test('metrics from a seeded pod: exact attachRate, coins, pick time, shrinkage, payout and cost', async () => {
  const w = await world(1);
  const T = '2026-12-01T10:00:00.000Z';
  await w.db.run('INSERT INTO pods (id, name, gate, shop_name, created_at) VALUES (?, ?, ?, ?, ?)', ['pm1', 'Pod M1', 'Main Gate', 'Shop M1', T]);
  await w.db.run('INSERT INTO pod_skus (id, name, category, price_paise, created_at) VALUES (?, ?, ?, ?, ?)', ['sk1', 'Sku 1', 'Snacks', 1000, T]);
  await w.db.run("INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline) VALUES ('pool1', 'k', 'r', 'CLOSED', ?, ?)", [T, T]);
  const order = (id: string, state: string, pool: string | null, pick: string | null, pack: string | null) =>
    w.db.run('INSERT INTO pod_orders (id, user_id, pod_id, pool_id, total_paise, state, picking_at, packed_at, created_at) VALUES (?, ?, ?, ?, 1000, ?, ?, ?, ?)', [id, 'u1', 'pm1', pool, state, pick, pack, T]);
  await order('o1', 'DELIVERED', 'pool1', '2026-12-01T10:00:00.000Z', '2026-12-01T10:02:00.000Z'); // attached, 120 s
  await order('o2', 'DELIVERED', null, '2026-12-01T10:00:00.000Z', '2026-12-01T10:04:00.000Z'); // standalone, 240 s
  await order('o3', 'CANCELLED', 'pool1', null, null); // excluded everywhere
  const move = (id: string, qty: number, kind: string) =>
    w.db.run('INSERT INTO pod_stock_moves (id, pod_id, sku_id, qty, kind, ref_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, 'pm1', 'sk1', qty, kind, `ref:${id}`, T]);
  await move('m1', 100, 'RECEIVE'); // 100 x 1000 = 100000
  await move('m2', -5, 'AUDIT_ADJUST'); // 5000 lost -> 5 %
  const coin = (id: string, amount: number, kind: string, expires: string | null) =>
    w.db.run('INSERT INTO coin_entries (id, user_id, amount, kind, ref_key, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, 'u1', amount, kind, `ref:${id}`, expires, T]);
  await coin('c1', 10, 'DROP', '2999-01-01T00:00:00.000Z'); // POOL
  await coin('c2', 4, 'pod_purchase', '2999-01-01T00:00:00.000Z'); // ESSENTIALS
  await coin('c3', 6, 'DROP', '2000-01-01T00:00:00.000Z'); // POOL, already expired
  await coin('c4', -3, 'USED', null);
  assert.equal((await rows(w.db, 'SELECT id FROM pod_orders')).length, 3);

  const r = await get(w, `${URL}?pod_id=pm1`);
  assert.equal(r.status, 200);
  const b = r.body;
  assert.deepEqual(b.attachRate, { value: 0.5, numerator: 1, denominator: 2, label: 'Simulated' });
  assert.deepEqual(b.coinsBySource, { pool: 16, essentials: 4, label: 'Simulated' });
  assert.deepEqual(b.redemptionRate, { value: 0.15, numerator: 3, denominator: 20, label: 'Simulated' });
  assert.deepEqual(b.expiryRate, { value: 0.3, numerator: 6, denominator: 20, label: 'Simulated' });
  assert.equal(b.avgPickTimeSec.value, 180); assert.equal(b.avgPickTimeSec.sampleSize, 2);
  assert.equal(b.podOrdersPerDay.total, 2); assert.deepEqual(b.podOrdersPerDay.perPod, [{ pod_id: 'pm1', orders: 2, ordersPerDay: 2 }]);
  assert.equal(b.shrinkagePct.value, 5); assert.equal(b.shrinkagePct.shrinkLossPaise, 5000); assert.equal(b.shrinkagePct.receivedValuePaise, 100000);
  // payout = 500 x 2 delivered + 150000 shelf - (5000 loss - 2 % of 100000 = 2000 allowance) = 148000
  assert.equal(b.shopPayoutDisplay.label, 'Assumption');
  assert.deepEqual(b.shopPayoutDisplay.perPod[0], {
    pod_id: 'pm1', deliveredOrders: 2, pickFeePaise: 500, pickFeeTotalPaise: 1000, shelfFeeMonthPaise: 150000,
    shrinkagePct: 5, shrinkPenaltyAboveAllowancePaise: 3000, payoutPaise: 148000,
  });
  // cost = 500 pick + 150000 / (2 orders/day x 30) = 2500 shelf + 1500 rider + 5000 / 2 = 2500 shrink = 7000 vs 5000 benchmark
  assert.deepEqual(b.podCostPerOrderPaise.breakdown, { pickFeePaise: 500, shelfFeePerOrderPaise: 2500, riderSharePaise: 1500, shrinkLossPerOrderPaise: 2500 });
  assert.equal(b.podCostPerOrderPaise.total, 7000); assert.equal(b.podCostPerOrderPaise.deltaVsBenchmarkPaise, 2000);
  const custom = (await get(w, `${URL}?pod_id=pm1&benchmark_paise=8000&rider_share_paise=0`)).body;
  assert.equal(custom.podCostPerOrderPaise.total, 5500); assert.equal(custom.podCostPerOrderPaise.deltaVsBenchmarkPaise, -2500);
  assert.equal((await get(w, `${URL}?benchmark_paise=-1`)).status, 400);
  await w.close();
});

test('adminGuard blocks unauthenticated and non-admin requests', async () => {
  const w = await world(1);
  const prev = { mode: process.env.SWIGGY_MODE, env: process.env.NODE_ENV, demo: process.env.ALLOW_DEMO_ADMIN };
  try {
    assert.equal((await get(w, URL, null)).status, 401); // no signed-in user
    process.env.SWIGGY_MODE = 'staging'; delete process.env.ALLOW_DEMO_ADMIN; // not mock, no demo opt-in
    resetRateLimits();
    const staging = await get(w);
    assert.equal(staging.status, 403); assert.equal(staging.body.error, 'ADMIN_ONLY');
    process.env.SWIGGY_MODE = 'mock'; process.env.NODE_ENV = 'production';
    const prod = await get(w);
    assert.ok(prod.status === 401 || prod.status === 403); // production never allows the demo admin
    assert.notEqual(prod.body.simulated, true);
  } finally {
    for (const [k, v] of [['SWIGGY_MODE', prev.mode], ['NODE_ENV', prev.env], ['ALLOW_DEMO_ADMIN', prev.demo]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
  await w.close();
});
