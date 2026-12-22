/**
 * Phase 20 (P1_1 + admin cluster visibility) focused tests:
 *  (a) student GET /pod-orders isolation + lifecycle   (b) partner-shop vs micro-dark-store labels
 *  (c) stock-ledger idempotency, low-stock alerts, pause/audit history   (d) shop staff vs student vs admin enforcement
 *  (e) admin pools list: clusterId + poolRestaurants (+ legacy fallback)
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMinutesIso } from '@pocketloop/shared';
import { signSession } from '../auth/session';
import { FULFILMENT_MODEL } from '../pod/model';
import { getPodOnHandBySku } from '../pod/repo';
import { seedPods } from '../pod/seed';
import { clusterOf } from '../pools/cluster';
import { joinPool } from '../pools/service';
import { DOSA, RID, rows, world, type J } from './helpers';

const POD = 'pod_main_gate';
const NOODLES = [{ sku_id: 'sku_noodles_4pk', qty: 2 }]; // 2 x 5600 = 11200
type W = Awaited<ReturnType<typeof world>>;

async function pw(users = 2) {
  const w = await world(users);
  await seedPods(w.db);
  const inj = (method: 'GET' | 'POST', url: string, user: string, headers: Record<string, string> = {}, payload?: J) =>
    w.app.inject({ method, url, headers: { 'x-test-user-id': user, ...headers }, ...(payload ? { payload } : {}) });
  const quote = async (u: string, items = NOODLES) => { const r = await w.http('POST', '/pod-orders', u, { pod_id: POD, items }); assert.equal(r.status, 201); return r.body.order.id as string; };
  const pay = async (u: string, id: string) => { const r = await w.http('POST', `/pod-orders/${id}/pay`, u); assert.equal(r.status, 200); return r.body; };
  const onHand = async (sku: string) => (await getPodOnHandBySku(w.db, POD, [sku])).get(sku)!;
  return { ...w, inj, quote, pay, onHand };
}

/* ------------------------------ (a) GET /pod-orders ------------------------------ */

test('P1_1(a): GET /pod-orders is scoped to the caller, newest first, filterable, and never leaks pickup hashes', async () => {
  const w = await pw();
  const a1 = await w.quote('u1'); const a2 = await w.quote('u1'); const a3 = await w.quote('u1'); const b1 = await w.quote('u2');
  await w.db.run('UPDATE pod_orders SET created_at = ? WHERE id = ?', ['2026-12-10T10:00:00.000Z', a1]);
  await w.db.run('UPDATE pod_orders SET created_at = ? WHERE id = ?', ['2026-12-11T10:00:00.000Z', a2]);
  await w.db.run('UPDATE pod_orders SET created_at = ? WHERE id = ?', ['2026-12-12T10:00:00.000Z', a3]);

  const list = await w.http('GET', '/pod-orders', 'u1');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.orders.map((o: J) => o.order.id), [a3, a2, a1], 'newest first');
  assert.ok(!list.body.orders.some((o: J) => o.order.id === b1), "another student's order never appears");
  assert.equal(list.body.simulated, true);

  const paid = await w.pay('u1', a3); // pay returns the code exactly once
  assert.match(paid.pickupCode, /^\d{6}$/);
  assert.equal((await w.http('POST', `/pod-orders/${a2}/cancel`, 'u1')).status, 200);
  const after = await w.http('GET', '/pod-orders', 'u1');
  const states = Object.fromEntries(after.body.orders.map((o: J) => [o.order.id, o.state]));
  assert.deepEqual(states, { [a3]: 'PAID', [a2]: 'CANCELLED', [a1]: 'QUOTED' });
  assert.ok(!after.raw.includes('pickup_code_hash') && !after.raw.includes(paid.pickupCode), 'no hash or plaintext code in history');
  assert.equal(after.body.orders.find((o: J) => o.order.id === a3).pickupCodeAvailable, true);

  assert.deepEqual((await w.http('GET', '/pod-orders?state=PAID', 'u1')).body.orders.map((o: J) => o.order.id), [a3]);
  assert.equal((await w.http('GET', '/pod-orders?limit=2', 'u1')).body.orders.length, 2);
  assert.equal((await w.http('GET', '/pod-orders?state=NOPE', 'u1')).status, 400);
  assert.equal((await w.http('GET', '/pod-orders?limit=0', 'u1')).status, 400);
  assert.equal((await w.http('GET', '/pod-orders?user_id=u2', 'u1')).status, 400, 'no way to ask for someone else');
  assert.deepEqual((await w.http('GET', '/pod-orders', 'u2')).body.orders.map((o: J) => o.order.id), [b1]);
  assert.equal((await w.http('GET', `/pod-orders/${a3}`, 'u2')).status, 404, 'detail is owner-only too');
  assert.equal((await w.app.inject({ method: 'GET', url: '/pod-orders' })).statusCode, 401);
  await w.close();
});

