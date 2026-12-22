import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COIN_EXPIRY_DAYS, COIN_WEEKLY_CAP_TOTAL, nowIso } from '@pocketloop/shared';
import { getGrantedCoinsThisWeek } from '../coins/cap';
import { addDays, computeWallet, onPoolClosed } from '../coins/ledger';
import type { Db } from '../db/client';
import { grantPodOrderCoins, reversePodOrderCoins } from '../pod/coins';
import { isWeekendOutingTime, runExpiryNudgeJob } from '../pod/expiry';
import { seedPods } from '../pod/seed';
import { rows, world, type J } from './helpers';

let n = 0;
const entry = (db: Db, user: string, amount: number, kind: string, opts: { at?: string; exp?: string | null; ref?: string } = {}) => {
  const id = `e${++n}`;
  return db.run('INSERT INTO coin_entries (id, user_id, amount, kind, ref_key, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, user, amount, kind, opts.ref ?? `ref_${id}`, opts.exp === undefined ? null : opts.exp, opts.at ?? nowIso()]).then(() => id);
};
/** A DELIVERED pod order with the given [sku, qty] lines (prices come from the seeded pod_skus). */
async function delivered(db: Db, id: string, user: string, lines: [string, number][]) {
  await db.run("INSERT INTO pod_orders (id, user_id, pod_id, total_paise, state, created_at) VALUES (?, ?, 'pod_main_gate', 1, 'DELIVERED', ?)", [id, user, nowIso()]);
  for (const [sku, qty] of lines) {
    const p = (await rows(db, 'SELECT price_paise FROM pod_skus WHERE id = ?', [sku]))[0]!.price_paise;
    await db.run('INSERT INTO pod_order_items (order_id, sku_id, qty, price_paise) VALUES (?, ?, ?, ?)', [id, sku, qty, p]);
  }
}
const setup = async (users = 3) => { const w = await world(users); await seedPods(w.db); return w; };
const LAMPS: [string, number][] = [['sku_desk_lamp', 4]]; // 99600 eligible -> raw 24 -> 10

test('grantPodOrderCoins: only earn_coins items count, capped at 10, 30-day expiry, exact ref_key/kind', async () => {
  const w = await setup(); const now = nowIso();
  await delivered(w.db, 'o1', 'u1', [['sku_noodles_4pk', 2], ['sku_water_1l', 5], ['sku_energy_drink', 2]]); // eligible 11200 (water/energy excluded) -> 2
  const a = await grantPodOrderCoins(w.db, 'o1', now);
  assert.deepEqual(a, { granted: 2, rawCoins: 2, remainingCapBefore: COIN_WEEKLY_CAP_TOTAL, replayed: false, refKey: 'pod:o1' });
  const e = (await rows(w.db, "SELECT * FROM coin_entries WHERE ref_key = 'pod:o1'"))[0]!;
  assert.deepEqual([e.kind, Number(e.amount), e.user_id, e.expires_at], ['pod_purchase', 2, 'u1', addDays(now, COIN_EXPIRY_DAYS)]);
  assert.equal(COIN_EXPIRY_DAYS, 30);
  await delivered(w.db, 'o2', 'u2', LAMPS);
  assert.equal((await grantPodOrderCoins(w.db, 'o2', now)).granted, 10);
  await delivered(w.db, 'o3', 'u3', [['sku_water_1l', 9]]); // nothing eligible
  assert.equal((await grantPodOrderCoins(w.db, 'o3', now)).granted, 0);
  assert.equal((await rows(w.db, "SELECT * FROM coin_entries WHERE ref_key = 'pod:o3'")).length, 0);
  await w.db.run("INSERT INTO pod_orders (id, user_id, pod_id, total_paise, state, created_at) VALUES ('oq', 'u1', 'pod_main_gate', 1, 'PAID', ?)", [now]);
  await assert.rejects(grantPodOrderCoins(w.db, 'oq', now), (x: any) => x.status === 409 && x.code === 'NOT_DELIVERED');
  await assert.rejects(grantPodOrderCoins(w.db, 'nope', now), (x: any) => x.status === 404);
  await w.close();
});

test('grantPodOrderCoins replay adds zero coins', async () => {
  const w = await setup(); const now = nowIso();
  await delivered(w.db, 'o1', 'u1', LAMPS);
  assert.equal((await grantPodOrderCoins(w.db, 'o1', now)).granted, 10);
  for (let i = 0; i < 3; i++) { const r = await grantPodOrderCoins(w.db, 'o1', addDays(now, 1)); assert.deepEqual([r.granted, r.replayed], [0, true]); }
  assert.equal((await rows(w.db, "SELECT * FROM coin_entries WHERE kind = 'pod_purchase'")).length, 1);
  assert.equal((await computeWallet(w.db, 'u1', now)).availableCoins, 10);
  await w.close();
});

test('weekly cap 40 is shared by pool (DROP/LATE) + pod coins: 39 -> only 1, 40 -> 0, pool grants are clipped too, reversal frees cap', async () => {
  const w = await setup(5); const now = nowIso();
  await entry(w.db, 'u1', 30, 'DROP', { exp: addDays(now, 30) }); await entry(w.db, 'u1', 9, 'pod_purchase', { exp: addDays(now, 30) });
  assert.equal(await getGrantedCoinsThisWeek(w.db, 'u1', now), 39);
  await delivered(w.db, 'o1', 'u1', LAMPS);
  const a = await grantPodOrderCoins(w.db, 'o1', now);
  assert.deepEqual([a.rawCoins, a.remainingCapBefore, a.granted], [10, 1, 1]);
  assert.equal(await getGrantedCoinsThisWeek(w.db, 'u1', now), 40);

  await entry(w.db, 'u2', 25, 'DROP'); await entry(w.db, 'u2', 5, 'LATE'); await entry(w.db, 'u2', 10, 'pod_purchase');
  await delivered(w.db, 'o2', 'u2', LAMPS);
  const b = await grantPodOrderCoins(w.db, 'o2', now);
  assert.deepEqual([b.remainingCapBefore, b.granted], [0, 0]);
  assert.equal((await rows(w.db, "SELECT * FROM coin_entries WHERE ref_key = 'pod:o2'")).length, 0);

  // last week's and RELEASED coins do not count
  await entry(w.db, 'u4', 40, 'DROP', { at: addDays(now, -8) }); await entry(w.db, 'u4', 7, 'RELEASED');
  assert.equal(await getGrantedCoinsThisWeek(w.db, 'u4', now), 0);

  // pool side: u3 has 38 essentials coins; a 3-member pool pays tier 5 -> u3 clipped to 2, u4/u5 full 5 (tier math unchanged)
  await entry(w.db, 'u3', 38, 'pod_purchase');
  await w.db.run("INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline) VALUES ('pp', 'main gate|r', 'r', 'CLOSED', ?, ?)", [now, now]);
  for (const u of ['u3', 'u4', 'u5']) await w.db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, 'pp', ?, '[]', 1, 'CANCEL', 'DELIVERED')", [`m_${u}`, u]);
  await onPoolClosed(w.db, 'pp', now);
  const drop = async (u: string) => Number((await rows(w.db, "SELECT amount FROM coin_entries WHERE ref_key = ?", [`drop:pp:m_${u}`]))[0]?.amount ?? 0);
  assert.deepEqual([await drop('u3'), await drop('u4'), await drop('u5')], [2, 5, 5]);
  assert.equal(await getGrantedCoinsThisWeek(w.db, 'u3', now), 40);
  await onPoolClosed(w.db, 'pp', now); // replay: nothing more
  assert.equal(await getGrantedCoinsThisWeek(w.db, 'u3', now), 40);

  // reversing the pod grant frees its coin again
  await reversePodOrderCoins(w.db, 'o1', now);
  assert.equal(await getGrantedCoinsThisWeek(w.db, 'u1', now), 39);
  await w.close();
});

