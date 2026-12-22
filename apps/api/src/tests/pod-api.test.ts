import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POD_COIN_MAX_PER_ORDER, POD_MIN_BASKET_PAISE, nowIso } from '@pocketloop/shared';
import type { Db } from '../db/client';
import { getPodOnHandBySku } from '../pod/repo';
import { seedPods } from '../pod/seed';
import { podOrdersAwaitingChoice, verifyPodPickupCode } from '../pod/service';
import { tick } from '../pools/state-machine';
import { addUser, rows, world, type J } from './helpers';

const POD = 'pod_main_gate';
const NORTH = 'pod_north_hostel';
// Prices (paise): chips 2000 (earn), water 2000 (no earn), energy 12500 (no earn), desk lamp 24900 (earn), noodles4 5600 (earn).
async function pw(users = 2) {
  const w = await world(users);
  await seedPods(w.db);
  const order = async (u: string, items: { sku_id: string; qty: number }[], pod = POD) => w.http('POST', '/pod-orders', u, { pod_id: pod, items });
  const paid = async (u = 'u1', items = [{ sku_id: 'sku_noodles_4pk', qty: 2 }]) => {
    const o = await order(u, items); assert.equal(o.status, 201);
    const p = await w.http('POST', `/pod-orders/${o.body.order.id}/pay`, u); assert.equal(p.status, 200);
    return { id: o.body.order.id as string, code: p.body.pickupCode as string };
  };
  const onHand = async (sku: string, pod = POD) => (await getPodOnHandBySku(w.db, pod, [sku])).get(sku)!;
  return { ...w, order, paid, onHand };
}
/** Inserts a pool at `gate` with `state` and (optionally) `user` as a JOINED member. */
async function pool(db: Db, id: string, state: string, user: string | null, gate = 'Main Gate', memberState = 'JOINED') {
  const now = nowIso();
  await db.run('INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline) VALUES (?, ?, ?, ?, ?, ?)',
    [id, `${gate.trim().toLowerCase()}|rst_${id}`, 'rst_x', state, now, new Date(Date.now() + 900_000).toISOString()]);
  if (user) await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, ?, ?, '[]', 100, 'CANCEL', ?)", [`m_${id}_${user}`, id, user, memberState]);
}

test('GET /pods hides PAUSED pods and filters by gate (case-insensitive, trimmed); catalog has live on_hand + boolean earn_coins', async () => {
  const w = await pw();
  const all = await w.http('GET', '/pods', 'u1');
  assert.equal(all.status, 200); assert.equal(all.body.simulated, true);
  assert.deepEqual(all.body.pods.map((p: J) => p.id).sort(), [POD, NORTH]);
  assert.equal(all.body.pods[0].shelf_fee_paise, 150000); assert.equal(all.body.pods[0].pick_fee_paise, 500); assert.equal(all.body.pods[0].simulated, true);
  assert.deepEqual((await w.http('GET', '/pods?gate=%20main%20GATE%20', 'u1')).body.pods.map((p: J) => p.id), [POD]);
  await w.db.run("UPDATE pods SET status = 'PAUSED' WHERE id = ?", [NORTH]);
  assert.deepEqual((await w.http('GET', '/pods', 'u1')).body.pods.map((p: J) => p.id), [POD]);
  assert.equal((await w.http('GET', '/pods?gate=North%20Hostel%20Gate', 'u1')).body.pods.length, 0);

  const cat = await w.http('GET', `/pods/${POD}/catalog`, 'u1');
  const by = Object.fromEntries(cat.body.items.map((i: J) => [i.sku_id, i]));
  assert.equal(by.sku_chips.on_hand, 60); assert.equal(by.sku_chips.earn_coins, true); assert.equal(by.sku_water_1l.earn_coins, false);
  assert.equal(by.sku_highlighters.on_hand, 2); assert.equal(by.sku_highlighters.low_stock, true); assert.equal(by.sku_highlighters.in_stock, true);
  assert.equal(by.sku_chips.low_stock, false);
  await w.db.run("INSERT INTO pod_stock_moves (id, pod_id, sku_id, qty, kind, ref_key, created_at) VALUES ('x1', ?, 'sku_highlighters', -2, 'ADJUST', 'x1', 'x')", [POD]);
  const again = (await w.http('GET', `/pods/${POD}/catalog`, 'u1')).body.items.find((i: J) => i.sku_id === 'sku_highlighters');
  assert.deepEqual([again.on_hand, again.low_stock, again.in_stock], [0, false, false]);
  assert.equal((await w.http('GET', `/pods/${NORTH}/catalog`, 'u1')).status, 404); // PAUSED
  assert.equal((await w.http('GET', '/pods/nope/catalog', 'u1')).status, 404);
  await w.close();
});

