/* Phase 7 verification: `npm run verify:dineout -w @pocketloop/api` (no external network, mock Swiggy, in-memory SQLite). */
process.env.NODE_ENV = 'test';
process.env.SWIGGY_MODE = 'mock';
process.env.ALLOW_REAL_ORDERS = 'false';
process.env.ALLOW_REAL_BOOKINGS = 'false';

import Fastify from 'fastify';
import { addMinutesIso, MIN_BILL_PAISE, nowIso, TABLE_CAP } from '@pocketloop/shared';
import { resetIdempotency, resetRateLimits } from '../auth/middleware';
import { registerAuthRoutes } from '../auth/routes';
import { addDays, computeWallet, grantCoins, refundOrder } from '../coins/ledger';
import { createDb, type Db } from '../db/client';
import { migrate } from '../db/schema';
import { createSwiggyGateway } from '../mcp/gateway';
import { LLM_ALLOWED_TOOLS, SwiggyError } from '../mcp/types';
import { resetClock, simNow } from '../pools/clock';
import { PoolError } from '../pools/errors';
import { approveCrewCoins, createCrew, getCrewSummary, joinCrewByCode, listUserCrews } from './crews';
import { markBookingCancelled, settleBookingBill } from './redemptions';
import { registerDineoutRoutes } from './routes';
import { bookDineoutTable, getDineoutSlots, searchDineout, type DineoutGateway } from './service';