test('reversePodOrderCoins: one exact rev:<orderId> entry, idempotent, wallet nets to zero, no grant -> nothing', async () => {
  const w = await setup(); const now = nowIso();
  await delivered(w.db, 'o1', 'u1', LAMPS); await grantPodOrderCoins(w.db, 'o1', now);
  const r = await reversePodOrderCoins(w.db, 'o1', addDays(now, 1));
  assert.deepEqual(r, { reversed: 10, replayed: false, refKey: 'rev:o1' });
  const e = (await rows(w.db, "SELECT * FROM coin_entries WHERE ref_key = 'rev:o1'"))[0]!;
  assert.deepEqual([e.kind, Number(e.amount), e.user_id, e.expires_at], ['REVERSAL', -10, 'u1', null]);
  assert.deepEqual(await reversePodOrderCoins(w.db, 'o1', addDays(now, 2)), { reversed: 0, replayed: true, refKey: 'rev:o1' });
  assert.equal((await rows(w.db, "SELECT * FROM coin_entries WHERE kind = 'REVERSAL'")).length, 1);
  assert.equal((await computeWallet(w.db, 'u1', addDays(now, 3))).availableCoins, 0);
  await delivered(w.db, 'o9', 'u2', [['sku_water_1l', 9]]);
  assert.deepEqual(await reversePodOrderCoins(w.db, 'o9', now), { reversed: 0, replayed: false, refKey: 'rev:o9' });
  await w.close();
});