test('POST /pod-orders: auth, min basket, insufficient stock, duplicate aggregation, coin preview (earn_coins only, capped at 10)', async () => {
  const w = await pw();
  assert.equal((await w.app.inject({ method: 'POST', url: '/pod-orders', payload: {} })).statusCode, 401);
  assert.equal((await w.http('POST', '/pod-orders', 'u1', { pod_id: POD, items: [] })).status, 400); // Zod
  const low = await w.order('u1', [{ sku_id: 'sku_chips', qty: 2 }]); // 4000 < 9900
  assert.equal(low.status, 400); assert.equal(low.body.error, 'BELOW_MIN_BASKET'); assert.equal(low.body.minPaise, POD_MIN_BASKET_PAISE);
  const short = await w.order('u1', [{ sku_id: 'sku_highlighters', qty: 3 }, { sku_id: 'sku_chips', qty: 1 }]);
  assert.equal(short.status, 409); assert.equal(short.body.error, 'INSUFFICIENT_STOCK');
  assert.deepEqual(short.body.deficits, [{ skuId: 'sku_highlighters', requested: 3, available: 2, deficit: 1 }]);
  assert.equal((await w.order('u1', [{ sku_id: 'sku_nope', qty: 1 }])).status, 400);
  assert.equal((await w.order('u1', [{ sku_id: 'sku_chips', qty: 9 }], 'pod_nope')).status, 404);
  assert.equal((await w.http('POST', '/pod-orders', 'u1', { pod_id: POD, pool_id: 'p', items: [{ sku_id: 'sku_chips', qty: 50 }] })).status, 400);

  // duplicate lines are summed: 3 + 2 water (no coins) + 5 chips => 10 x 2000 = 20000; eligible = 5 chips = 10000 -> 2 coins
  const dup = await w.order('u1', [{ sku_id: 'sku_chips', qty: 3 }, { sku_id: 'sku_water_1l', qty: 5 }, { sku_id: 'sku_chips', qty: 2 }]);
  assert.equal(dup.status, 201); assert.equal(dup.body.simulated, true);
  assert.equal(dup.body.order.state, 'QUOTED'); assert.equal(dup.body.order.pool_id, null); assert.equal(dup.body.order.total_paise, 20000);
  assert.deepEqual(dup.body.items.map((i: J) => [i.sku_id, i.qty]), [['sku_chips', 5], ['sku_water_1l', 5]]);
  assert.deepEqual(dup.body.coinPreview, { coins: 2, eligiblePaise: 10000, message: 'You will earn 2 coins after delivery' });
  assert.equal(dup.body.pickup_code_hash, undefined); assert.equal(dup.body.order.pickup_code_hash, undefined);
  // only non-earning items => 0 coins
  const none = await w.order('u1', [{ sku_id: 'sku_energy_drink', qty: 1 }]); // 12500, earn 0
  assert.equal(none.body.coinPreview.coins, 0);
  // cap: 4 lamps = 99600 eligible -> floor(24.9) = 24 -> capped at 10
  const cap = await w.order('u1', [{ sku_id: 'sku_desk_lamp', qty: 4 }]);
  assert.equal(cap.body.coinPreview.coins, POD_COIN_MAX_PER_ORDER);
  assert.equal((await rows(w.db, "SELECT * FROM pod_orders WHERE state = 'QUOTED'")).length, 3);
  assert.equal(await w.onHand('sku_chips'), 60); // quoting never touches stock
  await w.db.run("UPDATE pods SET status = 'PAUSED' WHERE id = ?", [POD]);
  assert.equal((await w.order('u1', [{ sku_id: 'sku_chips', qty: 9 }])).body.error, 'POD_PAUSED');
  await w.close();
});

