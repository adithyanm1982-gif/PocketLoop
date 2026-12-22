/**
 * Phase 19 (P0_1 + P0_2) focused tests.
 *  (a) combined Food + Essentials Pod weekly budget math / GET /budget shape
 *  (b) restaurant-CLUSTER pools: create, join across restaurants, per-member cart validation, 1-second tick progression, SHA-256 OTPs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMinutesIso } from '@pocketloop/shared';
import { computeBudget } from '../auth/budget';
import { seedPods } from '../pod/seed';
import { collectOrder, activeDrop } from '../pools/collect';
import { CLUSTER_OTHER, clusterOf, RESTAURANT_CLUSTERS } from '../pools/cluster';
import { poolKey } from '../pools/key';
import { confirmSolo, payMember } from '../pools/payment';
import { derivePickupCode, hashCode } from '../pools/pickup';
import { memberRestaurantId, type MemberRow, type PoolRow } from '../pools/repo';
import { joinPool } from '../pools/service';
import { poolSnapshot } from '../pools/snapshot';
import { tick } from '../pools/state-machine';
import { DOSA, RID, rows, world, type J } from './helpers';

/* ------------------------------ (a) combined weekly budget ------------------------------ */

const WED_IST = new Date('2026-12-16T05:00:00Z'); // Wed 10:30 IST => 5 dinners left (incl. today)

test('P0_1: weekly budget = Food orders + paid Essentials Pod orders, with a category split and no double counting', async () => {
  const w = await world(2);
  await seedPods(w.db);
  await w.http('PUT', '/budget', 'u1', { amountPaise: 100000, weekStart: '2026-12-14' });
  const food = (id: string, user: string, total: number, state: string, at: string) =>
    w.db.run("INSERT INTO orders (id,user_id,member_id,total_paise,mode,state,created_at) VALUES (?, ?, NULL, ?, 'POOL', ?, ?)", [id, user, total, state, at]);
  const pod = (id: string, user: string, total: number, state: string, at: string) =>
    w.db.run('INSERT INTO pod_orders (id,user_id,pod_id,pool_id,total_paise,state,created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)', [id, user, 'pod_main_gate', total, state, at]);

  await food('f1', 'u1', 10000, 'PAID', '2026-12-15T10:00:00Z');
  await food('f2', 'u1', 5000, 'CANCELLED', '2026-12-15T10:00:00Z');
  await food('f3', 'u2', 99999, 'PAID', '2026-12-15T10:00:00Z'); // someone else's
  await pod('p1', 'u1', 3000, 'QUOTED', '2026-12-15T10:00:00Z'); // unpaid quote: not spent
  await pod('p2', 'u1', 2000, 'PAID', '2026-12-15T10:00:00Z');
  await pod('p3', 'u1', 1000, 'PICKING', '2026-12-15T10:00:00Z');
  await pod('p4', 'u1', 500, 'PACKED', '2026-12-15T10:00:00Z');
  await pod('p5', 'u1', 400, 'HANDED_TO_RIDER', '2026-12-15T10:00:00Z');
  await pod('p6', 'u1', 300, 'DELIVERED', '2026-12-15T10:00:00Z');
  await pod('p7', 'u1', 7000, 'CANCELLED', '2026-12-15T10:00:00Z'); // cancelled: restocked and free
  await pod('p8', 'u1', 9999, 'PAID', '2026-12-13T18:00:00Z'); // Sun 23:30 IST: previous week
  await pod('p9', 'u1', 100, 'PAID', '2026-12-13T19:00:00Z'); // Mon 00:30 IST: in week
  await pod('p10', 'u2', 88888, 'PAID', '2026-12-15T10:00:00Z'); // someone else's

  const b = await computeBudget(w.db, 'u1', undefined, WED_IST);
  assert.equal(b.weekStart, '2026-12-14');
  assert.equal(b.foodSpentPaise, 10000);
  assert.equal(b.essentialsSpentPaise, 2000 + 1000 + 500 + 400 + 300 + 100);
  assert.equal(b.spentPaise, b.foodSpentPaise + b.essentialsSpentPaise);
  assert.equal(b.spentPaise, 14300);
  assert.deepEqual(b.byCategory, { food: 10000, essentials: 4300 });
  assert.equal(b.remainingPaise, 100000 - 14300);
  assert.equal(b.suggestedMealCapPaise, Math.floor(85700 / 5));
  assert.equal(b.overBudget, false);

  // A cancelled pod order stops counting; a refunded food order stops counting.
  await w.db.run("UPDATE pod_orders SET state = 'CANCELLED' WHERE id = 'p2'");
  await w.db.run("UPDATE orders SET state = 'REFUNDED' WHERE id = 'f1'");
  const after = await computeBudget(w.db, 'u1', undefined, WED_IST);
  assert.deepEqual(after.byCategory, { food: 0, essentials: 2300 });
  assert.equal(after.spentPaise, 2300);
  await w.close();
});