test('reversal takes the pod lot itself, not another lot that expires sooner', async () => {
  const w = await setup(); const now = nowIso();
  await entry(w.db, 'u1', 5, 'DROP', { exp: addDays(now, 3), at: addDays(now, -1) });
  await delivered(w.db, 'o1', 'u1', LAMPS); await grantPodOrderCoins(w.db, 'o1', now); // 10 coins, 30d
  await reversePodOrderCoins(w.db, 'o1', now);
  assert.equal((await computeWallet(w.db, 'u1', addDays(now, 1))).availableCoins, 5); // the DROP lot is intact
  await w.close();
});

test('runExpiryNudgeJob: notices at 7 and 2 days, ignores >7d, expired and spent grants, dedups hourly runs', async () => {
  const w = await setup(); const now = nowIso();
  const far = await entry(w.db, 'u1', 5, 'DROP', { exp: addDays(now, 8) });
  const mid = await entry(w.db, 'u1', 4, 'pod_purchase', { exp: addDays(now, 6) });
  const near = await entry(w.db, 'u1', 3, 'DROP', { exp: addDays(now, 1) });
  await entry(w.db, 'u1', 9, 'DROP', { exp: addDays(now, -1), at: addDays(now, -31) }); // already expired
  const notice = async () => (await rows(w.db, 'SELECT coin_entry_id, window_days, coins_expiring FROM coin_expiry_notices ORDER BY coin_entry_id')).map((r) => `${r.coin_entry_id}:${r.window_days}:${r.coins_expiring}`);
  assert.deepEqual(await runExpiryNudgeJob(w.db, now), { created: 2, considered: 2 });
  assert.deepEqual(await notice(), [`${mid}:7:4`, `${near}:2:3`].sort());
  for (let h = 1; h <= 3; h++) assert.equal((await runExpiryNudgeJob(w.db, new Date(Date.parse(now) + h * 3_600_000).toISOString())).created, 0); // hourly re-runs
  // 5 days later: `far` enters the 7-day band, `mid` the 2-day band; `near` has expired
  const later = addDays(now, 5);
  assert.equal((await runExpiryNudgeJob(w.db, later)).created, 2);
  assert.deepEqual(await notice(), [`${far}:7:5`, `${mid}:7:4`, `${mid}:2:4`, `${near}:2:3`].sort());
  assert.equal((await runExpiryNudgeJob(w.db, later)).created, 0);
  assert.match((await rows(w.db, 'SELECT notice_text FROM coin_expiry_notices WHERE coin_entry_id = ? AND window_days = 7', [far]))[0]!.notice_text, /^5 coins expire within 7 days/);
  await assert.rejects(w.db.run("INSERT INTO coin_expiry_notices (id, user_id, coin_entry_id, window_days, coins_expiring, expires_at, notice_text, created_at) VALUES ('x','u1','z',5,1,'x','x','x')"), /CHECK/i);
  // a grant that was fully spent gets no notice
  const w2 = await setup(); const spent = await entry(w2.db, 'u1', 5, 'DROP', { exp: addDays(now, 1), at: addDays(now, -1) });
  await entry(w2.db, 'u1', -5, 'USED', { exp: null, ref: 'used:b:u1' });
  assert.equal((await runExpiryNudgeJob(w2.db, now)).created, 0, spent);
  await w.close(); await w2.close();
});