test('POST /pod-orders/:id/pay reserves stock once, returns the pickup code once, replays idempotently (with and without key)', async () => {
  const w = await pw();
  const o = await w.order('u1', [{ sku_id: 'sku_noodles_4pk', qty: 2 }]); const id = o.body.order.id;
  const before = await w.onHand('sku_noodles_4pk');
  const pay = async (headers: Record<string, string> = {}) => {
    const r = await w.app.inject({ method: 'POST', url: `/pod-orders/${id}/pay`, headers: { 'x-test-user-id': 'u1', ...headers } });
    return { status: r.statusCode, body: r.json() as J };
  };
  const a = await pay({ 'idempotency-key': 'k1' });
  assert.equal(a.status, 200); assert.equal(a.body.order.state, 'PAID'); assert.match(a.body.pickupCode, /^\d{6}$/); assert.equal(a.body.simulated, true);
  assert.equal(a.body.pickupCodeAvailable, true); assert.equal(JSON.stringify(a.body).includes('pickup_code_hash'), false);
  assert.equal(await w.onHand('sku_noodles_4pk'), before - 2);
  const b = await pay({ 'idempotency-key': 'k1' }); // same key: same stored result, incl. the code
  assert.deepEqual(b.body, a.body); assert.equal(await w.onHand('sku_noodles_4pk'), before - 2);
  const c = await pay(); // no key, already PAID: current state, no code, no second deduction
  assert.equal(c.status, 200); assert.equal(c.body.order.state, 'PAID'); assert.equal(c.body.pickupCode, null); assert.equal(c.body.replayed, true);
  assert.equal(await w.onHand('sku_noodles_4pk'), before - 2);
  assert.equal((await rows(w.db, "SELECT * FROM pod_stock_moves WHERE ref_key LIKE ?", [`pick:${id}:%`])).length, 1);
  const get = await w.http('GET', `/pod-orders/${id}`, 'u1');
  assert.equal(get.body.state, 'PAID'); assert.equal(get.body.pickupCodeAvailable, true); assert.equal(get.body.pickupCode, undefined);

  // stock gone between quote and pay: 409 with deficits, order stays QUOTED, nothing deducted
  const q = await w.order('u1', [{ sku_id: 'sku_highlighters', qty: 2 }]); // 24000, exactly the 2 on hand
  const thief = await w.order('u2', [{ sku_id: 'sku_highlighters', qty: 2 }]);
  assert.equal((await w.http('POST', `/pod-orders/${thief.body.order.id}/pay`, 'u2')).status, 200);
  const lost = await w.http('POST', `/pod-orders/${q.body.order.id}/pay`, 'u1');
  assert.equal(lost.status, 409); assert.equal(lost.body.error, 'INSUFFICIENT_STOCK'); assert.equal(lost.body.deficits[0].available, 0);
  assert.equal((await w.http('GET', `/pod-orders/${q.body.order.id}`, 'u1')).body.state, 'QUOTED');
  assert.equal(await w.onHand('sku_highlighters'), 0);
  await w.close();
});

test('POST /pod-orders/:id/cancel: QUOTED free, PAID restocks idempotently, PICKING/PACKED/HANDED/DELIVERED refused with 409', async () => {
  const w = await pw();
  const start = await w.onHand('sku_noodles_4pk');
  const q = await w.order('u1', [{ sku_id: 'sku_noodles_4pk', qty: 2 }]);
  const c0 = await w.http('POST', `/pod-orders/${q.body.order.id}/cancel`, 'u1');
  assert.equal(c0.status, 200); assert.equal(c0.body.order.state, 'CANCELLED'); assert.match(c0.body.order.cancelled_at, /^\d{4}-\d\d-\d\dT.*Z$/);
  assert.equal(await w.onHand('sku_noodles_4pk'), start); // never reserved, nothing restored
  assert.equal((await rows(w.db, "SELECT * FROM pod_stock_moves WHERE ref_key LIKE 'restock:%'")).length, 0);

  const p = await w.paid(); assert.equal(await w.onHand('sku_noodles_4pk'), start - 2);
  const c1 = await w.http('POST', `/pod-orders/${p.id}/cancel`, 'u1');
  assert.equal(c1.status, 200); assert.equal(c1.body.order.state, 'CANCELLED'); assert.equal(c1.body.pickupCodeAvailable, false);
  assert.equal(await w.onHand('sku_noodles_4pk'), start);
  const c2 = await w.http('POST', `/pod-orders/${p.id}/cancel`, 'u1'); // replay: no second restock
  assert.equal(c2.status, 200); assert.equal(c2.body.replayed, true); assert.equal(await w.onHand('sku_noodles_4pk'), start);
  assert.equal((await rows(w.db, "SELECT * FROM pod_stock_moves WHERE ref_key LIKE ?", [`restock:${p.id}:%`])).length, 1);
  assert.equal((await w.http('POST', `/pod-orders/${p.id}/pay`, 'u1')).status, 409); // CANCELLED cannot be paid

  for (const st of ['PICKING', 'PACKED', 'HANDED_TO_RIDER', 'DELIVERED']) {
    const x = await w.paid(); const left = await w.onHand('sku_noodles_4pk');
    await w.db.run('UPDATE pod_orders SET state = ? WHERE id = ?', [st, x.id]);
    const r = await w.http('POST', `/pod-orders/${x.id}/cancel`, 'u1');
    assert.equal(r.status, 409, st); assert.equal(r.body.error, 'NOT_CANCELLABLE'); assert.equal(r.body.state, st);
    assert.equal(await w.onHand('sku_noodles_4pk'), left); // untouched
  }
  await w.close();
});