test('P1_1(a): pool_id filter only ever matches the caller\'s own pod orders', async () => {
  const w = await pw();
  const now = new Date().toISOString();
  await w.db.run("INSERT INTO pools (id,key,restaurant_id,state,opened_at,deadline) VALUES ('pl1','main gate|cl_main_gate','rst_gate1_tiffins','OPEN',?,?)", [now, addMinutesIso(now, 15)]);
  const mine = await w.quote('u1'); const theirs = await w.quote('u2');
  await w.db.run("UPDATE pod_orders SET pool_id = 'pl1' WHERE id IN (?, ?)", [mine, theirs]);
  const r = await w.http('GET', '/pod-orders?pool_id=pl1', 'u1');
  assert.deepEqual(r.body.orders.map((o: J) => o.order.id), [mine]);
  await w.close();
});

/* ------------------------------ (b) fulfilment model labels ------------------------------ */

test('P1_1(b): every pod payload labels the simulated partner shop and the proposed (not live) micro-dark-store; old fields stay', async () => {
  const w = await pw(1);
  const f = FULFILMENT_MODEL;
  assert.equal(f.current, 'SIMULATED_PARTNER_SHOP'); assert.equal(f.proposed, 'SWIGGY_MICRO_DARK_STORE'); assert.equal(f.live, false);
  const isLabelled = (o: J) => { assert.equal(o.fulfilment.current, 'SIMULATED_PARTNER_SHOP'); assert.equal(o.fulfilment.proposed, 'SWIGGY_MICRO_DARK_STORE'); assert.equal(o.fulfilment.live, false); assert.match(o.fulfilment.proposedLabel, /Proposed.*not live/); };

  const pods = (await w.http('GET', '/pods', 'u1')).body;
  isLabelled(pods); assert.equal(pods.simulated, true);
  assert.ok(pods.pods.every((p: J) => p.fulfilment_model === 'SIMULATED_PARTNER_SHOP' && p.simulated === true && /Simulated/.test(p.shop_name)), 'legacy fields intact');

  const cat = (await w.http('GET', `/pods/${POD}/catalog`, 'u1')).body;
  isLabelled(cat); assert.equal(cat.pod.fulfilment_model, 'SIMULATED_PARTNER_SHOP'); assert.ok(cat.items.length > 0 && 'on_hand' in cat.items[0]);

  const id = await w.quote('u1'); await w.pay('u1', id);
  isLabelled((await w.http('GET', `/pod-orders/${id}`, 'u1')).body);
  isLabelled((await w.http('GET', '/pod-orders', 'u1')).body.orders[0]);
  const q = (await w.http('GET', '/shop/orders', 'u1')).body;
  isLabelled(q.orders[0]);
  await w.http('POST', `/shop/orders/${id}/scan`, 'u1', { sku_id: 'sku_noodles_4pk' });
  const packed = await w.http('POST', `/shop/orders/${id}/scan`, 'u1', { sku_id: 'sku_noodles_4pk' });
  assert.equal(packed.body.order.state, 'PACKED'); isLabelled(packed.body.order);
  isLabelled((await w.http('POST', `/admin/pod-orders/${id}/handoff`, 'u1')).body);
  isLabelled((await w.http('POST', `/admin/pod-orders/${id}/deliver`, 'u1')).body);
  isLabelled((await w.http('GET', '/admin/pods/metrics', 'u1')).body);
  isLabelled((await w.http('GET', '/shop/audits', 'u1')).body);
  isLabelled((await w.http('GET', '/shop/stock/alerts', 'u1')).body);
  await w.close();
});