test('isWeekendOutingTime: Friday 17:00 IST boundary', () => {
  assert.equal(isWeekendOutingTime('2026-12-18T11:29:00.000Z'), false); // Fri 16:59 IST
  assert.equal(isWeekendOutingTime('2026-12-18T11:30:00.000Z'), true);  // Fri 17:00 IST
  assert.equal(isWeekendOutingTime('2026-12-18T18:29:00.000Z'), true);  // Fri 23:59 IST
  assert.equal(isWeekendOutingTime('2026-12-18T18:30:00.000Z'), false); // Sat 00:00 IST
  assert.equal(isWeekendOutingTime('2026-12-17T11:30:00.000Z'), false); // Thu 17:00 IST
});

test('GET /wallet: backward-compatible fields + sourceSplit, expiringSoon, weeklyCap, expiryNotices, showWeekendOutingCta; dismiss is owner-only', async () => {
  const w = await setup(2); const now = nowIso();
  await entry(w.db, 'u1', 5, 'DROP', { exp: addDays(now, 20) });
  const pod = await entry(w.db, 'u1', 4, 'pod_purchase', { exp: addDays(now, 5) });
  await entry(w.db, 'u2', 3, 'DROP', { exp: addDays(now, 1) }); // other user's data never leaks
  await runExpiryNudgeJob(w.db, now);
  const r = await w.http('GET', '/wallet', 'u1');
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.availableCoins, r.body.reservedCoins, r.body.expiringSoonCoins, r.body.simulated], [9, 0, 4, true]);
  assert.equal(r.body.entries.length, 2);
  assert.deepEqual(r.body.sourceSplit, { POOL: 5, ESSENTIALS: 4 });
  assert.deepEqual([r.body.expiringSoon.total, r.body.expiringSoon.within7Days, r.body.expiringSoon.within2Days], [4, 4, 0]);
  assert.deepEqual(r.body.expiringSoon.entries.map((e: J) => [e.coinEntryId, e.coins, e.source, e.windowDays]), [[pod, 4, 'ESSENTIALS', 7]]);
  assert.deepEqual(r.body.weeklyCap, { used: 9, cap: 40, remaining: 31, label: 'Assumption' });
  assert.equal(r.body.expiryNotices.length, 1); assert.equal(r.body.expiryNotices[0].windowDays, 7); assert.equal(r.body.expiryNotices[0].coinsExpiring, 4);
  assert.equal(typeof r.body.showWeekendOutingCta, 'boolean');

  const id = r.body.expiryNotices[0].id;
  assert.equal((await w.http('POST', `/wallet/notices/${id}/dismiss`, 'u2')).status, 404);
  assert.equal((await w.http('GET', '/wallet', 'u1')).body.expiryNotices.length, 1);
  assert.deepEqual((await w.http('POST', `/wallet/notices/${id}/dismiss`, 'u1')).body, { id, dismissed: true });
  assert.equal((await w.http('POST', `/wallet/notices/${id}/dismiss`, 'u1')).status, 200); // idempotent
  assert.equal((await w.http('GET', '/wallet', 'u1')).body.expiryNotices.length, 0);
  assert.equal((await w.http('POST', '/wallet/notices/nope/dismiss', 'u1')).status, 404);
  assert.equal((await w.app.inject({ method: 'GET', url: '/wallet' })).statusCode, 401);
  await w.close();
});