test('P0_1: remaining never goes negative and overBudget flags a blown week', async () => {
  const w = await world(1);
  await seedPods(w.db);
  await w.http('PUT', '/budget', 'u1', { amountPaise: 5000, weekStart: '2026-12-14' });
  await w.db.run("INSERT INTO orders (id,user_id,member_id,total_paise,mode,state,created_at) VALUES ('f', 'u1', NULL, 4000, 'SOLO', 'CONFIRMED', '2026-12-15T10:00:00Z')");
  await w.db.run("INSERT INTO pod_orders (id,user_id,pod_id,pool_id,total_paise,state,created_at) VALUES ('p', 'u1', 'pod_main_gate', NULL, 3000, 'PAID', '2026-12-15T10:00:00Z')");
  const b = await computeBudget(w.db, 'u1', undefined, WED_IST);
  assert.equal(b.spentPaise, 7000);
  assert.equal(b.remainingPaise, 0);
  assert.equal(b.overBudget, true);
  assert.ok(b.suggestedMealCapPaise >= 1);
  await w.close();
});

test('P0_1: the default week follows the injected clock (Monday 00:00 IST boundary)', async () => {
  const w = await world(1);
  // Regression: normaliseWeek() used the real clock for the default week, so an injected `now` could pair with the wrong week.
  assert.equal((await computeBudget(w.db, 'u1', undefined, new Date('2026-12-16T05:00:00Z'))).weekStart, '2026-12-14');
  assert.equal((await computeBudget(w.db, 'u1', undefined, new Date('2026-12-20T18:29:00Z'))).weekStart, '2026-12-14'); // Sun 23:59 IST
  assert.equal((await computeBudget(w.db, 'u1', undefined, new Date('2026-12-20T18:30:00Z'))).weekStart, '2026-12-21'); // Mon 00:00 IST
  await w.close();
});

test('P0_1: a pod order paid over HTTP shows up in GET /budget; legacy fields are intact and new ones are additive', async () => {
  const w = await world(1);
  await seedPods(w.db);
  assert.equal((await w.http('PUT', '/budget', 'u1', { amountPaise: 100000 })).status, 200);
  const o = await w.http('POST', '/pod-orders', 'u1', { pod_id: 'pod_main_gate', items: [{ sku_id: 'sku_noodles_4pk', qty: 2 }] }); // 2 x 5600
  assert.equal(o.status, 201);
  let b = (await w.http('GET', '/budget', 'u1')).body;
  assert.equal(b.spentPaise, 0, 'a QUOTED pod order is not spent yet');
  assert.equal((await w.http('POST', `/pod-orders/${o.body.order.id}/pay`, 'u1')).status, 200);
  b = (await w.http('GET', '/budget', 'u1')).body;
  for (const k of ['weekStart', 'amountPaise', 'spentPaise', 'remainingPaise', 'suggestedMealCapPaise', 'hasBudget']) assert.ok(k in b, `legacy field ${k}`);
  assert.equal(b.spentPaise, 11200);
  assert.equal(b.remainingPaise, 100000 - 11200);
  assert.equal(b.essentialsSpentPaise, 11200);
  assert.equal(b.foodSpentPaise, 0);
  assert.deepEqual(b.byCategory, { food: 0, essentials: 11200 });
  assert.equal((await w.http('POST', `/pod-orders/${o.body.order.id}/cancel`, 'u1')).status, 200);
  assert.equal((await w.http('GET', '/budget', 'u1')).body.spentPaise, 0, 'cancelling gives the allowance back');
  await w.close();
});