test('POST /pod-orders/:id/attach-pool: OPEN + PAYING ok at same gate; wrong gate, non-member, unknown pool, LOCKED and later refused', async () => {
  const w = await pw();
  await pool(w.db, 'p_open', 'OPEN', 'u1'); await pool(w.db, 'p_pay', 'PAYING', 'u1', 'Main Gate', 'AWAITING_PAYMENT');
  await pool(w.db, 'p_north', 'OPEN', 'u1', 'North Hostel Gate'); await pool(w.db, 'p_other', 'OPEN', 'u2');
  const attach = (id: string, poolId: string, user = 'u1', headers: Record<string, string> = {}) =>
    w.app.inject({ method: 'POST', url: `/pod-orders/${id}/attach-pool`, headers: { 'x-test-user-id': user, ...headers }, payload: { pool_id: poolId } })
      .then((r) => ({ status: r.statusCode, body: r.json() as J }));
  const mk = async (u = 'u1') => (await w.order(u, [{ sku_id: 'sku_noodles_4pk', qty: 2 }])).body.order.id as string;

  const a = await mk(); const ok = await attach(a, 'p_open', 'u1', { 'idempotency-key': 'a1' });
  assert.equal(ok.status, 200); assert.equal(ok.body.pool_id, 'p_open'); assert.equal(ok.body.poolState, 'OPEN'); assert.equal(ok.body.order.state, 'QUOTED');
  assert.deepEqual((await attach(a, 'p_open', 'u1', { 'idempotency-key': 'a1' })).body, ok.body); // replay
  assert.equal((await attach(a, 'p_open')).status, 200); // re-attach to same pool without key is a no-op
  assert.equal((await attach(a, 'p_pay')).body.error, 'ALREADY_ATTACHED'); // one pool at a time

  const b = await mk(); assert.equal((await attach(b, 'p_pay')).body.poolState, 'PAYING');
  const c = await mk();
  assert.deepEqual([(await attach(c, 'p_north')).body.error, (await attach(c, 'p_north')).status], ['GATE_MISMATCH', 409]);
  assert.equal((await attach(c, 'p_other')).body.error, 'NOT_A_MEMBER');
  assert.equal((await attach(c, 'nope')).status, 404);
  assert.equal((await w.http('POST', `/pod-orders/${c}/attach-pool`, 'u1', {})).status, 400); // Zod

  for (const st of ['LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED', 'CLOSED', 'UNFILLED', 'CANCELLED']) {
    await pool(w.db, `p_${st}`, st, 'u1', 'Main Gate', 'PAID');
    const r = await attach(c, `p_${st}`);
    assert.equal(r.status, 409, st); assert.equal(r.body.error, 'POOL_NOT_ATTACHABLE'); assert.equal(r.body.poolState, st);
  }
  assert.equal((await w.http('GET', `/pod-orders/${c}`, 'u1')).body.pool_id, null);
  // a cancelled membership is not membership
  await pool(w.db, 'p_left', 'OPEN', 'u1', 'Main Gate', 'CANCELLED');
  assert.equal((await attach(c, 'p_left')).body.error, 'NOT_A_MEMBER');
  // CANCELLED / DELIVERED orders cannot attach
  const d = await mk(); await w.http('POST', `/pod-orders/${d}/cancel`, 'u1');
  assert.equal((await attach(d, 'p_open')).status, 409);
  await w.close();
});

