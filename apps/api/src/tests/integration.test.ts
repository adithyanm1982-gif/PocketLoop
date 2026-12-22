import { world, rows, RID, DOSA, type J } from './helpers';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMinutesIso, nowIso } from '@pocketloop/shared';
import { computeWallet, grantCoins, onPoolClosed, refundOrder } from '../coins/ledger';
import { approveCrewCoins, createCrew } from '../dineout/crews';
import { bookDineoutTable } from '../dineout/service';
import { seedDemo } from '../db/seed-demo';
import { collectOrder } from '../pools/collect';
import { payMember } from '../pools/payment';
import { joinPool } from '../pools/service';
import { tick } from '../pools/state-machine';

type W = Awaited<ReturnType<typeof world>>;
const base = nowIso();
const at = (min: number) => addMinutesIso(base, min);
const join = (w: W, userId: string, fallback: 'SOLO' | 'CANCEL' = 'SOLO') =>
  joinPool(w.db, w.gw, { userId, restaurantId: RID, items: DOSA, fallback, now: new Date(base) });
const pay = (w: W, userId: string, memberId: string) => payMember(w.db, w.gw, { userId, memberId, now: new Date(at(16)) });
const poolState = async (w: W, id: string) => (await rows(w.db, 'SELECT state FROM pools WHERE id = ?', [id]))[0]!.state;
const memberState = async (w: W, id: string) => (await rows(w.db, 'SELECT state FROM members WHERE id = ?', [id]))[0]!.state;

test('2 joins at the deadline: UNFILLED with fallbacks', async () => {
  const w = await world(2);
  const a = await join(w, 'u1');
  const b = await join(w, 'u2', 'CANCEL');
  await tick(w.db, w.gw, at(15));
  assert.equal(await poolState(w, a.poolId), 'UNFILLED');
  assert.equal(await memberState(w, a.memberId), 'SOLO_OFFERED');
  assert.equal(await memberState(w, b.memberId), 'CANCELLED');
  await w.close();
});

test('3 pay: LOCKED, owner-only single-use codes, idempotent coins', async () => {
  const w = await world(3);
  const js = [await join(w, 'u1'), await join(w, 'u2'), await join(w, 'u3')];
  const poolId = js[0]!.poolId;
  await tick(w.db, w.gw, at(15));
  assert.equal(await poolState(w, poolId), 'PAYING');
  for (const [i, j] of js.entries()) await pay(w, `u${i + 1}`, j.memberId);
  assert.equal(await poolState(w, poolId), 'LOCKED');
  await w.http('POST', `/admin/pools/${poolId}/dispatch`, 'u1');
  const codes: string[] = [];
  for (const i of [1, 2, 3]) codes.push((await w.http('GET', '/drops/active', `u${i}`)).body.drop.pickupCode);
  assert.ok(codes.every(Boolean));
  await assert.rejects(collectOrder(w.db, { userId: 'u2', poolId, code: codes[0]! }), { code: 'INVALID_PICKUP_CODE' });
  await collectOrder(w.db, { userId: 'u1', poolId, code: codes[0]! });
  await assert.rejects(collectOrder(w.db, { userId: 'u1', poolId, code: codes[0]! }), { code: 'NOT_COLLECTABLE' });
  await w.http('POST', `/admin/pools/${poolId}/deliver`, 'u1');
  assert.equal((await w.http('POST', `/admin/pools/${poolId}/deliver`, 'u1')).status, 409);
  await onPoolClosed(w.db, poolId, nowIso());
  await onPoolClosed(w.db, poolId, nowIso());
  assert.equal((await rows(w.db, "SELECT * FROM coin_entries WHERE kind = 'DROP'")).length, 3);
  await w.close();
});

test('7th joiner opens a second pool', async () => {
  const w = await world(7);
  const six = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => join(w, `u${i}`)));
  const seventh = await join(w, 'u7');
  assert.equal(new Set(six.map((r) => r.poolId)).size, 1);
  assert.equal(await poolState(w, six[0]!.poolId), 'PAYING');
  assert.notEqual(seventh.poolId, six[0]!.poolId);
  assert.equal(seventh.poolState, 'OPEN');
  assert.equal((await rows(w.db, "SELECT key FROM pools WHERE state = 'OPEN' GROUP BY key HAVING COUNT(*) > 1")).length, 0);
  await w.close();
});

test('payment drop-out from 3 to 2: UNFILLED, nothing charged, fallback applied', async () => {
  const w = await world(3);
  const js = [await join(w, 'u1'), await join(w, 'u2'), await join(w, 'u3')];
  await tick(w.db, w.gw, at(15));
  await pay(w, 'u1', js[0]!.memberId);
  await pay(w, 'u2', js[1]!.memberId);
  await tick(w.db, w.gw, at(19));
  assert.equal(await poolState(w, js[0]!.poolId), 'UNFILLED');
  assert.equal(await memberState(w, js[0]!.memberId), 'SOLO_OFFERED');
  assert.equal(await memberState(w, js[2]!.memberId), 'CANCELLED');
  // Simulated payments create no charge record until LOCKED, so none may remain.
  assert.equal((await rows(w.db, "SELECT * FROM orders WHERE state <> 'REFUNDED'")).length, 0);
  await w.close();
});