/* ------------------------------ (b) restaurant-cluster pools ------------------------------ */

const base = '2026-12-16T10:00:00.000Z';
const at = (min: number) => addMinutesIso(base, min);
const NIGHT_OWL = 'rst_night_owl_rolls';
const NO_ITEM = [{ itemId: 'itm_no_001', name: 'x', quantity: 1, pricePaise: 7000 }];
const BIRYANI = 'rst_biryani_blvd';
const BB_ITEM = [{ itemId: 'itm_bb_001', name: 'x', quantity: 1, pricePaise: 18000 }];
type W = Awaited<ReturnType<typeof world>>;
const join = (w: W, userId: string, restaurantId = RID, items: typeof DOSA = DOSA, when = base) =>
  joinPool(w.db, w.gw, { userId, restaurantId, items, fallback: 'SOLO', now: new Date(when) });

test('P0_2: cluster mapping is explicit; unmapped restaurants share one bucket, never a per-restaurant key', () => {
  assert.equal(clusterOf(RID), clusterOf(NIGHT_OWL));
  assert.notEqual(clusterOf(RID), clusterOf(BIRYANI));
  assert.equal(clusterOf('rst_unknown_a'), CLUSTER_OTHER);
  assert.equal(clusterOf('rst_unknown_b'), CLUSTER_OTHER);
  assert.ok(Object.values(RESTAURANT_CLUSTERS).every((ids) => ids.length >= 2), 'every mapped cluster covers 2+ restaurants');
  assert.equal(poolKey(' Main Gate ', RID), poolKey('main gate', NIGHT_OWL));
  assert.equal(poolKey('Main Gate', RID), `main gate|${clusterOf(RID)}`);
  assert.notEqual(poolKey('Main Gate', RID), poolKey('North Gate', RID), 'gate stays part of the key');
  assert.equal(poolKey('Main Gate', RID).split('|')[0], 'main gate', 'gate prefix is what pod attach checks');
});

test('P0_2: students ordering from different restaurants of one cluster fill ONE pool; another cluster gets its own', async () => {
  const w = await world(4);
  const j1 = await join(w, 'u1');
  const j2 = await join(w, 'u2', NIGHT_OWL, NO_ITEM);
  const j3 = await join(w, 'u3');
  const j4 = await join(w, 'u4', BIRYANI, BB_ITEM);
  assert.equal(j1.poolId, j2.poolId);
  assert.equal(j1.poolId, j3.poolId);
  assert.notEqual(j4.poolId, j1.poolId, 'different cluster, different pool');

  const pools = await rows(w.db, "SELECT key, restaurant_id, cluster_id FROM pools WHERE state = 'OPEN' ORDER BY key");
  assert.equal(pools.length, 2);
  const main = pools.find((p) => p.cluster_id === clusterOf(RID))!;
  assert.equal(main.key, `main gate|${clusterOf(RID)}`);
  assert.equal(main.restaurant_id, RID, 'pool keeps the first restaurant as its anchor (backward compatible)');

  const mem = await rows(w.db, 'SELECT user_id, restaurant_id FROM members WHERE pool_id = ? ORDER BY user_id', [j1.poolId]);
  assert.deepEqual(mem.map((m) => m.restaurant_id), [RID, NIGHT_OWL, RID]);

  const snap = (await poolSnapshot(w.db, j1.poolId, 'u2', new Date(base)))!;
  assert.equal(snap.restaurantId, NIGHT_OWL, 'a member sees the restaurant they ordered from');
  assert.equal(snap.clusterId, clusterOf(RID));
  assert.deepEqual(snap.poolRestaurants.map((r) => r.restaurantId).sort(), [NIGHT_OWL, RID].sort());
  assert.equal(snap.memberCount, 3);
  assert.equal(snap.timeLeftSec, 900, '15-minute window');
  await w.close();
});