test('UNFILLED pool: scheduler hook surfaces awaitingStudentChoice; student confirms standalone OR cancels free', async () => {
  const w = await pw();
  const setup = async (poolId: string, user: string) => {
    await w.db.run("INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline) VALUES (?, ?, 'rst_x', 'OPEN', ?, ?)",
      [poolId, `main gate|rst_${poolId}`, '2020-01-01T00:00:00.000Z', '2020-01-01T00:15:00.000Z']); // deadline long past, 1 member < MIN_ORDERS
    await w.db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, ?, ?, '[]', 100, 'CANCEL', 'JOINED')", [`m_${poolId}`, poolId, user]);
    const p = await w.paid(user); // PAID pod order with stock reserved
    assert.equal((await w.http('POST', `/pod-orders/${p.id}/attach-pool`, user, { pool_id: poolId })).status, 200);
    return p.id;
  };
  const a = await setup('p_un1', 'u1'); const b = await setup('p_un2', 'u2');
  assert.equal((await w.http('GET', `/pod-orders/${a}`, 'u1')).body.awaitingStudentChoice, false);
  assert.equal((await podOrdersAwaitingChoice(w.db, 'p_un1')).length, 0); // OPEN pool: nothing to choose yet

  await tick(w.db, w.gw, '2020-01-02T00:00:00.000Z'); // real scheduler path: OPEN -> UNFILLED
  assert.deepEqual((await rows(w.db, 'SELECT state FROM pools ORDER BY id')).map((r) => r.state), ['UNFILLED', 'UNFILLED']);
  assert.deepEqual((await podOrdersAwaitingChoice(w.db, 'p_un1')).map((r) => r.id), [a]);
  const view = await w.http('GET', `/pod-orders/${a}`, 'u1');
  assert.equal(view.body.awaitingStudentChoice, true); assert.equal(view.body.poolState, 'UNFILLED'); assert.equal(view.body.state, 'PAID'); // not auto-cancelled

  // choice 1: standalone -> pool_id cleared, order stays active, stock stays reserved
  const left = await w.onHand('sku_noodles_4pk');
  const s = await w.http('POST', `/pod-orders/${a}/standalone`, 'u1');
  assert.equal(s.status, 200); assert.equal(s.body.pool_id, null); assert.equal(s.body.order.state, 'PAID'); assert.equal(s.body.awaitingStudentChoice, false);
  assert.equal(await w.onHand('sku_noodles_4pk'), left);
  assert.equal((await w.http('POST', `/pod-orders/${a}/standalone`, 'u1')).body.replayed, true);
  // standalone is only for an UNFILLED pool
  await pool(w.db, 'p_ok', 'OPEN', 'u1'); const live = (await w.order('u1', [{ sku_id: 'sku_noodles_4pk', qty: 2 }])).body.order.id;
  await w.http('POST', `/pod-orders/${live}/attach-pool`, 'u1', { pool_id: 'p_ok' });
  const nope = await w.http('POST', `/pod-orders/${live}/standalone`, 'u1');
  assert.deepEqual([nope.status, nope.body.error], [409, 'POOL_NOT_UNFILLED']);

  // choice 2: free cancel -> CANCELLED and stock restored
  const c = await w.http('POST', `/pod-orders/${b}/cancel`, 'u2');
  assert.equal(c.status, 200); assert.equal(c.body.order.state, 'CANCELLED'); assert.equal(await w.onHand('sku_noodles_4pk'), left + 2);
  assert.equal((await podOrdersAwaitingChoice(w.db, 'p_un2')).length, 0); // cancelled orders no longer await anything
  await w.close();
});