test('refund after coins were spent leaves a negative balance that blocks redemption', async () => {
  const w = await world(3);
  const js = [await join(w, 'u1'), await join(w, 'u2'), await join(w, 'u3')];
  await tick(w.db, w.gw, at(15));
  for (const [i, j] of js.entries()) await pay(w, `u${i + 1}`, j.memberId);
  await w.http('POST', `/admin/pools/${js[0]!.poolId}/dispatch`, 'u1');
  await w.http('POST', `/admin/pools/${js[0]!.poolId}/deliver`, 'u1');
  const { crew } = await createCrew(w.db, 'u1', 'Neg');
  await approveCrewCoins(w.db, 'u1', crew.id, 5);
  const body = { crewId: crew.id, restaurantId: 'dn_terrace_kitchen', restaurantName: 'T', slotId: 's', reservationTime: '2026-12-19T13:30:00+05:30', guestCount: 2, latitude: 13, longitude: 80 };
  await bookDineoutTable(w.db, w.gw, 'u1', body);
  const order = (await rows(w.db, "SELECT id FROM orders WHERE user_id = 'u1'"))[0]!;
  await refundOrder(w.db, order.id, nowIso());
  assert.equal((await computeWallet(w.db, 'u1', nowIso())).availableCoins, -5);
  await assert.rejects(approveCrewCoins(w.db, 'u1', crew.id, 1), { code: 'INSUFFICIENT_COINS' });
  await assert.rejects(bookDineoutTable(w.db, w.gw, 'u1', { ...body, coinAllocations: [{ userId: 'u1', coins: 1 }] }), { code: 'INSUFFICIENT_COINS' });
  await grantCoins(w.db, { userId: 'u1', amount: 10, kind: 'DROP', refKey: 'recover', expiresAt: null, createdAt: nowIso() });
  await approveCrewCoins(w.db, 'u1', crew.id, 5);
  await w.close();
});

test('GET /admin/pools lists ids and states only', async () => {
  const w = await world(1);
  const a = await join(w, 'u1');
  const r = await w.http('GET', '/admin/pools', 'u1');
  assert.equal(r.status, 200);
  assert.equal(r.body.pools[0].id, a.poolId);
  assert.deepEqual(r.body.pools[0].members, [{ memberId: a.memberId, state: 'JOINED', restaurantId: 'rst_gate1_tiffins' }]);
  assert.ok(!r.raw.includes('"u1"'));
  await w.close();
});

test('the 3-minute demo works end to end, and the seed is repeatable', async () => {
  const w = await world();
  await seedDemo(w.db);
  await seedDemo(w.db);
  const login = await w.app.inject({ url: '/auth/start?as=student_1', headers: { accept: 'application/json' } });
  const cb = new URL(login.json().authUrl);
  const session = await w.app.inject({ url: cb.pathname + cb.search, headers: { accept: 'application/json' } });
  assert.equal(session.json().user.id, 'student_1');

  const ok = async (method: 'GET' | 'POST', url: string, body?: J) => {
    const r = await w.http(method, url, 'student_1', body);
    assert.equal(r.status, 200, `${url} ${r.raw}`);
    return r.body;
  };
  const joined = await ok('POST', '/pools/join', { restaurantId: RID, items: DOSA, fallback: 'SOLO' });
  const pool = `/admin/pools/${joined.poolId}`;
  await ok('POST', '/admin/seed/students', { gate: 'Main Gate', restaurantId: RID, count: 2, pay: true });
  await ok('POST', '/admin/time/advance', { minutes: 15 });
  await ok('POST', `/members/${joined.memberId}/pay`, {});
  assert.equal(await poolState(w, joined.poolId), 'LOCKED');
  await ok('POST', `${pool}/dispatch`, {});
  await ok('POST', `${pool}/arrive`, { forceLateMin: 20 });
  const { drop } = await ok('GET', '/drops/active');
  await ok('POST', '/collect', { poolId: joined.poolId, code: drop.pickupCode });
  await ok('POST', `${pool}/deliver`, {});
  assert.equal((await ok('GET', '/wallet')).availableCoins, 10);

  const crew = (await ok('GET', '/crews')).crews[0];
  assert.equal(crew.crew.inviteCode, 'WKND26');
  await ok('POST', `/crews/${crew.crew.id}/coins`, { coins: 10 });
  const geo = { latitude: 13.0004, longitude: 80.2002 };
  const slots = (await ok('GET', `/dineout/slots?latitude=${geo.latitude}&longitude=${geo.longitude}&restaurantId=dn_terrace_kitchen&date=2026-12-19`)).slots;
  assert.ok(slots.length > 0);
  const booked = await ok('POST', '/dineout/book', { ...geo, crewId: crew.crew.id, restaurantId: 'dn_terrace_kitchen', restaurantName: 'The Terrace Kitchen', slotId: slots[0].slot_id, reservationTime: `2026-12-19T${slots[0].time}:00+05:30`, guestCount: 4 });
  assert.equal(booked.totalCoins, 50);
  await ok('POST', `/dineout/bookings/${booked.booking.id}/settle`, { billPaise: 120_000 });
  await w.close();
});