test('P0_2: cart validation stays per restaurant (an item from another restaurant is rejected)', async () => {
  const w = await world(1);
  await assert.rejects(join(w, 'u1', RID, NO_ITEM), (e: any) => ['ITEM_OUT_OF_STOCK', 'CART_MISMATCH'].includes(e.code));
  assert.equal((await rows(w.db, 'SELECT * FROM pools')).length, 0, 'a rejected cart opens no pool');
  assert.equal((await rows(w.db, 'SELECT * FROM members')).length, 0);
  await w.close();
});

test('P0_2: full tick lifecycle for a mixed-restaurant pool: OPEN -> PAYING -> LOCKED, own-restaurant payment, SHA-256 OTPs', async () => {
  const w = await world(3);
  const js = [await join(w, 'u1'), await join(w, 'u2', NIGHT_OWL, NO_ITEM), await join(w, 'u3')];
  const poolId = js[0]!.poolId;
  const state = async () => (await rows(w.db, 'SELECT state FROM pools WHERE id = ?', [poolId]))[0]!.state;

  await tick(w.db, w.gw, at(0.5)); // second 30: nothing due
  assert.equal(await state(), 'OPEN');
  await tick(w.db, w.gw, at(15));  // deadline reached
  assert.equal(await state(), 'PAYING');
  assert.equal((await rows(w.db, "SELECT id FROM members WHERE pool_id = ? AND state = 'AWAITING_PAYMENT'", [poolId])).length, 3);
  await tick(w.db, w.gw, at(15));  // repeating the tick is harmless
  assert.equal(await state(), 'PAYING');

  // Each member is re-priced against THEIR restaurant; pricing night-owl items under the anchor restaurant would be a CART_MISMATCH.
  for (const [i, u] of ['u1', 'u2', 'u3'].entries()) {
    const r = await payMember(w.db, w.gw, { userId: u, memberId: js[i]!.memberId, now: new Date(at(16)) });
    assert.equal(r.memberState, 'PAID');
  }
  assert.equal(await state(), 'LOCKED', 'last payment locks the pool');
  const orders = await rows(w.db, "SELECT user_id, total_paise FROM orders WHERE mode = 'POOL' AND state = 'CONFIRMED'");
  assert.equal(orders.length, 3);

  const mem = await rows(w.db, 'SELECT id, pickup_code_hash FROM members WHERE pool_id = ? ORDER BY user_id', [poolId]);
  const hashes = mem.map((m) => String(m.pickup_code_hash));
  assert.ok(hashes.every((h) => /^[0-9a-f]{64}$/.test(h)), 'only SHA-256 hex is stored');
  assert.equal(new Set(hashes).size, 3, 'codes are unique per member');

  // Delivery card shows the member's own restaurant; collect uses only the caller's own code.
  assert.equal((await activeDrop(w.db, 'u2', new Date(at(20))))!.restaurantId, NIGHT_OWL);
  await w.db.run("UPDATE pools SET state = 'ARRIVED' WHERE id = ?", [poolId]);
  const snap = (await poolSnapshot(w.db, poolId, 'u2', new Date(at(21))))!;
  const code = snap.myPickupCode!;
  assert.match(code, /^\d{6}$/);
  assert.ok(hashes.includes(hashCode(code)), 'the revealed code hashes to the stored SHA-256');
  assert.equal(code, derivePickupCode(String(mem.find((m) => m.pickup_code_hash === hashCode(code))!.id), 0));
  const u1Code = (await poolSnapshot(w.db, poolId, 'u1', new Date(at(21))))!.myPickupCode!;
  await assert.rejects(collectOrder(w.db, { userId: 'u2', poolId, code: u1Code, now: new Date(at(22)) }), { code: 'INVALID_PICKUP_CODE' });
  const done = await collectOrder(w.db, { userId: 'u2', poolId, code, now: new Date(at(22)) });
  assert.equal(done.memberState, 'DELIVERED');
  await assert.rejects(collectOrder(w.db, { userId: 'u2', poolId, code, now: new Date(at(23)) }), { code: 'NOT_COLLECTABLE' }, 'single use');
  await w.close();
});

