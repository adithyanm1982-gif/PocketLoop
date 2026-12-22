import { world, addUser, rows, RID, DOSA, type J } from './helpers';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMinutesIso, MAX_ORDERS, nowIso } from '@pocketloop/shared';
import { SwiggyError } from '../mcp/types';
import type { LlmGateway } from '../pools/cart';
import { confirmSolo, payMember } from '../pools/payment';
import { joinPool, soloStillPossible } from '../pools/service';
import { tick } from '../pools/state-machine';

type W = Awaited<ReturnType<typeof world>>;
const base = nowIso();
const at = (min: number) => addMinutesIso(base, min);

/** Mock gateway with switchable free delivery and per-user sold-out items. */
function faulty(w: W) {
  const free = { on: false, sameTotal: false };
  const soldOut = new Set<string>();
  const gw: LlmGateway = {
    async callAsLlm(u, s, t, a, c) {
      if (t === 'update_food_cart' && soldOut.has(u) && (a!.items as unknown[]).length) {
        throw new SwiggyError('sold out', { code: 'ITEM_OUT_OF_STOCK' });
      }
      const out = (await w.gw.callAsLlm(u, s, t, a, c)) as J;
      if (t !== 'get_food_cart' || !free.on) return out;
      const p = out.pricing;
      return { ...out, pricing: { ...p, delivery_fee: 0, to_pay: free.sameTotal ? p.to_pay : p.to_pay - p.delivery_fee } };
    },
  };
  return { gw, free, soldOut };
}
const join = (w: W, gw: LlmGateway, userId: string) =>
  joinPool(w.db, gw, { userId, restaurantId: RID, items: DOSA, fallback: 'SOLO', now: new Date(base) });
const poolState = async (w: W, id: string) => (await rows(w.db, 'SELECT state FROM pools WHERE id = ?', [id]))[0]!.state;

test('free delivery: pooled price equals solo price at join and at pay', async () => {
  const w = await world(3);
  const f = faulty(w);
  f.free.on = true;
  const js = [await join(w, f.gw, 'u1'), await join(w, f.gw, 'u2'), await join(w, f.gw, 'u3')];
  assert.equal(js[0]!.quotedPaise, js[0]!.snapshot.mySoloPaise);
  await tick(w.db, f.gw, at(15));
  const paid = await payMember(w.db, f.gw, { userId: 'u1', memberId: js[0]!.memberId, now: new Date(at(16)) });
  assert.equal(paid.paidPaise, js[0]!.quotedPaise);
  await w.close();
});

test('delivery turning free before payment needs re-confirmation', async () => {
  const w = await world(3);
  const f = faulty(w);
  const js = [await join(w, f.gw, 'u1'), await join(w, f.gw, 'u2'), await join(w, f.gw, 'u3')];
  await tick(w.db, f.gw, at(15));
  f.free.on = true;
  f.free.sameTotal = true; // to_pay is unchanged, only the discount eligibility moves
  const p = { userId: 'u1', memberId: js[0]!.memberId, now: new Date(at(16)) };
  await assert.rejects(payMember(w.db, f.gw, p), { code: 'PRICE_CHANGED' });
  await payMember(w.db, f.gw, { ...p, acceptPriceChange: true });
  await w.close();
});

test('sold-out last unpaid member locks the pool at once', async () => {
  const w = await world(4);
  const f = faulty(w);
  const js = [];
  for (const u of ['u1', 'u2', 'u3', 'u4']) js.push(await join(w, f.gw, u));
  await tick(w.db, f.gw, at(15));
  for (const i of [0, 1, 2]) await payMember(w.db, f.gw, { userId: `u${i + 1}`, memberId: js[i]!.memberId, now: new Date(at(16)) });
  f.soldOut.add('u4');
  await assert.rejects(payMember(w.db, f.gw, { userId: 'u4', memberId: js[3]!.memberId, now: new Date(at(16)) }), { code: 'ITEM_OUT_OF_STOCK' });
  assert.equal(await poolState(w, js[0]!.poolId), 'LOCKED');
  await w.close();
});

test('parallel solo confirms return the same single order', async () => {
  const w = await world(1);
  const a = await join(w, w.gw, 'u1');
  await tick(w.db, w.gw, at(15));
  const p = { userId: 'u1', memberId: a.memberId };
  const [x, y] = await Promise.all([confirmSolo(w.db, w.gw, p), confirmSolo(w.db, w.gw, p)]);
  assert.equal(x.orderId, y.orderId);
  assert.equal((await rows(w.db, "SELECT * FROM orders WHERE mode = 'SOLO'")).length, 1);
  await w.close();
});

test('an order cannot be marked missing while the pool is still PAYING', async () => {
  const w = await world(3);
  const js = [await join(w, w.gw, 'u1'), await join(w, w.gw, 'u2'), await join(w, w.gw, 'u3')];
  await tick(w.db, w.gw, at(15));
  await payMember(w.db, w.gw, { userId: 'u1', memberId: js[0]!.memberId, now: new Date(at(16)) });
  const r = await w.http('POST', `/admin/pools/${js[0]!.poolId}/missing`, 'u1', { memberId: js[0]!.memberId });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'INVALID_POOL_STATE');
  await w.close();
});

