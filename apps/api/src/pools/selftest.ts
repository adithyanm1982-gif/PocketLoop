/* Phase 5 verification: `npm run verify:pools -w @pocketloop/api` (no external network, mock Swiggy, in-memory SQLite). */
process.env.NODE_ENV = 'test';
process.env.SWIGGY_MODE = 'mock';
process.env.ALLOW_REAL_ORDERS = 'false';

import Fastify from 'fastify';
import { addMinutesIso, nowIso } from '@pocketloop/shared';
import { resetIdempotency, resetRateLimits } from '../auth/middleware';
import { registerAuthRoutes } from '../auth/routes';
import { createDb, type Db } from '../db/client';
import { migrate } from '../db/schema';
import { createSwiggyGateway } from '../mcp/gateway';
import { SwiggyError } from '../mcp/types';
import type { LlmGateway } from './cart';
import { PoolError } from './errors';
import { subscribePool } from './events';
import { payMember } from './payment';
import { registerPoolRoutes } from './routes';
import { joinPool, leavePool, type JoinResult } from './service';
import { poolSnapshot } from './snapshot';
import { tick } from './state-machine';

type J = Record<string, any>;
const RID = 'rst_gate1_tiffins';
const DOSA = [{ itemId: 'itm_g1_002', quantity: 1 }];
let passed = 0, failed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name}`, detail ?? ''); }
}
const codeOf = async (p: Promise<unknown>) => p.then(() => 'OK', (e) => (e instanceof PoolError ? e.code : String(e)));

async function main() {
  const real = createSwiggyGateway({});
  await real.init();
  // Fault injection on top of the mock: price bump and out-of-stock, per user.
  const bump = new Map<string, number>();
  const oos = new Set<string>();
  const gw: LlmGateway = {
    async callAsLlm(u, s, t, a, c) {
      if (t === 'update_food_cart' && oos.has(u) && (a.items as unknown[]).length) throw new SwiggyError('oos', { code: 'ITEM_OUT_OF_STOCK' });
      const out = (await real.callAsLlm(u, s, t, a, c)) as J;
      if (t === 'get_food_cart' && bump.has(u)) return { ...out, pricing: { ...out.pricing, to_pay: out.pricing.to_pay + bump.get(u)! } };
      return out;
    },
  };

  const base = nowIso();
  const at = (min: number) => addMinutesIso(base, min);

  async function world(users: number) {
    resetRateLimits(); resetIdempotency(); bump.clear(); oos.clear();
    const db = await createDb('sqlite::memory:');
    await migrate(db);
    await migrate(db); // idempotent
    for (let i = 1; i <= users; i++) {
      await db.run('INSERT INTO users (id, swiggy_ref_hash, verified_at, gate, pool_consent) VALUES (?, ?, ?, ?, 1)', [`u${i}`, `h${i}`, base, 'Main Gate']);
    }
    const app = Fastify();
    app.decorate('db', db);
    registerAuthRoutes(app);
    registerPoolRoutes(app, gw);
    await app.ready();
    const http = async (method: 'GET' | 'POST', url: string, user: string, body?: J) => {
      const r = await app.inject({ method, url, headers: { 'x-test-user-id': user }, ...(body ? { payload: body } : {}) });
      return { status: r.statusCode, body: r.json() as J, raw: r.body };
    };
    return { db, app, http };
  }
  const join = (db: Db, userId: string, fallback: 'SOLO' | 'CANCEL' = 'SOLO', min = 0) =>
    joinPool(db, gw, { userId, restaurantId: RID, items: DOSA, fallback, now: new Date(at(min)) });
  const q = async (db: Db, sql: string) => (await db.query(sql)) as J[];
  const state = async (db: Db, id: string) => (await q(db, `SELECT state FROM members WHERE id = '${id}'`))[0]!.state;
  const poolState = async (db: Db, id: string) => (await q(db, `SELECT state FROM pools WHERE id = '${id}'`))[0]!.state;

  console.log('concurrent joins, capacity');
  {
    const { db, app } = await world(7);
    const six = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => join(db, `u${i}`)));
    check('six concurrent joins share one pool', new Set(six.map((r) => r.poolId)).size === 1);
    check('6th join starts PAYING', (await poolState(db, six[0]!.poolId)) === 'PAYING');
    const seventh = await join(db, 'u7');
    check('7th joiner opens a 2nd pool', seventh.poolId !== six[0]!.poolId && seventh.poolState === 'OPEN');
    check('second join by same user -> ALREADY_IN_POOL', (await codeOf(join(db, 'u7'))) === 'ALREADY_IN_POOL');
    check('leave while PAYING -> POOL_NOT_OPEN', (await codeOf(leavePool(db, 'u1', six[0]!.poolId))) === 'POOL_NOT_OPEN');
    await leavePool(db, 'u7', seventh.poolId);
    check('leave while OPEN frees the user', (await join(db, 'u7')).memberState === 'JOINED');
    check('one OPEN pool per key', (await q(db, "SELECT key FROM pools WHERE state='OPEN' GROUP BY key HAVING COUNT(*) > 1")).length === 0);
    await app.close(); await db.close();
  }

  console.log('eligibility');
  {
    const { db, app, http } = await world(2);
    await db.run("UPDATE users SET pool_consent = 0 WHERE id = 'u2'");
    check('no consent -> rejected', (await codeOf(join(db, 'u2'))) === 'CONSENT_OR_VERIFICATION_REQUIRED');
    const closed = joinPool(db, gw, { userId: 'u1', restaurantId: 'rst_midnight_dosa', items: DOSA, fallback: 'SOLO' });
    check('closed restaurant -> SOLO_CUTOFF_PASSED', (await codeOf(closed)) === 'SOLO_CUTOFF_PASSED');
    const r = await http('POST', '/pools/join', 'u1', { restaurantId: RID, fallback: 'SOLO', items: [{ itemId: 'itm_g1_002', name: 'x', quantity: 1, pricePaise: 1 }] });
    check('HTTP join ignores the client price', r.status === 200 && r.body.quotedPaise > 6000, r.body);
    check('GET /pools/active returns it', (await http('GET', '/pools/active', 'u1')).body.pool?.poolId === r.body.poolId);
    check('non-member GET /pools/:id -> 404', (await http('GET', `/pools/${r.body.poolId}`, 'u2')).status === 404);
    await app.close(); await db.close();
  }

  console.log('minute 10 notice, minute 15 unfilled');
  {
    const { db, app, http } = await world(2);
    const a = await join(db, 'u1', 'SOLO');
    const b = await join(db, 'u2', 'CANCEL');
    let events = 0;
    const off = subscribePool(a.poolId, () => events++);
    await tick(db, gw, at(9.9));
    check('nothing before minute 10', events === 0);
    await tick(db, gw, at(10)); await tick(db, gw, at(11));
    check('notice emitted exactly once', events === 1, events);
    check('notice reads "1 more needed"', (await poolSnapshot(db, a.poolId, 'u1'))!.noticeMessage === '1 more needed');
    await tick(db, gw, at(15)); await tick(db, gw, at(15));
    check('pool UNFILLED', (await poolState(db, a.poolId)) === 'UNFILLED');
    check('SOLO fallback offered, CANCEL cancelled', (await state(db, a.memberId)) === 'SOLO_OFFERED' && (await state(db, b.memberId)) === 'CANCELLED');
    check('no order without confirmation', (await q(db, 'SELECT * FROM orders')).length === 0);
    check("cannot confirm someone else's offer", (await http('POST', `/members/${a.memberId}/solo`, 'u2')).status === 403);
    bump.set('u1', 500);
    const changed = await http('POST', `/members/${a.memberId}/solo`, 'u1');
    check('solo price change is gated', changed.body.error === 'PRICE_CHANGED', changed.body);
    const s1 = await http('POST', `/members/${a.memberId}/solo`, 'u1', { acceptPriceChange: true });
    const s2 = await http('POST', `/members/${a.memberId}/solo`, 'u1', { acceptPriceChange: true });
    check('solo confirmed once', s1.status === 200 && s2.body.orderId === s1.body.orderId && (await q(db, "SELECT * FROM orders WHERE mode='SOLO'")).length === 1, s1.body);
    off(); await app.close(); await db.close();
  }

  console.log('lock -> pay -> LOCKED, privacy, SSE');
  {
    const { db, app, http } = await world(4);
    const m: JoinResult[] = [];
    for (const u of ['u1', 'u2', 'u3']) m.push(await join(db, u));
    const pid = m[0]!.poolId;
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/pools/${pid}/events`, { headers: { 'x-test-user-id': 'u1' }, signal: ac.signal });
    const reader = res.body!.getReader();
    let stream = '';
    const until = async (text: string) => {
      const timeout = setTimeout(() => ac.abort(), 3000);
      while (!stream.includes(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        stream += new TextDecoder().decode(value);
      }
      clearTimeout(timeout);
      return stream.includes(text);
    };
    check('SSE initial snapshot', res.headers.get('content-type') === 'text/event-stream' && (await until('"state":"OPEN"')));
    await tick(db, gw, at(15));
    check('SSE live PAYING update', await until('"state":"PAYING"'));

    check("cannot pay for another member", (await http('POST', `/members/${m[1]!.memberId}/pay`, 'u1')).status === 403);
    for (let i = 0; i < 3; i++) {
      const r = await http('POST', `/members/${m[i]!.memberId}/pay`, `u${i + 1}`);
      check(`u${i + 1} paid (simulated)`, r.status === 200 && r.body.simulated === true, r.body);
    }
    check('locks as soon as all have paid', (await poolState(db, pid)) === 'LOCKED');
    check('SSE live LOCKED update', await until('"state":"LOCKED"'));
    ac.abort();
    const orders = await q(db, "SELECT * FROM orders WHERE mode='POOL' AND state='CONFIRMED'");
    check('3 POOL orders at quoted price', orders.length === 3 && orders.every((o) => Number(o.total_paise) === m[0]!.quotedPaise));

    const views = await Promise.all([1, 2, 3].map((i) => http('GET', `/pools/${pid}`, `u${i}`)));
    const codes = views.map((v) => v.body.pool.myPickupCode as string);
    check('unique 6-digit pickup codes', codes.every((c) => /^\d{6}$/.test(c)) && new Set(codes).size === 3, codes);
    const hashes = await q(db, 'SELECT pickup_code_hash AS h FROM members');
    check('only hashes stored', hashes.every((r) => /^[0-9a-f]{64}$/.test(r.h)));
    check('no peer ids, items or codes in a view', !views[0]!.raw.includes(m[1]!.memberId) && !views[0]!.raw.includes('u2') && !views[0]!.raw.includes('itm_') && !views[0]!.raw.includes(codes[1]!));
    check('no peer data in SSE', !stream.includes(m[1]!.memberId) && !stream.includes('itm_'));
    await app.close(); await db.close();
  }

  console.log('price-change and stock gate, drop-out 3 -> 2');
  {
    const { db, app, http } = await world(3);
    const m = [await join(db, 'u1', 'SOLO'), await join(db, 'u2', 'CANCEL'), await join(db, 'u3', 'SOLO')];
    const pid = m[0]!.poolId;
    await tick(db, gw, at(15));
    bump.set('u1', 700);
    const url = `/members/${m[0]!.memberId}/pay`;
    const first = await http('POST', url, 'u1');
    check('PRICE_CHANGED with old and new', first.status === 409 && first.body.newPaise === first.body.oldPaise + 700, first.body);
    check('retry without the flag still blocked', (await http('POST', url, 'u1')).body.error === 'PRICE_CHANGED');
    const ok = await http('POST', url, 'u1', { acceptPriceChange: true });
    check('accepted price is paid', ok.status === 200 && ok.body.paidPaise === first.body.newPaise, ok.body);
    await http('POST', `/members/${m[1]!.memberId}/pay`, 'u2');
    oos.add('u3');
    const out = await http('POST', `/members/${m[2]!.memberId}/pay`, 'u3');
    check('out of stock -> 409 and cancelled', out.body.error === 'ITEM_OUT_OF_STOCK' && (await state(db, m[2]!.memberId)) === 'CANCELLED', out.body);
    await tick(db, gw, at(18));
    check('2 paid -> UNFILLED', (await poolState(db, pid)) === 'UNFILLED');
    check('paid SOLO -> SOLO_OFFERED, paid CANCEL -> CANCELLED', (await state(db, m[0]!.memberId)) === 'SOLO_OFFERED' && (await state(db, m[1]!.memberId)) === 'CANCELLED');
    check('no pool orders, no pickup codes', (await q(db, 'SELECT * FROM orders')).length === 0 && (await q(db, 'SELECT * FROM members WHERE pickup_code_hash IS NOT NULL')).length === 0);
    check('decline frees the student', (await http('POST', `/members/${m[0]!.memberId}/decline`, 'u1')).status === 200);
    await app.close(); await db.close();
  }

  console.log('unpaid member dropped at pay deadline');
  {
    const { db, app } = await world(4);
    const m = [];
    for (const u of ['u1', 'u2', 'u3', 'u4']) m.push(await join(db, u));
    await tick(db, gw, at(15));
    for (let i = 0; i < 3; i++) await payMember(db, gw, { userId: `u${i + 1}`, memberId: m[i]!.memberId });
    check('still PAYING while one is unpaid', (await poolState(db, m[0]!.poolId)) === 'PAYING');
    check('late payment rejected', (await codeOf(payMember(db, gw, { userId: 'u4', memberId: m[3]!.memberId, now: new Date(at(18)) }))) === 'PAYMENT_WINDOW_CLOSED');
    await tick(db, gw, at(18)); await tick(db, gw, at(18));
    check('LOCKED with 3, unpaid cancelled', (await poolState(db, m[0]!.poolId)) === 'LOCKED' && (await state(db, m[3]!.memberId)) === 'CANCELLED');
    check('exactly 3 orders after repeated ticks', (await q(db, 'SELECT * FROM orders')).length === 3);
    await app.close(); await db.close();
  }

  await real.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