/* ------------------------------ (c) ledger idempotency, alerts, pause/audit ------------------------------ */

test('P1_1(c): stock moves are idempotent (pay / cancel / receive replays) and on_hand always equals SUM(ledger)', async () => {
  const w = await pw(1);
  const before = await w.onHand('sku_noodles_4pk');
  const id = await w.quote('u1');
  await w.pay('u1', id);
  const replay = await w.http('POST', `/pod-orders/${id}/pay`, 'u1');
  assert.equal(replay.body.replayed, true); assert.equal(replay.body.pickupCode, null, 'code is returned once');
  assert.equal(await w.onHand('sku_noodles_4pk'), before - 2, 'replayed pay picks once');
  assert.equal((await rows(w.db, "SELECT * FROM pod_stock_moves WHERE ref_key = ?", [`pick:${id}:sku_noodles_4pk`])).length, 1);

  await w.http('POST', `/pod-orders/${id}/cancel`, 'u1');
  await w.http('POST', `/pod-orders/${id}/cancel`, 'u1');
  assert.equal(await w.onHand('sku_noodles_4pk'), before, 'cancel restocks exactly once');
  assert.equal((await rows(w.db, "SELECT * FROM pod_stock_moves WHERE ref_key = ?", [`restock:${id}:sku_noodles_4pk`])).length, 1);

  // Receive with an Idempotency-Key: the replay appends nothing.
  await w.inj('POST', '/admin/pods/pod_main_gate/inject-variance', 'u1', {}, { sku_id: 'sku_noodles_4pk', drop_qty: 6, key: 'k-drop' });
  const afterDrop = await w.onHand('sku_noodles_4pk');
  const rec = { pod_id: POD, items: [{ sku_id: 'sku_noodles_4pk', qty: 3 }] };
  const r1 = await w.inj('POST', '/shop/stock/receive', 'u1', { 'idempotency-key': 'recv-1' }, rec);
  assert.equal(r1.statusCode, 200, r1.body); assert.equal(r1.json().items[0].added, 3);
  const r2 = await w.inj('POST', '/shop/stock/receive', 'u1', { 'idempotency-key': 'recv-1' }, rec);
  assert.equal(r2.statusCode, 200);
  assert.equal(await w.onHand('sku_noodles_4pk'), afterDrop + 3, 'replay did not receive twice');
  // Same ref_key straight into the ledger is a no-op too (ON CONFLICT DO NOTHING).
  const again = await w.inj('POST', '/admin/pods/pod_main_gate/inject-variance', 'u1', {}, { sku_id: 'sku_noodles_4pk', drop_qty: 1, key: 'k-drop' });
  assert.equal(again.json().injected_delta, 0); assert.equal(again.json().replayed, true);

  const sum = (await rows(w.db, "SELECT SUM(qty) AS s FROM pod_stock_moves WHERE pod_id = ? AND sku_id = 'sku_noodles_4pk'", [POD]))[0]!.s;
  assert.equal(Number(sum), await w.onHand('sku_noodles_4pk'));
  await w.close();
});