test("Pool page simulator adds mock seats only to the caller's open pool and stops at capacity", async () => {
  const previousMode = process.env.SWIGGY_MODE;
  const w = await world(2);
  try {
    const joined = await join(w, w.gw, 'u1');
    assert.equal(joined.snapshot.canAddSimulatedPeers, true);

    const stranger = await w.http('POST', `/pools/${joined.poolId}/simulate-seat`, 'u2', {});
    assert.equal(stranger.status, 403);
    assert.equal(stranger.body.error, 'NOT_A_MEMBER');

    process.env.SWIGGY_MODE = 'live';
    const liveSnapshot = await w.http('GET', `/pools/${joined.poolId}`, 'u1');
    assert.equal(liveSnapshot.body.pool.canAddSimulatedPeers, false);
    const disabled = await w.http('POST', `/pools/${joined.poolId}/simulate-seat`, 'u1', {});
    assert.equal(disabled.status, 403);
    assert.equal(disabled.body.error, 'SIMULATION_DISABLED');

    process.env.SWIGGY_MODE = 'mock';
    let result = await w.http('POST', `/pools/${joined.poolId}/simulate-seat`, 'u1', {});
    assert.equal(result.status, 200);
    assert.equal('students' in result.body, false);
    assert.equal(result.body.pool.members.length, 2);

    for (let count = 2; count < MAX_ORDERS; count++) {
      result = await w.http('POST', `/pools/${joined.poolId}/simulate-seat`, 'u1', {});
      assert.equal(result.status, 200);
    }
    assert.equal(result.body.pool.members.length, MAX_ORDERS);
    const fullSnapshot = await w.http('GET', `/pools/${joined.poolId}`, 'u1');
    assert.equal(fullSnapshot.body.pool.canAddSimulatedPeers, false);
  } finally {
    if (previousMode === undefined) delete process.env.SWIGGY_MODE;
    else process.env.SWIGGY_MODE = previousMode;
    await w.close();
  }
});

test('GET /pools/latest keeps a completed pool available after it is no longer active', async () => {
  const w = await world(2);
  try {
    const joined = await join(w, w.gw, 'u1');
    await w.db.run("UPDATE pools SET state = 'CLOSED' WHERE id = ?", [joined.poolId]);
    await w.db.run("UPDATE members SET state = 'DELIVERED' WHERE id = ?", [joined.memberId]);

    const active = await w.http('GET', '/pools/active', 'u1');
    assert.equal(active.body.pool, null);
    const latest = await w.http('GET', '/pools/latest', 'u1');
    assert.equal(latest.status, 200);
    assert.equal(latest.body.pool.poolId, joined.poolId);
    assert.equal(latest.body.pool.state, 'CLOSED');
    assert.equal(latest.body.pool.myMemberState, 'DELIVERED');

    const otherStudent = await w.http('GET', '/pools/latest', 'u2');
    assert.equal(otherStudent.body.pool, null);
  } finally {
    await w.close();
  }
});

test('HH:MM closing times are read on the right day around midnight', async () => {
  const gw = (closesAt: string): LlmGateway => ({
    async callAsLlm(_u, _s, tool) {
      return tool === 'get_addresses' ? { addresses: [] }
        : { restaurants: [{ restaurantId: RID, availabilityStatus: 'OPEN', closesAt }] };
    },
  });
  const ok = (closes: string, cutoffIst: string) =>
    soloStillPossible(gw(closes), 'u', RID, new Date(`${cutoffIst}+05:30`).toISOString());
  assert.equal(await ok('00:15', '2026-12-15T00:30:00'), false, 'closed 15 min before the cutoff');
  assert.equal(await ok('23:50', '2026-12-15T00:05:00'), false, 'closed late the previous evening');
  assert.equal(await ok('00:15', '2026-12-15T00:05:00'), true);
  assert.equal(await ok('02:00', '2026-12-14T23:00:00'), true);
  assert.equal(await ok('23:00', '2026-12-14T17:00:00'), true);
  assert.equal(await ok('23:00', '2026-12-14T23:05:00'), false);
});

test('seeded students with a sold-out item do not fail the clock advance', async () => {
  const w = await world(0);
  await addUser(w.db, 'u1');
  const seeded = await w.http('POST', '/admin/seed/students', 'u1', { restaurantId: RID, count: 3, pay: true });
  assert.equal(seeded.status, 200);
  const real = w.gw.callAsLlm.bind(w.gw);
  const unlucky = seeded.body.students[0].userId as string;
  w.gw.callAsLlm = async (u, s, t, a, c) => {
    if (u === unlucky && t === 'update_food_cart' && (a!.items as unknown[]).length) throw new SwiggyError('sold out', { code: 'ITEM_OUT_OF_STOCK' });
    return real(u, s, t, a, c);
  };
  const r = await w.http('POST', '/admin/time/advance', 'u1', { minutes: 15 });
  assert.equal(r.status, 200);
  const members = await rows(w.db, 'SELECT state FROM members WHERE pool_id = ? ORDER BY state', [seeded.body.pool.poolId]);
  assert.deepEqual(members.map((m) => m.state), ['CANCELLED', 'PAID', 'PAID']);
  await w.close();
});