type J = Record<string, any>;
let passed = 0, failed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name}`, detail ?? ''); }
}
const codeOf = (p: Promise<unknown>) => p.then(() => 'OK', (e) => (e instanceof PoolError ? e.code : e instanceof Error ? e.message : String(e)));

const base = nowIso();
const past = addMinutesIso(base, -1440);
const bookBody = (crewId: string, extra: J = {}) => ({
  crewId, restaurantId: 'dn_cafe_quietude', restaurantName: 'Cafe Quietude', slotId: 'slot_1600',
  reservationTime: '2026-12-19T16:00:00+05:30', guestCount: 4, latitude: 13.0, longitude: 80.2, ...extra,
});

async function main() {
  const gw = createSwiggyGateway({});
  await gw.init();

  async function world(users: number) {
    resetRateLimits(); resetIdempotency(); resetClock();
    const db = await createDb('sqlite::memory:');
    await migrate(db);
    await migrate(db); // idempotent (ensureColumn)
    for (let i = 1; i <= users; i++) {
      await db.run('INSERT INTO users (id, swiggy_ref_hash, verified_at, gate, pool_consent, crew_consent) VALUES (?, ?, ?, ?, 1, 1)', [`u${i}`, `h${i}`, base, 'Main Gate']);
    }
    const app = Fastify();
    app.decorate('db', db);
    registerAuthRoutes(app);
    registerDineoutRoutes(app, gw);
    await app.ready();
    const http = async (method: 'GET' | 'POST', url: string, user: string, body?: J, headers: J = {}) => {
      const r = await app.inject({ method, url, headers: { 'x-test-user-id': user, ...headers }, ...(body ? { payload: body } : {}) });
      return { status: r.statusCode, body: (r.body ? r.json() : {}) as J, raw: r.body };
    };
    return { db, app, http };
  }
  const grant = (db: Db, userId: string, amount: number, ref: string, expiresAt = addDays(base, 20), at = past) =>
    grantCoins(db, { userId, amount, kind: 'DROP', refKey: ref, expiresAt, createdAt: at });
  const avail = async (db: Db, u: string) => (await computeWallet(db, u, simNow().toISOString())).availableCoins;
  const entries = async (db: Db, like: string) => (await db.query<J>('SELECT * FROM coin_entries WHERE ref_key LIKE ? ORDER BY ref_key', [like])) as J[];

  console.log('Schema');
  {
    const { db } = await world(1);
    const cols = ((await db.query<J>('PRAGMA table_info(crew_members)')) as J[]).map((c) => c.name);
    check('crew_members has approved_coins + approved_at', cols.includes('approved_coins') && cols.includes('approved_at'), cols);
    await db.close();
  }

  console.log('Crew creation, invite join, privacy');
  {
    const { db, http } = await world(4);
    await db.run("UPDATE users SET crew_consent = 0 WHERE id = 'u4'");
    const c = await http('POST', '/crews', 'u1', { name: '  Weekend Gang ' });
    const code = c.body.crew?.inviteCode as string;
    check('POST /crews returns crew with 6-char uppercase invite code', c.status === 200 && /^[A-Z0-9]{6}$/.test(code) && c.body.crew.name === 'Weekend Gang', c.body);
    check('creator is a member with approved_coins = 0', ((await db.query<J>('SELECT approved_coins FROM crew_members WHERE user_id = ?', ['u1'])) as J[])[0]?.approved_coins === 0);
    check('non-consenting user is blocked (403)', (await http('POST', '/crews', 'u4', { name: 'x' })).status === 403 && (await http('GET', '/crews', 'u4')).status === 403);
    check('unknown invite code -> 404 CREW_NOT_FOUND', (await http('POST', '/crews/join', 'u2', { inviteCode: 'ZZZZZZ' })).body.error === 'CREW_NOT_FOUND');
    const j1 = await http('POST', '/crews/join', 'u2', { inviteCode: code.toLowerCase() });
    const j2 = await http('POST', '/crews/join', 'u2', { inviteCode: code });
    check('join by code (case-insensitive), idempotent', j1.status === 200 && j2.status === 200 && ((await db.query<J>('SELECT 1 FROM crew_members WHERE user_id = ?', ['u2'])) as J[]).length === 1);
    check('non-member cannot read a crew (403)', (await http('GET', `/crews/${c.body.crew.id}`, 'u3')).status === 403);

    // plant orders/items for u2 and make sure none of it can leak
    await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES ('m1','p1','u2',?,15000,'SOLO','DELIVERED')", [JSON.stringify([{ name: 'SECRET_MASALA_DOSA' }])]);
    await db.run("INSERT INTO orders (id, user_id, member_id, total_paise, mode, state, created_at) VALUES ('o1','u2','m1',987654,'POOL','PAID',?)", [base]);
    const s = await http('GET', `/crews/${c.body.crew.id}`, 'u1');
    check('summary hides member orders/items/spend', s.status === 200 && !/SECRET_MASALA|items|987654|total_paise|quoted|spend/i.test(s.raw), s.raw);
    check('summary shape: members, totals, cap, bookings, redemptions',
      s.body.members.length === 2 && s.body.totalApprovedCoins === 0 && s.body.usableCoinsForTable === 0 && s.body.tableCap === TABLE_CAP && Array.isArray(s.body.bookings) && Array.isArray(s.body.redemptions), s.body);
    const l = await http('GET', '/crews', 'u2');
    check('GET /crews lists my crews, still no orders', l.body.crews.length === 1 && !/SECRET_MASALA|987654/.test(l.raw));
    await db.close();
  }

  console.log('Owner-only approval, cap, post-refund blocking');
  {
    const { db, http } = await world(4);
    const crew = (await createCrew(db, 'u1', 'Gang')).crew;
    await joinCrewByCode(db, 'u2', crew.inviteCode);
    await joinCrewByCode(db, 'u3', crew.inviteCode);
    await grant(db, 'u1', 150, 'drop:pA:mA'); await grant(db, 'u2', 100, 'drop:pB:mB'); await grant(db, 'u3', 10, 'drop:pC:mC');

    check('approve more than own balance -> 400 INSUFFICIENT_COINS', (await http('POST', `/crews/${crew.id}/coins`, 'u1', { coins: 151 })).body.error === 'INSUFFICIENT_COINS');
    check('approve negative / fractional -> 400', (await http('POST', `/crews/${crew.id}/coins`, 'u1', { coins: -1 })).status === 400 && (await http('POST', `/crews/${crew.id}/coins`, 'u1', { coins: 1.5 })).status === 400);
    check('non-member cannot approve (403)', (await http('POST', `/crews/${crew.id}/coins`, 'u4', { coins: 0 })).status === 403);
    const a1 = await http('POST', `/crews/${crew.id}/coins`, 'u1', { coins: 150 });
    const a2 = await http('POST', `/crews/${crew.id}/coins`, 'u2', { coins: 100 });
    check('owner approves own coins', a1.status === 200 && a1.body.approvedCoins === 150 && a2.body.approvedCoins === 100, a1.body);
    const rows = (await db.query<J>('SELECT user_id, approved_coins, approved_at FROM crew_members ORDER BY user_id')) as J[];
    check('approval touches only the caller row and stamps approved_at', rows.find((r) => r.user_id === 'u1')!.approved_coins === 150 && rows.find((r) => r.user_id === 'u3')!.approved_coins === 0 && !!rows.find((r) => r.user_id === 'u1')!.approved_at);
    const s = await getCrewSummary(db, 'u1', crew.id);
    check('totalApprovedCoins 250, usableCoinsForTable capped at 200', s.totalApprovedCoins === 250 && s.usableCoinsForTable === TABLE_CAP, s);

    const over = await codeOf(bookDineoutTable(db, gw, 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u1', coins: 150 }, { userId: 'u2', coins: 51 }] })));
    check('201 coins -> TABLE_CAP_EXCEEDED, nothing written', over === 'TABLE_CAP_EXCEEDED' && ((await db.query<J>('SELECT 1 FROM bookings')) as J[]).length === 0, over);
    check('allocating beyond a member\'s approval -> COINS_NOT_APPROVED', (await codeOf(bookDineoutTable(db, gw, 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u2', coins: 101 }] })))) === 'COINS_NOT_APPROVED');
    check('allocating a non-member -> NOT_CREW_MEMBER', (await codeOf(bookDineoutTable(db, gw, 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u4', coins: 1 }] })))) === 'NOT_CREW_MEMBER');
    check('non-member cannot book for the crew', (await codeOf(bookDineoutTable(db, gw, 'u4', bookBody(crew.id)))) === 'NOT_CREW_MEMBER');

    // u3: approve 10, then the order that earned them is refunded -> balance no longer covers the pledge
    await approveCrewCoins(db, 'u3', crew.id, 10);
    await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES ('mC','pC','u3','[]',1000,'SOLO','DELIVERED')");
    await db.run("INSERT INTO orders (id, user_id, member_id, total_paise, mode, state, created_at) VALUES ('oC','u3','mC',1000,'POOL','PAID',?)", [base]);
    await refundOrder(db, 'oC', nowIso());
    check('refund drops u3 wallet to 0', (await avail(db, 'u3')) === 0);
    check('refunded member blocked at booking (live wallet check)', (await codeOf(bookDineoutTable(db, gw, 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u3', coins: 10 }] })))) === 'INSUFFICIENT_COINS');
    check('refunded member cannot approve more coins', (await codeOf(approveCrewCoins(db, 'u3', crew.id, 5))) === 'INSUFFICIENT_COINS');

    // refund AFTER spending -> negative balance
    await grant(db, 'u4', 10, 'drop:pD:mD');
    await joinCrewByCode(db, 'u4', crew.inviteCode); await approveCrewCoins(db, 'u4', crew.id, 10);
    const bk = await bookDineoutTable(db, gw, 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u4', coins: 10 }] }));
    await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES ('mD','pD','u4','[]',1000,'SOLO','DELIVERED')");
    await db.run("INSERT INTO orders (id, user_id, member_id, total_paise, mode, state, created_at) VALUES ('oD','u4','mD',1000,'POOL','PAID',?)", [base]);
    await refundOrder(db, 'oD', nowIso());
    check('post-spend refund leaves wallet negative', (await avail(db, 'u4')) < 0, await avail(db, 'u4'));
    check('negative wallet: approve (>0) rejected', (await codeOf(approveCrewCoins(db, 'u4', crew.id, 1))) === 'INSUFFICIENT_COINS');
    check('negative wallet: withdrawing the pledge (0) is allowed', (await codeOf(approveCrewCoins(db, 'u4', crew.id, 0))) === 'OK');
    void bk;
    await db.close();
  }

  console.log('Quiet hours, search, attribution');
  {
    const search = await searchDineout(gw, 'u1', { latitude: 13, longitude: 80.2, query: 'cafe' });
    check('search returns restaurants + Powered by Dineout attribution', search.restaurants.length > 0 && search.attribution.text === 'Powered by Dineout' && search.attribution.provider === 'dineout', search.attribution);
    check('top matches enriched with details', !!(search.restaurants[0] as J).details);
    const sl = await getDineoutSlots(gw, 'u1', { restaurantId: 'dn_terrace_kitchen', date: '2026-12-19', latitude: 13, longitude: 80.2 });
    const by = (id: string) => sl.slots.find((s: J) => s.slot_id === id) as J;
    check('afternoon 16:00 and 17:00 flagged recommendedQuietHour with rationale', by('slot_1600').recommendedQuietHour === true && by('slot_1700').recommendedQuietHour === true && typeof by('slot_1600').quietHourRationale === 'string');
    check('peak 12:30 and 19:30 not flagged', by('slot_1230').recommendedQuietHour === false && by('slot_1930').recommendedQuietHour === false);
    const e = await getDineoutSlots(gw, 'u1', { restaurantId: 'dn_terrace_kitchen', date: '2026-12-25', latitude: 13, longitude: 80.2 });
    check('empty day handled', e.empty === true && e.slots.length === 0 && e.attribution.provider === 'dineout');
    const flagged = await getDineoutSlots(gw, 'u1', { restaurantId: 'dn_terrace_kitchen', date: '2026-12-18', latitude: 13, longitude: 80.2 });
    check('fixture quietHour flag honoured (20:00)', (flagged.slots.find((s: J) => s.slot_id === 'slot_2000') as J).recommendedQuietHour === true);
  }

  console.log('Simulated booking, bill settlement, cancel');
  {
    const { db, http } = await world(3);
    const crew = (await createCrew(db, 'u1', 'Gang')).crew;
    await joinCrewByCode(db, 'u2', crew.inviteCode);
    const exp1 = addDays(base, 5), exp2 = addDays(base, 25);
    await grant(db, 'u1', 30, 'drop:p1:m1', exp1, addMinutesIso(base, -2000));
    await grant(db, 'u1', 30, 'drop:p2:m2', exp2, addMinutesIso(base, -1000));
    await grant(db, 'u2', 50, 'drop:p3:m3', exp2);
    await approveCrewCoins(db, 'u1', crew.id, 60); await approveCrewCoins(db, 'u2', crew.id, 50);

    const calls0 = gw.recentCalls().filter((c) => c.tool === 'book_table').length;
    const r = await http('POST', '/dineout/book', 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u1', coins: 40 }, { userId: 'u2', coins: 20 }] }));
    const bk = r.body.booking;
    check('ALLOW_REAL_BOOKINGS=false -> simulated CONFIRMED booking', r.status === 200 && bk.simulated === true && bk.status === 'CONFIRMED' && /^sim_bk_/.test(bk.swiggyOrderId), r.body);
    check('book_table never invoked, not LLM-allowed', gw.recentCalls().filter((c) => c.tool === 'book_table').length === calls0 && !LLM_ALLOWED_TOOLS.has('book_table'));
    check('RESERVED ledger rows: negative, ref res:<booking>:<user>', (await entries(db, `res:${bk.id}:%`)).map((e) => `${e.ref_key}=${e.amount}/${e.kind}`).join() === `res:${bk.id}:u1=-40/RESERVED,res:${bk.id}:u2=-20/RESERVED`);
    check('redemptions RESERVED, wallet reflects reservation', r.body.redemptions.every((x: J) => x.state === 'RESERVED') && (await avail(db, 'u1')) === 20 && (await computeWallet(db, 'u1', nowIso())).reservedCoins === 40);

    const again = await http('POST', '/dineout/book', 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u1', coins: 10 }] }), { 'idempotency-key': 'k1' });
    const again2 = await http('POST', '/dineout/book', 'u1', bookBody(crew.id, { coinAllocations: [{ userId: 'u1', coins: 10 }] }), { 'idempotency-key': 'k1' });
    check('Idempotency-Key replays the same booking (no double reserve)', again.body.booking.id === again2.body.booking.id && ((await db.query<J>('SELECT 1 FROM bookings')) as J[]).length === 2);
    await markBookingCancelled(db, 'u1', again.body.booking.id);

    const low = await http('POST', `/dineout/bookings/${bk.id}/settle`, 'u1', { billPaise: MIN_BILL_PAISE - 1 });
    check('bill under Rs 1,000 -> 400 MIN_BILL_NOT_MET, coins stay RESERVED', low.status === 400 && low.body.error === 'MIN_BILL_NOT_MET' && (await avail(db, 'u1')) === 20 && ((await db.query<J>("SELECT 1 FROM redemptions WHERE booking_id = ? AND state = 'RESERVED'", [bk.id])) as J[]).length === 2);
    const before = (await avail(db, 'u1')) + (await avail(db, 'u2'));
    const ok = await http('POST', `/dineout/bookings/${bk.id}/settle`, 'u1', { billPaise: MIN_BILL_PAISE });
    check('bill = Rs 1,000 settles: COMPLETED, redemptions USED', ok.status === 200 && ok.body.booking.status === 'COMPLETED' && ok.body.redemptions.every((x: J) => x.state === 'USED'), ok.body);
    const rel = await entries(db, `rel:${bk.id}:u1%`), used = await entries(db, `used:${bk.id}:%`);
    check('RELEASED +coins keeps original expiries (30@exp1 + 10@exp2)', rel.length === 2 && rel[0]!.amount === 30 && rel[0]!.expires_at === exp1 && rel[1]!.amount === 10 && rel[1]!.expires_at === exp2 && rel.every((e) => e.kind === 'RELEASED'), rel);
    check('USED -coins per member (u1 -40, u2 -20)', used.map((e) => `${e.ref_key}=${e.amount}/${e.kind}`).join() === `used:${bk.id}:u1=-40/USED,used:${bk.id}:u2=-20/USED`);
    check('no double deduction: balances unchanged by settlement', (await avail(db, 'u1')) + (await avail(db, 'u2')) === before && (await avail(db, 'u1')) === 20 && (await avail(db, 'u2')) === 30);
    check('reservedCoins back to 0', (await computeWallet(db, 'u1', nowIso())).reservedCoins === 0);
    const w2 = await http('POST', `/dineout/bookings/${bk.id}/settle`, 'u1', { billPaise: 200000 });
    check('settling twice is refused (409), nothing re-posted', w2.status === 409 && (await entries(db, `used:${bk.id}:%`)).length === 2);
    check('cannot cancel a completed booking', (await http('POST', `/dineout/bookings/${bk.id}/cancel`, 'u1')).status === 409);
    check('non-member cannot settle', (await http('POST', `/dineout/bookings/${bk.id}/settle`, 'u3', { billPaise: 200000 })).status === 403);

    // cancel with original expiry intact (spans two lots)
    const w0 = await avail(db, 'u2');
    const b2 = (await bookDineoutTable(db, gw, 'u2', bookBody(crew.id, { coinAllocations: [{ userId: 'u2', coins: 30 }, { userId: 'u1', coins: 20 }] }))).booking;
    const c1 = await http('POST', `/dineout/bookings/${b2.id}/cancel`, 'u2');
    check('"mark cancelled": booking CANCELLED, redemptions RELEASED', c1.status === 200 && c1.body.booking.status === 'CANCELLED' && c1.body.redemptions.every((x: J) => x.state === 'RELEASED'), c1.body);
    const rel2 = await entries(db, `rel:${b2.id}:%`);
    check('released coins carry the original grant expiry', rel2.length >= 1 && rel2.every((e) => e.amount > 0 && e.kind === 'RELEASED' && [exp1, exp2].includes(e.expires_at)) && rel2.filter((e) => e.user_id === 'u1').reduce((n, e) => n + e.amount, 0) === 20 && rel2.filter((e) => e.user_id === 'u2').reduce((n, e) => n + e.amount, 0) === 30, rel2);
    check('balances fully restored after cancel', (await avail(db, 'u2')) === w0 && (await avail(db, 'u1')) === 20);
    const c2 = await http('POST', `/dineout/bookings/${b2.id}/cancel`, 'u2');
    check('cancel is idempotent (no double release)', c2.status === 200 && (await entries(db, `rel:${b2.id}:%`)).length === rel2.length);
    check('cannot settle a cancelled booking', (await http('POST', `/dineout/bookings/${b2.id}/settle`, 'u1', { billPaise: 200000 })).status === 409);

    const sum = await http('GET', `/crews/${crew.id}`, 'u1');
    check('crew summary lists bookings + redemptions, still no orders', sum.body.bookings.length === 3 && sum.body.redemptions.length >= 4 && !/items|total_paise|quoted/.test(sum.raw));
    const spanLots = await (async () => {
      // 40 coins at u1: lots are 30@exp1 then 30@exp2 -> a 40-coin reservation records both expiries
      const w = await world(2);
      const cr = (await createCrew(w.db, 'u1', 'G')).crew;
      await grant(w.db, 'u1', 30, 'drop:q1:m1', exp1, addMinutesIso(base, -2000)); await grant(w.db, 'u1', 30, 'drop:q2:m2', exp2, addMinutesIso(base, -1000));
      await approveCrewCoins(w.db, 'u1', cr.id, 40);
      const b = (await bookDineoutTable(w.db, gw, 'u1', bookBody(cr.id))).booking; // auto-allocation from approvals
      const lots = JSON.parse(((await w.db.query<J>('SELECT lots_json FROM redemptions WHERE booking_id = ?', [b.id])) as J[])[0]!.lots_json);
      await w.db.close();
      return lots;
    })();
    check('auto-allocation uses approvals; reservation records FIFO lots', JSON.stringify(spanLots) === JSON.stringify([{ coins: 30, expiresAt: exp1 }, { coins: 10, expiresAt: exp2 }]), spanLots);
    await db.close();
  }

  console.log('Real-booking gate (stub gateway, single attempt)');
  {
    const prev = { mode: process.env.SWIGGY_MODE, flag: process.env.ALLOW_REAL_BOOKINGS };
    let LIVE = 'mock';
    const mk = async () => {
      process.env.SWIGGY_MODE = 'mock'; // auth routes refuse staging without real keys
      const w = await world(1);
      const cr = (await createCrew(w.db, 'u1', 'G')).crew;
      await grant(w.db, 'u1', 40, 'drop:r1:m1'); await approveCrewCoins(w.db, 'u1', cr.id, 40);
      process.env.SWIGGY_MODE = LIVE;
      return { ...w, cr };
    };
    const stub = (impl: () => Promise<unknown>) => { const calls: string[] = []; const g: DineoutGateway = { callAsLlm: gw.callAsLlm.bind(gw), call: async (_u, _s, t) => { calls.push(t); return impl(); } }; return { g, calls }; };

    process.env.ALLOW_REAL_BOOKINGS = 'true';
    { const w = await mk(); const s = stub(async () => ({})); const r = await bookDineoutTable(w.db, s.g, 'u1', bookBody(w.cr.id)); check('flag true but SWIGGY_MODE=mock -> still simulated, no gateway call', r.booking.simulated && s.calls.length === 0); await w.db.close(); }

    LIVE = 'staging';
    { const w = await mk(); const s = stub(async () => ({ orderId: 'SWG-123' })); const r = await bookDineoutTable(w.db, s.g, 'u1', bookBody(w.cr.id)); check('real: one book_table call, simulated=0, order id stored', !r.booking.simulated && r.booking.swiggyOrderId === 'SWG-123' && r.booking.status === 'CONFIRMED' && s.calls.join() === 'book_table', r); await w.db.close(); }
    { const w = await mk(); const s = stub(async () => ({})); const r = await bookDineoutTable(w.db, s.g, 'u1', bookBody(w.cr.id)); check('real: no orderId -> UNCONFIRMED, "check the Swiggy app", coins stay reserved, no retry', r.booking.status === 'UNCONFIRMED' && /Swiggy app/.test(String(r.message)) && s.calls.length === 1 && (await avail(w.db, 'u1')) === 0, r); await w.db.close(); }
    { const w = await mk(); const s = stub(async () => { throw new SwiggyError('timeout', { code: 'TIMEOUT' }); }); const r = await bookDineoutTable(w.db, s.g, 'u1', bookBody(w.cr.id)); check('real: timeout -> UNCONFIRMED (no blind retry)', r.booking.status === 'UNCONFIRMED' && s.calls.length === 1, r); await w.db.close(); }
    { const w = await mk(); const s = stub(async () => { throw new SwiggyError('sold out', { code: 'SLOT_UNAVAILABLE', status: 409 }); }); const e = await codeOf(bookDineoutTable(w.db, s.g, 'u1', bookBody(w.cr.id))); check('real: definite failure -> FAILED and coins released', e === 'sold out' && (await avail(w.db, 'u1')) === 40 && ((await w.db.query<J>("SELECT status FROM bookings")) as J[])[0]!.status === 'FAILED', e); await w.db.close(); }
    process.env.SWIGGY_MODE = prev.mode; process.env.ALLOW_REAL_BOOKINGS = prev.flag;
  }

  console.log('Routes');
  {
    const { db, http } = await world(2);
    check('unauthenticated search -> 401', (await (async () => { const r = await (await world(1)).app.inject({ method: 'GET', url: '/dineout/search?latitude=13&longitude=80' }); return r.statusCode; })()) === 401);
    const s = await http('GET', '/dineout/search?latitude=13&longitude=80.2&query=cafe', 'u1');
    check('GET /dineout/search', s.status === 200 && s.body.attribution.text === 'Powered by Dineout');
    const sl = await http('GET', '/dineout/slots?latitude=13&longitude=80.2&restaurantId=dn_cafe_quietude&date=2026-12-19', 'u1');
    check('GET /dineout/slots', sl.status === 200 && Array.isArray(sl.body.slots));
    check('bad slots query -> 400', (await http('GET', '/dineout/slots?latitude=13&longitude=80.2&date=x', 'u1')).status === 400);
    check('book validation (Zod) -> 400', (await http('POST', '/dineout/book', 'u1', { crewId: 'x' })).status === 400);
    await db.run("UPDATE users SET crew_consent = 0 WHERE id = 'u2'");
    check('book/settle/cancel need crew consent (403)', (await http('POST', '/dineout/book', 'u2', {})).status === 403 && (await http('POST', '/dineout/bookings/x/settle', 'u2', { billPaise: 1 })).status === 403 && (await http('POST', '/dineout/bookings/x/cancel', 'u2')).status === 403);
    check('unknown booking -> 404', (await http('POST', '/dineout/bookings/nope/cancel', 'u1')).status === 404);
    await db.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