test('P1_1(c): shop stock alerts list OUT/LOW SKUs from the same ledger as the student catalog, and clear after a receive', async () => {
  const w = await pw(1);
  const get = async (q = '') => (await w.http('GET', `/shop/stock/alerts${q}`, 'u1'));
  let a = (await get(`?pod_id=${POD}`)).body.pods[0];
  assert.equal(a.pod_id, POD); assert.equal(a.pod_status, 'ACTIVE'); assert.equal(a.low_stock_max, 3);
  const bySku = Object.fromEntries(a.alerts.map((x: J) => [x.sku_id, x]));
  assert.equal(bySku.sku_highlighters.level, 'LOW'); assert.equal(bySku.sku_highlighters.on_hand, 2);
  assert.equal(bySku.sku_energy_drink.level, 'LOW');
  const cat = (await w.http('GET', `/pods/${POD}/catalog`, 'u1')).body.items;
  const catLow = cat.filter((i: J) => i.low_stock).map((i: J) => i.sku_id).sort();
  assert.deepEqual(a.alerts.filter((x: J) => x.level === 'LOW').map((x: J) => x.sku_id).sort(), catLow, 'same low-stock rule as the catalog');
  assert.equal(a.alert_count, a.alerts.length);

  await w.inj('POST', `/admin/pods/${POD}/inject-variance`, 'u1', {}, { sku_id: 'sku_highlighters', drop_qty: 50 });
  a = (await get(`?pod_id=${POD}`)).body.pods[0];
  const out = a.alerts.find((x: J) => x.sku_id === 'sku_highlighters');
  assert.equal(out.level, 'OUT'); assert.equal(out.on_hand, 0); assert.equal(out.suggested_receive_qty, out.max_allowed);

  const ok = await w.inj('POST', '/shop/stock/receive', 'u1', {}, { pod_id: POD, items: [{ sku_id: 'sku_highlighters', qty: out.suggested_receive_qty }] });
  assert.equal(ok.statusCode, 200, 'the suggested quantity is what receive accepts');
  a = (await get(`?pod_id=${POD}`)).body.pods[0];
  assert.ok(!a.alerts.some((x: J) => x.sku_id === 'sku_highlighters'));

  assert.equal((await get()).body.pods.length, 2, 'no pod_id = every pod');
  assert.equal((await get('?pod_id=nope')).status, 404);
  assert.equal((await get('?bogus=1')).status, 400);
  await w.close();
});

test('P1_1(c): two consecutive severe audits pause the pod; history is kept, ordering holds, and unpause is a state-guarded replay', async () => {
  const w = await pw(1);
  const severe = async () => {
    const exp = await w.onHand('sku_chips');
    const r = await w.http('POST', '/shop/audit', 'u1', { pod_id: POD, counted: [{ sku_id: 'sku_chips', qty: Math.floor(exp * 0.5) }] });
    assert.equal(r.status, 200, r.raw); return r.body;
  };
  const first = await severe();
  assert.equal(first.flagged, true); assert.equal(first.pod_paused, false, 'one severe audit does not pause');
  const second = await severe();
  assert.equal(second.pod_paused, true);
  assert.equal((await rows(w.db, 'SELECT status FROM pods WHERE id = ?', [POD]))[0]!.status, 'PAUSED');

  const hist = (await w.http('GET', `/shop/audits?pod_id=${POD}`, 'u1')).body.audits;
  assert.equal(hist.length, 2); assert.deepEqual(new Set(hist.map((h: J) => h.id)), new Set([second.audit_id, first.audit_id]));
  assert.ok(hist[0].created_at >= hist[1].created_at, 'newest first');
  assert.ok(hist.every((h: J) => h.flagged && h.variance_pct > 5));

  // Paused pod: hidden from students, refuses purchases, still visible to shop alerts, receiving still allowed.
  assert.ok(!(await w.http('GET', '/pods', 'u1')).body.pods.some((p: J) => p.id === POD));
  assert.equal((await w.http('POST', '/pod-orders', 'u1', { pod_id: POD, items: NOODLES })).status, 409);
  assert.equal((await w.http('GET', `/shop/stock/alerts?pod_id=${POD}`, 'u1')).body.pods[0].pod_status, 'PAUSED');

  const up = await w.http('POST', `/admin/pods/${POD}/unpause`, 'u1');
  assert.equal(up.body.pod.status, 'ACTIVE'); assert.equal(up.body.replayed, false);
  assert.equal((await w.http('POST', `/admin/pods/${POD}/unpause`, 'u1')).body.replayed, true);
  assert.equal((await rows(w.db, 'SELECT id FROM pod_audits WHERE pod_id = ?', [POD])).length, 2, 'audit history untouched by unpause');
  assert.equal((await w.http('POST', '/pod-orders', 'u1', { pod_id: POD, items: NOODLES })).status, 201);
  await w.close();
});