test('verifyPodPickupCode: works once for the owner, fails for another user, fails on reuse, wrong code, unpaid and cancelled orders', async () => {
  const w = await pw();
  const p = await w.paid('u1');
  await assert.rejects(verifyPodPickupCode(w.db, { orderId: p.id, userId: 'u2', code: p.code }), (e: any) => e.status === 404 && e.code === 'POD_ORDER_NOT_FOUND');
  await assert.rejects(verifyPodPickupCode(w.db, { orderId: p.id, userId: 'u1', code: p.code === '000000' ? '000001' : '000000' }), (e: any) => e.status === 400 && e.code === 'INVALID_PICKUP_CODE');
  assert.deepEqual(await verifyPodPickupCode(w.db, { orderId: p.id, userId: 'u1', code: p.code }), { orderId: p.id, verified: true, state: 'PAID' });
  await assert.rejects(verifyPodPickupCode(w.db, { orderId: p.id, userId: 'u1', code: p.code }), (e: any) => e.status === 409 && e.code === 'NOT_COLLECTABLE'); // single use
  assert.equal((await w.http('GET', `/pod-orders/${p.id}`, 'u1')).body.pickupCodeAvailable, false);
  const q = (await w.order('u1', [{ sku_id: 'sku_noodles_4pk', qty: 2 }])).body.order.id; // QUOTED: no code yet
  await assert.rejects(verifyPodPickupCode(w.db, { orderId: q, userId: 'u1', code: '123456' }), (e: any) => e.code === 'NOT_COLLECTABLE');
  const x = await w.paid('u1'); await w.http('POST', `/pod-orders/${x.id}/cancel`, 'u1');
  await assert.rejects(verifyPodPickupCode(w.db, { orderId: x.id, userId: 'u1', code: x.code }), (e: any) => e.code === 'NOT_COLLECTABLE');
  await w.close();
});

test('ownership: another user cannot view, pay, cancel, attach, standalone or stream someone else\'s pod order', async () => {
  const w = await pw();
  await pool(w.db, 'p_mine', 'OPEN', 'u2');
  const id = (await w.order('u1', [{ sku_id: 'sku_noodles_4pk', qty: 2 }])).body.order.id;
  for (const [m, url, body] of [
    ['GET', `/pod-orders/${id}`], ['POST', `/pod-orders/${id}/pay`], ['POST', `/pod-orders/${id}/cancel`],
    ['POST', `/pod-orders/${id}/attach-pool`, { pool_id: 'p_mine' }], ['POST', `/pod-orders/${id}/standalone`], ['GET', `/pod-orders/${id}/events`],
  ] as const) {
    const r = await w.http(m, url, 'u2', body as J | undefined);
    assert.equal(r.status, 404, `${m} ${url}`); assert.equal(r.body.error, 'POD_ORDER_NOT_FOUND');
  }
  const o = (await w.http('GET', `/pod-orders/${id}`, 'u1')).body; // untouched by the attempts
  assert.deepEqual([o.state, o.pool_id], ['QUOTED', null]);
  assert.equal((await w.app.inject({ method: 'GET', url: `/pod-orders/${id}` })).statusCode, 401);
  await w.close();
});

test('SSE /pod-orders/:id/events: snapshot on connect, then pushes the new state when the order changes', async () => {
  const w = await pw();
  const id = (await w.order('u1', [{ sku_id: 'sku_noodles_4pk', qty: 2 }])).body.order.id;
  await w.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (w.app.server.address() as { port: number }).port;
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/pod-orders/${id}/events`, { headers: { 'x-test-user-id': 'u1' }, signal: ac.signal });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type')!, /text\/event-stream/);
  const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = '';
  const next = async (): Promise<J> => {
    while (!buf.includes('\n\n')) { const { value, done } = await reader.read(); if (done) throw new Error('stream ended'); buf += dec.decode(value); }
    const i = buf.indexOf('\n\n'); const frame = buf.slice(0, i); buf = buf.slice(i + 2);
    return JSON.parse(frame.replace(/^data: /, ''));
  };
  assert.equal((await next()).state, 'QUOTED');
  await w.http('POST', `/pod-orders/${id}/pay`, 'u1');
  const paid = await next(); assert.equal(paid.state, 'PAID'); assert.equal(paid.simulated, true); assert.equal(JSON.stringify(paid).includes('pickup_code_hash'), false);
  await w.http('POST', `/pod-orders/${id}/cancel`, 'u1');
  assert.equal((await next()).state, 'CANCELLED');
  ac.abort(); await w.close();
});

void addUser;
