/* Phase 6 verification: `npm run verify:coins -w @pocketloop/api` (no external network, mock Swiggy, in-memory SQLite). */
process.env.NODE_ENV = 'test';
process.env.SWIGGY_MODE = 'mock';
process.env.ALLOW_REAL_ORDERS = 'false';
delete process.env.WEB_URL;

import Fastify from 'fastify';
import { addMinutesIso, nowIso } from '@pocketloop/shared';
import { computeBudget } from '../auth/budget';
import { resetIdempotency, resetRateLimits } from '../auth/middleware';
import { registerAuthRoutes } from '../auth/routes';
import { registerCors } from '../cors';
import { createDb, type Db } from '../db/client';
import { migrate } from '../db/schema';
import { createSwiggyGateway } from '../mcp/gateway';
import { resetClock } from '../pools/clock';
import { payMember } from '../pools/payment';
import { registerAdminRoutes, registerPoolRoutes } from '../pools/routes';
import { joinPool } from '../pools/service';
import { tick } from '../pools/state-machine';
import { addDays, computeWallet, grantCoins, onPoolClosed } from './ledger';
import { registerWalletRoutes } from './routes';

type J = Record<string, any>;
const RID = 'rst_gate1_tiffins';
let passed = 0, failed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name}`, detail ?? ''); }
}

async function main() {
  const gw = createSwiggyGateway({});
  await gw.init();
  const base = nowIso();

  async function world(users: number) {
    resetRateLimits(); resetIdempotency(); resetClock();
    const db = await createDb('sqlite::memory:');
    await migrate(db);
    await migrate(db);
    for (let i = 1; i <= users; i++) {
      await db.run('INSERT INTO users (id, swiggy_ref_hash, verified_at, gate, pool_consent) VALUES (?, ?, ?, ?, 1)', [`u${i}`, `h${i}`, base, 'Main Gate']);
    }
    const app = Fastify();
    app.decorate('db', db);
    registerCors(app);
    registerAuthRoutes(app);
    registerPoolRoutes(app, gw);
    registerWalletRoutes(app);
    registerAdminRoutes(app, gw);
    await app.ready();
    const http = async (method: 'GET' | 'POST' | 'OPTIONS', url: string, user: string, body?: J, headers: Record<string, string> = {}) => {
      const r = await app.inject({ method, url, headers: { 'x-test-user-id': user, ...headers }, ...(body ? { payload: body } : {}) });
      return { status: r.statusCode, headers: r.headers, body: (r.body ? r.json() : {}) as J };
    };
    return { db, app, http };
  }
  const q = async (db: Db, sql: string) => (await db.query(sql)) as J[];
  const join = (db: Db, userId: string, min = 0) =>
    joinPool(db, gw, { userId, restaurantId: RID, items: [{ itemId: 'itm_g1_002', quantity: 1 }], fallback: 'SOLO', now: new Date(addMinutesIso(base, min)) });
  /** n members joined, paid and LOCKED. */
  async function locked(db: Db, n: number) {
    const m = [];
    for (let i = 1; i <= n; i++) m.push(await join(db, `u${i}`));
    await tick(db, gw, addMinutesIso(base, 15));
    for (let i = 1; i <= n; i++) await payMember(db, gw, { userId: `u${i}`, memberId: m[i - 1]!.memberId });
    return { pid: m[0]!.poolId, m };
  }

  console.log('CORS');
  {
    const { db, app, http } = await world(1);
    const pre = await http('OPTIONS', '/collect', 'u1', undefined, { origin: 'http://localhost:3000' });
    check('preflight 204 with credentials', pre.status === 204 && pre.headers['access-control-allow-credentials'] === 'true' && pre.headers['access-control-allow-origin'] === 'http://localhost:3000', pre.status);
    check('other origins get no allow header', !(await http('GET', '/wallet', 'u1', undefined, { origin: 'http://evil.example' })).headers['access-control-allow-origin']);
    await app.close(); await db.close();
  }

  console.log('pool stays joinable until its deadline; discount');
  {
    const { db, app } = await world(4);
    const a = await join(db, 'u1');
    const b = await join(db, 'u2', 14.9);
    check('joiner 14.9 minutes later shares the pool', a.poolId === b.poolId);
    const row = (await q(db, `SELECT quoted_paise, solo_paise FROM members WHERE id='${a.memberId}'`))[0]!;
    check('pooled quote = solo - 1000', Number(row.quoted_paise) === Number(row.solo_paise) - 1000 && a.quotedPaise === Number(row.quoted_paise), row);
    const c = await join(db, 'u3', 16);
    check('expired pool is settled, not reused', c.poolId !== a.poolId && (await q(db, `SELECT state FROM pools WHERE id='${a.poolId}'`))[0]!.state === 'UNFILLED');
    const offered = (await q(db, `SELECT quoted_paise, solo_paise FROM members WHERE id='${a.memberId}'`))[0]!;
    check('solo offer is full price', Number(offered.quoted_paise) === Number(offered.solo_paise), offered);
    await app.close(); await db.close();
  }

  console.log('pickup codes');
  {
    const { db, app, http } = await world(4);
    const { pid, m } = await locked(db, 3);
    const code = async (u: string) => (await http('GET', `/pools/${pid}`, u)).body.pool.myPickupCode as string;
    const c1 = await code('u1'), c2 = await code('u2');
    const collect = (u: string, c: string, h?: Record<string, string>) => http('POST', '/collect', u, { poolId: pid, code: c }, h);
    check('not collectable while LOCKED', (await collect('u1', c1)).body.error === 'NOT_COLLECTABLE');
    check('dispatch', (await http('POST', `/admin/pools/${pid}/dispatch`, 'u4')).body.state === 'OUT_FOR_DELIVERY');
    check("another student's code is rejected", (await collect('u1', c2)).body.error === 'INVALID_PICKUP_CODE');
    check('non-member cannot use a code', (await collect('u4', c1)).status === 404);
    check('drop card shows own code', (await http('GET', '/drops/active', 'u1')).body.drop.pickupCode === c1);
    const first = await collect('u1', c1, { 'idempotency-key': 'k1' });
    check('owner collects', first.body.memberState === 'DELIVERED', first.body);
    check('same Idempotency-Key replays', (await collect('u1', c1, { 'idempotency-key': 'k1' })).status === 200);
    check('code works only once', (await collect('u1', c1)).status === 409);
    check('hash cleared', (await q(db, `SELECT pickup_code_hash AS h FROM members WHERE id='${m[0]!.memberId}'`))[0]!.h === null);
    await collect('u2', c2);
    const last = await collect('u3', await code('u3'));
    check('last collection closes the pool', last.body.poolState === 'CLOSED', last.body);
    const w = (await http('GET', '/wallet', 'u1')).body;
    check('3 delivered -> 5 coins each', w.availableCoins === 5 && w.simulated === true, w);
    await onPoolClosed(db, pid, nowIso()); await onPoolClosed(db, pid, addDays(nowIso(), 1));
    check('replaying onPoolClosed adds nothing', (await q(db, 'SELECT * FROM coin_entries')).length === 3);
    await app.close(); await db.close();
  }

  console.log('tiers and lateness');
  {
    const { db, app } = await world(6);
    const run = async (n: number, lateMin: number) => {
      await db.run('DELETE FROM coin_entries'); await db.run('DELETE FROM members'); await db.run('DELETE FROM pools');
      await db.run("INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline, promised_at, arrived_at) VALUES ('p', 'k', 'r', 'CLOSED', ?, ?, ?, ?)",
        [base, base, base, addMinutesIso(base, lateMin)]);
      for (let i = 1; i <= n; i++) await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, 'p', ?, '[]', 1, 'SOLO', 'DELIVERED')", [`m${i}`, `u${i}`]);
      await onPoolClosed(db, 'p', base);
      return (await computeWallet(db, 'u1', base)).availableCoins;
    };
    const tiers = [];
    for (const n of [2, 3, 4, 5, 6]) tiers.push(await run(n, 0));
    check('tiers 2..6 -> 0,5,5,10,10', tiers.join() === '0,5,5,10,10', tiers);
    check('15 minutes late -> no bonus', (await run(3, 15)) === 5);
    check('16 minutes late -> +5', (await run(3, 16)) === 10);
    await app.close(); await db.close();
  }

  console.log('FIFO expiry and debits');
  {
    const { db, app } = await world(3);
    const g = (user: string, amount: number, kind: 'DROP' | 'USED' | 'RESERVED', ref: string, day: number) =>
      grantCoins(db, { userId: user, amount, kind, refKey: ref, createdAt: addDays(base, day), expiresAt: amount > 0 ? addDays(base, day + 30) : null });
    await g('u1', 5, 'DROP', 'a', 0); await g('u1', 10, 'DROP', 'b', 10); await g('u1', -7, 'USED', 'c', 11);
    const at = async (u: string, day: number) => (await computeWallet(db, u, addDays(base, day))).availableCoins;
    check('spend takes the oldest grant first', (await at('u1', 12)) === 8 && (await at('u1', 30)) === 8 && (await at('u1', 40)) === 0);
    await g('u2', 5, 'DROP', 'd', 0);
    check('valid on day 29, gone on day 30', (await at('u2', 29)) === 5 && (await at('u2', 30)) === 0);
    check('expiring soon', (await computeWallet(db, 'u2', addDays(base, 25))).expiringSoonCoins === 5);
    await g('u3', 10, 'DROP', 'e', 0); await g('u3', -4, 'RESERVED', 'f', 1);
    const w = await computeWallet(db, 'u3', addDays(base, 2));
    check('reservation is held back', w.availableCoins === 6 && w.reservedCoins === 4, w);
    check('duplicate refKey ignored', (await g('u3', 10, 'DROP', 'e', 3)) === false);
    await app.close(); await db.close();
  }

  console.log('admin: seed, time advance, arrive, deliver, missing, refund reversal');
  {
    const { db, app, http } = await world(1);
    const post = (url: string, body: J = {}) => http('POST', url, 'u1', body);
    const mine = (await post('/pools/join', { restaurantId: RID, fallback: 'SOLO', items: [{ itemId: 'itm_g1_002', name: 'x', quantity: 1, pricePaise: 1 }] })).body;
    const seeded = (await post('/admin/seed/students')).body;
    check('seed adds 2 to my pool', seeded.students?.length === 2 && seeded.pool.poolId === mine.poolId && seeded.neededForMin === 0, seeded);
    await post('/admin/time/advance', { minutes: 15 });
    const paid = (await post('/admin/seed/students', { poolId: mine.poolId, count: 1 })).body;
    check('seed pays only simulated students when PAYING', paid.paidMemberIds?.length === 2 && paid.students.length === 0 && paid.pool.state === 'PAYING', paid);
    check('I pay after the fast-forward', (await post(`/members/${mine.memberId}/pay`)).body.poolState === 'LOCKED');
    const pid = mine.poolId as string;
    await post(`/admin/pools/${pid}/dispatch`);
    const arrived = (await post(`/admin/pools/${pid}/arrive`, { forceLateMin: 16 })).body;
    check('forced 16 minutes late', Date.parse(arrived.arrivedAt) - Date.parse(arrived.promisedAt) === 16 * 60_000, arrived);
    const done = (await post(`/admin/pools/${pid}/deliver`)).body;
    check('deliver closes the pool', done.state === 'CLOSED', done);
    check('5 drop + 5 late', (await http('GET', '/wallet', 'u1')).body.availableCoins === 10);
    await grantCoins(db, { userId: 'u1', amount: -10, kind: 'USED', refKey: 'spend', createdAt: nowIso(new Date(Date.now() + 16 * 60_000)), expiresAt: null });
    const before = await computeBudget(db, 'u1');
    check('missing order accepted', (await post(`/admin/pools/${pid}/missing`, { memberId: mine.memberId })).status === 200);
    check('spent then refunded -> negative balance', (await http('GET', '/wallet', 'u1')).body.availableCoins === -10);
    check('budget no longer counts the order', before.spentPaise > 0 && (await computeBudget(db, 'u1')).spentPaise === 0);
    check('second missing report rejected', (await post(`/admin/pools/${pid}/missing`, { memberId: mine.memberId })).status === 409);
    await grantCoins(db, { userId: 'u1', amount: 5, kind: 'DROP', refKey: 'later', createdAt: nowIso(new Date(Date.now() + 3600_000)), expiresAt: null });
    check('later coins repay the debt first', (await http('GET', '/wallet', 'u1')).body.availableCoins === -5);
    await db.run("INSERT INTO users (id, swiggy_ref_hash) VALUES ('x', 'hx')");
    await grantCoins(db, { userId: 'x', amount: 5, kind: 'DROP', refKey: 'drop:p:mx', createdAt: base, expiresAt: addDays(base, 30) });
    await db.run("INSERT INTO orders (id, user_id, member_id, total_paise, mode, state, created_at) VALUES ('ox', 'x', 'mx', 1, 'POOL', 'REFUNDED', ?)", [base]);
    await grantCoins(db, { userId: 'x', amount: -5, kind: 'REVERSAL', refKey: 'rev:ox', createdAt: addDays(base, 40), expiresAt: null });
    check('reversing already-expired coins leaves 0, not -5', (await computeWallet(db, 'x', addDays(base, 41))).availableCoins === 0);
    await app.close(); await db.close(); resetClock();
  }

  await gw.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