/* ------------------------------ (d) role enforcement ------------------------------ */

const KEYS = ['NODE_ENV', 'SWIGGY_MODE', 'SHOP_STAFF_TOKEN', 'ALLOW_DEMO_ADMIN', 'SESSION_SECRET'] as const;
async function withEnv<T>(set: Partial<Record<(typeof KEYS)[number], string>>, fn: () => Promise<T>): Promise<T> {
  const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, set);
  try { return await fn(); } finally { for (const k of KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } }
}

test('P1_1(d): in production a student is 403 on /shop and /admin, shop staff opens /shop only, and student routes need no staff token', async () => {
  const w = await pw(1);
  const bearer = await withEnv({ SESSION_SECRET: 's20' }, async () => `Bearer ${signSession('u1')}`);
  const env = { NODE_ENV: 'production', SWIGGY_MODE: 'mock', SESSION_SECRET: 's20', SHOP_STAFF_TOKEN: 'staff-secret-20' };
  await withEnv(env, async () => {
    const call = (method: 'GET' | 'POST', url: string, extra: Record<string, string> = {}, payload?: J, auth = true) =>
      w.app.inject({ method, url, headers: { ...(auth ? { authorization: bearer } : {}), ...extra }, ...(payload ? { payload } : {}) });
    const staff = { 'x-shop-staff-token': 'staff-secret-20' };
    const shopCalls: Array<['GET' | 'POST', string, J?]> = [
      ['GET', '/shop/orders'], ['GET', '/shop/audits'], ['GET', '/shop/stock/alerts'],
      ['POST', '/shop/stock/receive', { pod_id: POD, items: [{ sku_id: 'sku_chips', qty: 1 }] }],
      ['POST', '/shop/audit', { pod_id: POD, counted: [{ sku_id: 'sku_chips', qty: 1 }] }],
    ];
    for (const [m, u, b] of shopCalls) {
      assert.equal((await call(m, u, {}, b)).statusCode, 403, `student ${u}`);
      assert.equal((await call(m, u, { 'x-shop-staff-token': 'wrong' }, b)).statusCode, 403, `wrong token ${u}`);
      assert.equal((await call(m, u, staff, b, false)).statusCode, 401, `token without session ${u}`);
    }
    assert.equal((await call('GET', '/shop/orders', staff)).statusCode, 200);
    assert.equal((await call('GET', '/shop/stock/alerts', staff)).statusCode, 200);
    for (const [m, u] of [['POST', '/admin/pods/seed'], ['POST', `/admin/pods/${POD}/unpause`], ['GET', '/admin/pods/metrics'], ['GET', '/admin/pools']] as const) {
      assert.equal((await call(m, u, {})).statusCode, 403, `student ${u}`);
      assert.equal((await call(m, u, staff)).statusCode, 403, `staff token never opens ${u}`);
    }
    // Student-facing routes: session only.
    assert.equal((await call('GET', '/pod-orders')).statusCode, 200);
    assert.equal((await call('GET', '/pods', {}, undefined, false)).statusCode, 200, 'catalog is public');
    assert.equal((await call('GET', '/pod-orders', {}, undefined, false)).statusCode, 401);
  });
  await w.close();
});

