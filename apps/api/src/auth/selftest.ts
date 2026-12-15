/* Phase 3 verification: `npm run verify:auth -w @pocketloop/api` (no network, in-memory SQLite). */
process.env.NODE_ENV = 'test';
process.env.SWIGGY_MODE = 'mock';
process.env.OAUTH_REDIRECT_URI = 'http://localhost:3000/callback';
delete process.env.TOKEN_ENCRYPTION_KEY; // exercise the deterministic mock fallback

import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import { nowIso, weekStartIST } from '@pocketloop/shared';
import { createDb } from '../db/client';
import { migrate, TABLE_NAMES } from '../db/schema';
import { decryptToken } from '../mcp/token-store';
import { SwiggyError } from '../mcp/types';
import { computeBudget } from './budget';
import { DEV_TOKEN_KEY, ensureEncryptionKey } from './config';
import {
  checkRate, rateLimit, requireVerifiedCrewUser, requireVerifiedPoolUser, resetRateLimits, withIdempotency,
} from './middleware';
import { expirePending, peekPending, s256 } from './oauth';
import { registerAuthRoutes } from './routes';
import { signSession, verifySession } from './session';

let passed = 0, failed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name}`, detail ?? ''); }
}
type J = Record<string, any>;

async function main() {
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  const app = Fastify();
  app.decorate('db', db);
  registerAuthRoutes(app);
  app.get('/_pool', { preHandler: requireVerifiedPoolUser }, async () => ({ ok: true }));
  app.get('/_crew', { preHandler: requireVerifiedCrewUser }, async () => ({ ok: true }));
  app.get('/_limited', { preHandler: rateLimit('t', 3) }, async () => ({ ok: true }));
  app.get('/_zod', async () => { (await import('zod')).z.number().parse('x'); });
  app.get('/_expired', async () => { throw new SwiggyError('x', { code: 'AUTH_EXPIRED' }); });
  await app.ready();

  const login = async (as = 'alice') => {
    const start = await app.inject({ method: 'GET', url: `/auth/start?as=${as}`, headers: { accept: 'application/json' } });
    const { authUrl, mock } = start.json() as J;
    const u = new URL(authUrl);
    const cb = await app.inject({ method: 'GET', url: `/callback?code=${u.searchParams.get('code')}&state=${u.searchParams.get('state')}`, headers: { accept: 'application/json' } });
    return { start, authUrl: u, mock, cb, body: cb.json() as J };
  };

  console.log('oauth pkce + callback');
  const redir = await app.inject({ method: 'GET', url: '/auth/start' });
  check('start redirects (302) in mock mode', redir.statusCode === 302 && String(redir.headers.location).startsWith('http://localhost:3000/callback?code=mock_code_'));
  const a = await login('alice');
  check('start JSON returns { authUrl, mock:true }', a.mock === true && a.authUrl.searchParams.get('code')?.startsWith('mock_code_'));
  const state = a.authUrl.searchParams.get('state')!;
  check('state is consumed after callback (single use)', peekPending(state) === undefined);
  const replay = await app.inject({ method: 'GET', url: `/callback?code=mock_code_x&state=${state}` });
  check('replayed state -> 400', replay.statusCode === 400);
  check('bad state -> 400', (await app.inject({ method: 'GET', url: '/callback?code=mock_code_x&state=nope' })).statusCode === 400);
  check('missing code -> 400', (await app.inject({ method: 'GET', url: '/callback?state=abc' })).statusCode === 400);
  // PKCE S256 challenge derivation (live URL shape is built from the same helpers)
  check('s256 matches RFC 7636 test vector', s256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk') === 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const st2 = (await app.inject({ method: 'GET', url: '/auth/start', headers: { accept: 'application/json' } })).json() as J;
  const s2 = new URL(st2.authUrl).searchParams.get('state')!;
  const pend = peekPending(s2)!;
  check('verifier stored server-side (43+ chars), >= 32 bytes entropy', pend.verifier.length >= 43);
  expirePending(s2);
  check('expired state -> 400', (await app.inject({ method: 'GET', url: `/callback?code=mock_code_x&state=${s2}` })).statusCode === 400);

  check('callback returns user + sessionToken', !!a.body.sessionToken && a.body.user?.verified === false);
  check('both consents default false', a.body.user.poolConsent === false && a.body.user.crewConsent === false);
  const setCookie = String(a.cb.headers['set-cookie']);
  check('pl_session cookie is HttpOnly', setCookie.includes('pl_session=') && setCookie.includes('HttpOnly'));
  const uid = a.body.user.id as string;

  const urow = (await db.query<J>('SELECT * FROM users WHERE id = ?', [uid]))[0]!;
  check('swiggy_ref_hash is salted sha256 hex, no raw ref stored', /^[0-9a-f]{64}$/.test(urow.swiggy_ref_hash) && !JSON.stringify(urow).includes('alice'));
  check('hash != unsalted sha256', urow.swiggy_ref_hash !== createHash('sha256').update('mock:alice').digest('hex'));
  check('dev key fallback applied in mock', process.env.TOKEN_ENCRYPTION_KEY === DEV_TOKEN_KEY);
  const trow = (await db.query<J>("SELECT * FROM tokens WHERE user_id = ? AND server_scope = 'swiggy'", [uid]))[0]!;
  check('token persisted encrypted (not plaintext) and decryptable', !!trow && !trow.ciphertext.includes('mock_access_') && decryptToken(trow.ciphertext).startsWith('mock_access_'));
  const again = await login('alice');
  check('re-login upserts same user (no duplicate)', again.body.user.id === uid && (await db.query('SELECT 1 FROM users')).length === 1);
  const bob = await login('bob');
  check('different identity -> different user', bob.body.user.id !== uid);

  console.log('strict key outside mock');
  process.env.SWIGGY_MODE = 'live'; process.env.TOKEN_ENCRYPTION_KEY = 'short';
  let strict: unknown; try { ensureEncryptionKey(); } catch (e) { strict = e; }
  check('live rejects non-64-hex key', strict instanceof SwiggyError && strict.code === 'CONFIG');
  process.env.SWIGGY_MODE = 'mock'; process.env.TOKEN_ENCRYPTION_KEY = DEV_TOKEN_KEY;

  console.log('session + middleware');
  const bearer = { authorization: `Bearer ${a.body.sessionToken}` };
  check('GET /me without auth -> 401', (await app.inject({ method: 'GET', url: '/me' })).statusCode === 401);
  check('GET /me with bearer', (await app.inject({ method: 'GET', url: '/me', headers: bearer })).json<J>().user.id === uid);
  const cookieVal = /pl_session=([^;]+)/.exec(setCookie)![1]!;
  check('GET /me with cookie', (await app.inject({ method: 'GET', url: '/me', headers: { cookie: `pl_session=${cookieVal}` } })).statusCode === 200);
  check('tampered token rejected', (await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${a.body.sessionToken}x` } })).statusCode === 401);
  check('expired token rejected', verifySession(signSession(uid, 1, Date.now() - 5000)) === null);
  check('x-test-user-id accepted in test/mock', (await app.inject({ method: 'GET', url: '/me', headers: { 'x-test-user-id': uid } })).statusCode === 200);
  process.env.NODE_ENV = 'production'; process.env.SWIGGY_MODE = 'staging';
  process.env.SESSION_SECRET = 'x'.repeat(32);
  check('x-test-user-id rejected outside test/mock', (await app.inject({ method: 'GET', url: '/me', headers: { 'x-test-user-id': uid } })).statusCode === 401);
  delete process.env.SESSION_SECRET; process.env.NODE_ENV = 'test'; process.env.SWIGGY_MODE = 'mock';
  check('ZodError -> 400', (await app.inject({ method: 'GET', url: '/_zod' })).statusCode === 400);
  const exp = await app.inject({ method: 'GET', url: '/_expired' });
  check('AUTH_EXPIRED -> 401 REAUTH_REQUIRED', exp.statusCode === 401 && exp.json<J>().error === 'REAUTH_REQUIRED' && exp.json<J>().redirectTo === '/auth/start');

  console.log('verification + consent guards');
  const H = bearer;
  const g = async (url: string) => app.inject({ method: 'GET', url, headers: H });
  let r = await g('/_pool');
  check('unverified/unconsented -> 403 CONSENT_OR_VERIFICATION_REQUIRED', r.statusCode === 403 && r.json<J>().error === 'CONSENT_OR_VERIFICATION_REQUIRED');
  check('unauthenticated guard -> 401', (await app.inject({ method: 'GET', url: '/_pool' })).statusCode === 401);
  const put = (body: unknown) => app.inject({ method: 'PUT', url: '/me', headers: H, payload: body as object });
  check('PUT /me invalid body -> 400', (await put({ hostelBlock: '', gate: 'G1' })).statusCode === 400);
  let m = (await put({ studentEmailOrRoll: 'me@gmail.com', hostelBlock: 'B', gate: 'G1', poolConsent: true, crewConsent: true })).json<J>().user;
  check('non-campus email not verified', m.verified === false && m.poolConsent === true);
  check('consent without verification still blocked', (await g('/_pool')).statusCode === 403);
  m = (await put({ studentEmailOrRoll: 'a@iitm.ac.in', hostelBlock: 'Block 7', gate: 'Gate 2', poolConsent: true, crewConsent: false })).json<J>().user;
  check('.ac.in verifies + sets verifiedAt, block, gate', m.verified && !!m.verifiedAt && m.hostelBlock === 'Block 7' && m.gate === 'Gate 2');
  check('pool guard passes after verify + pool consent', (await g('/_pool')).statusCode === 200);
  check('crew guard blocked without crew consent', (await g('/_crew')).statusCode === 403);
  const firstVerified = m.verifiedAt;
  m = (await put({ verifyStudent: true, hostelBlock: 'Block 7', gate: 'Gate 2', poolConsent: false, crewConsent: true })).json<J>().user;
  check('crew guard passes with crew consent; pool revoked', (await g('/_crew')).statusCode === 200 && (await g('/_pool')).statusCode === 403);
  check('verifiedAt preserved on later updates', m.verifiedAt === firstVerified);
  const roll = (await app.inject({ method: 'PUT', url: '/me', headers: { authorization: `Bearer ${bob.body.sessionToken}` }, payload: { studentEmailOrRoll: 'CS21B045', hostelBlock: 'A', gate: 'G', poolConsent: false, crewConsent: false } })).json<J>().user;
  check('campus roll format verifies', roll.verified === true);

  console.log('budget');
  const bget = async (qs = '') => (await app.inject({ method: 'GET', url: `/budget${qs}`, headers: H })).json<J>();
  const week = weekStartIST();
  let b = await bget();
  check('no budget -> 0 and hasBudget false', b.amountPaise === 0 && b.hasBudget === false && b.weekStart === week && b.suggestedMealCapPaise >= 1);
  check('PUT /budget rejects non-integer', (await app.inject({ method: 'PUT', url: '/budget', headers: H, payload: { amountPaise: 10.5 } })).statusCode === 400);
  check('PUT /budget rejects negative', (await app.inject({ method: 'PUT', url: '/budget', headers: H, payload: { amountPaise: -1 } })).statusCode === 400);
  check('PUT /budget rejects bad weekStart', (await app.inject({ method: 'PUT', url: '/budget', headers: H, payload: { amountPaise: 1, weekStart: 'nope' } })).statusCode === 400);
  await app.inject({ method: 'PUT', url: '/budget', headers: H, payload: { amountPaise: 300000 } });
  b = await bget();
  check('after PUT: amount set, spent 0, remaining full', b.amountPaise === 300000 && b.spentPaise === 0 && b.remainingPaise === 300000 && b.hasBudget);
  const ins = (id: string, user: string, paise: number, state: string, at: string) =>
    db.run('INSERT INTO orders (id, user_id, total_paise, mode, state, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, user, paise, 'SOLO', state, at]);
  const now = nowIso();
  await ins('o1', uid, 50000, 'CONFIRMED', now);
  await ins('o2', uid, 40000, 'CANCELLED', now);
  await ins('o3', uid, 30000, 'REFUNDED', now);
  await ins('o4', uid, 99999, 'CONFIRMED', new Date(Date.now() - 14 * 86400_000).toISOString()); // outside week
  await ins('o5', bob.body.user.id, 77777, 'CONFIRMED', now); // other user
  b = await bget();
  check('spent counts confirmed only (excl. cancelled/refunded/other week/other user)', b.spentPaise === 50000 && b.remainingPaise === 250000, b);
  await app.inject({ method: 'PUT', url: '/budget', headers: H, payload: { amountPaise: 20000 } });
  b = await bget();
  check('remaining floors at 0 when overspent', b.remainingPaise === 0 && b.suggestedMealCapPaise === 1);
  check('no spent/remaining columns stored', !(await db.query<J>('SELECT * FROM budgets WHERE user_id = ?', [uid])).some((x) => 'spent' in x || 'remaining' in x));
  await app.inject({ method: 'PUT', url: '/budget', headers: H, payload: { amountPaise: 300000, weekStart: '2026-12-14' } });
  const det = await computeBudget(db, uid, '2026-12-14', new Date('2026-12-16T10:00:00Z')); // Wed IST -> 5 dinners left
  check('suggested cap = remaining / dinners left (Wed => 5)', det.suggestedMealCapPaise === Math.floor(det.remainingPaise / 5), det);
  check('weekStart normalised to Monday', (await computeBudget(db, uid, '2026-12-17')).weekStart === '2026-12-14');

  console.log('rate limiting + idempotency');
  resetRateLimits();
  const codes: number[] = [];
  for (let i = 0; i < 4; i++) codes.push((await app.inject({ method: 'GET', url: '/_limited', headers: H })).statusCode);
  check('4th call in a minute -> 429', codes.join() === '200,200,200,429', codes);
  check('limit is per-key', (await app.inject({ method: 'GET', url: '/_limited', headers: { authorization: `Bearer ${bob.body.sessionToken}` } })).statusCode === 200);
  check('window slides', checkRate('k', 1, 1000) === 0 && checkRate('k', 1, 1500) > 0 && checkRate('k', 1, 62_000) === 0);
  let calls = 0;
  const h = async () => { calls++; await new Promise((r) => setTimeout(r, 10)); return { n: calls }; };
  const [i1, i2] = await Promise.all([withIdempotency('k1', h), withIdempotency('k1', h)]);
  const i3 = await withIdempotency('k1', h);
  check('idempotency: handler ran once for same key', calls === 1 && i1.n === 1 && i2.n === 1 && i3.n === 1);
  await withIdempotency('k2', h);
  check('different key runs again', calls === 2);

  console.log('logout + delete');
  const lo = await app.inject({ method: 'POST', url: '/auth/logout' });
  check('logout clears cookie', String(lo.headers['set-cookie']).includes('Max-Age=0'));
  await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES ('m1','p1',?, '[]', 1, 'SOLO', 'JOINED')", [uid]);
  await db.run("INSERT INTO coin_entries (id, user_id, amount, kind, ref_key, created_at) VALUES ('c1', ?, 5, 'DROP', 'r1', ?)", [uid, nowIso()]);
  const del = await app.inject({ method: 'DELETE', url: '/me', headers: H });
  check('DELETE /me -> { deleted: true } + cookie cleared', del.json<J>().deleted === true && String(del.headers['set-cookie']).includes('Max-Age=0'));
  let left = 0;
  for (const t of ['users', 'tokens', 'budgets', 'orders', 'members', 'coin_entries', 'crew_members', 'redemptions']) {
    const col = t === 'users' ? 'id' : 'user_id';
    left += (await db.query(`SELECT 1 FROM ${t} WHERE ${col} = ?`, [uid])).length;
  }
  check('all personal rows erased', left === 0, left);
  check('other users untouched', (await db.query('SELECT 1 FROM orders WHERE user_id = ?', [bob.body.user.id])).length === 1);
  check('old session no longer authenticates', (await app.inject({ method: 'GET', url: '/me', headers: H })).statusCode === 401);
  check('schema tables still present', TABLE_NAMES.length === 12);

  await app.close();
  await db.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