test('P0_2: an under-filled mixed-restaurant pool goes UNFILLED and each solo offer re-prices from the member\'s own restaurant', async () => {
  const w = await world(2);
  const j1 = await join(w, 'u1');
  const j2 = await join(w, 'u2', NIGHT_OWL, NO_ITEM);
  await tick(w.db, w.gw, at(15));
  assert.equal((await rows(w.db, 'SELECT state FROM pools WHERE id = ?', [j1.poolId]))[0]!.state, 'UNFILLED');
  const m = await rows(w.db, 'SELECT user_id, state, quoted_paise, solo_paise FROM members WHERE pool_id = ? ORDER BY user_id', [j1.poolId]);
  assert.deepEqual(m.map((x) => x.state), ['SOLO_OFFERED', 'SOLO_OFFERED']);
  for (const x of m) assert.equal(Number(x.quoted_paise), Number(x.solo_paise), 'solo offers never carry the pooled discount');

  const solo = await confirmSolo(w.db, w.gw, { userId: 'u2', memberId: j2.memberId, now: new Date(at(16)) });
  assert.equal(solo.mode, 'SOLO');
  assert.equal(solo.totalPaise, Number(m[1]!.solo_paise));
  assert.equal((await rows(w.db, "SELECT * FROM orders WHERE member_id = ? AND mode = 'SOLO'", [j2.memberId])).length, 1);
  await w.close();
});

test('P0_2: a pool caps at 6 members across restaurants; the next student in the cluster opens a fresh pool', async () => {
  const w = await world(7);
  const joined: Awaited<ReturnType<typeof join>>[] = [];
  for (let i = 1; i <= 6; i++) joined.push(i % 2 ? await join(w, `u${i}`) : await join(w, `u${i}`, NIGHT_OWL, NO_ITEM));
  assert.equal(new Set(joined.map((j) => j.poolId)).size, 1);
  assert.equal((await rows(w.db, 'SELECT state FROM pools WHERE id = ?', [joined[0]!.poolId]))[0]!.state, 'PAYING', 'full pool moves on without waiting for the deadline');
  const seventh = await join(w, 'u7', NIGHT_OWL, NO_ITEM, at(1));
  assert.notEqual(seventh.poolId, joined[0]!.poolId);
  assert.equal(seventh.poolState, 'OPEN');
  await w.close();
});

test('P0_2: HTTP join exposes the additive cluster fields and keeps the legacy snapshot shape', async () => {
  const w = await world(1);
  const r = await w.http('POST', '/pools/join', 'u1', { restaurantId: RID, items: DOSA, fallback: 'SOLO' });
  assert.equal(r.status, 200, r.raw);
  const s = r.body.snapshot as J;
  for (const k of ['poolId', 'restaurantId', 'restaurantName', 'state', 'memberCount', 'neededForMin', 'timeLeftSec', 'deadline', 'myMemberId', 'myQuotedPaise', 'simulated']) assert.ok(k in s, `legacy field ${k}`);
  assert.equal(s.restaurantId, RID);
  assert.equal(s.clusterId, clusterOf(RID));
  assert.equal(s.poolRestaurants.length, 1);
  await w.close();
});

test('P0_2: pre-Phase-19 rows (no member restaurant_id) fall back to the pool restaurant', () => {
  const pool = { restaurant_id: RID } as unknown as PoolRow;
  assert.equal(memberRestaurantId({ restaurant_id: null } as unknown as MemberRow, pool), RID);
  assert.equal(memberRestaurantId({} as unknown as MemberRow, pool), RID);
  assert.equal(memberRestaurantId({ restaurant_id: NIGHT_OWL } as unknown as MemberRow, pool), NIGHT_OWL);
});