/* ------------------------------ (e) admin pools: cluster visibility ------------------------------ */

test('P1_1(e): GET /admin/pools shows clusterId, poolRestaurants and restaurantCount; legacy rows fall back to the anchor restaurant', async () => {
  const w = await world(3);
  const base = '2026-12-16T10:00:00.000Z';
  await joinPool(w.db, w.gw, { userId: 'u1', restaurantId: RID, items: DOSA, fallback: 'SOLO', now: new Date(base) });
  await joinPool(w.db, w.gw, { userId: 'u2', restaurantId: 'rst_night_owl_rolls', items: [{ itemId: 'itm_no_001', quantity: 1 }], fallback: 'SOLO', now: new Date(base) });

  // Legacy rows: no cluster_id, no member restaurant_id; plus a pool whose only member cancelled.
  await w.db.run("INSERT INTO pools (id,key,restaurant_id,state,opened_at,deadline) VALUES ('legacy','main gate|rst_biryani_blvd','rst_biryani_blvd','PAYING',?,?)", [base, addMinutesIso(base, 15)]);
  await w.db.run("INSERT INTO members (id,pool_id,user_id,items_json,quoted_paise,fallback,state) VALUES ('lm1','legacy','u3','[]',100,'SOLO','AWAITING_PAYMENT')");
  await w.db.run("INSERT INTO pools (id,key,restaurant_id,state,opened_at,deadline) VALUES ('empty','north gate|rst_campus_wok','rst_campus_wok','OPEN',?,?)", [base, addMinutesIso(base, 15)]);
  await w.db.run("INSERT INTO members (id,pool_id,user_id,items_json,quoted_paise,fallback,state) VALUES ('lm2','empty','u3','[]',100,'SOLO','CANCELLED')");

  const r = await w.http('GET', '/admin/pools', 'u1');
  assert.equal(r.status, 200);
  const byId = Object.fromEntries(r.body.pools.map((p: J) => [p.id, p]));
  const live = r.body.pools.find((p: J) => p.restaurantId === RID && p.id !== 'legacy');
  assert.equal(live.clusterId, clusterOf(RID));
  assert.deepEqual(live.poolRestaurants.map((x: J) => x.restaurantId).sort(), ['rst_gate1_tiffins', 'rst_night_owl_rolls']);
  assert.ok(live.poolRestaurants.every((x: J) => typeof x.restaurantName === 'string' && x.restaurantName.length > 0));
  assert.equal(live.restaurantCount, 2); assert.equal(live.memberCount, 2);
  assert.deepEqual(live.members.map((m: J) => m.restaurantId).sort(), ['rst_gate1_tiffins', 'rst_night_owl_rolls']);
  for (const k of ['id', 'key', 'restaurantId', 'state', 'deadline', 'members', 'memberCount']) assert.ok(k in live, `legacy field ${k}`);
  assert.ok(!r.raw.includes('"user_id"') && !r.raw.includes('"userId"'), 'still no user ids');

  assert.equal(byId.legacy.clusterId, clusterOf('rst_biryani_blvd'), 'NULL cluster_id falls back to the anchor restaurant\'s cluster');
  assert.deepEqual(byId.legacy.poolRestaurants.map((x: J) => x.restaurantId), ['rst_biryani_blvd']);
  assert.equal(byId.legacy.members[0].restaurantId, 'rst_biryani_blvd');
  assert.equal(byId.legacy.restaurantCount, 1);
  assert.deepEqual(byId.empty.poolRestaurants.map((x: J) => x.restaurantId), ['rst_campus_wok'], 'no live members: still the anchor');
  assert.equal(byId.empty.memberCount, 0);
  await w.close();
});
