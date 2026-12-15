import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import type { Db } from '../db/client';
import { SwiggyError } from '../mcp/types';
import { SESSION_COOKIE, testHeaderAllowed } from './config';
import { parseCookies, verifySession } from './session';

declare module 'fastify' {
  interface FastifyInstance { db: Db }
  interface FastifyRequest { userId: string | null }
}

export interface UserRow {
  id: string;
  verified_at: string | null;
  hostel_block: string | null;
  gate: string | null;
  pool_consent: number;
  crew_consent: number;
  [k: string]: unknown;
}

export async function loadUser(db: Db, id: string): Promise<UserRow | null> {
  const rows = await db.query<UserRow>('SELECT id, verified_at, hostel_block, gate, pool_consent, crew_consent FROM users WHERE id = ?', [id]);
  return rows[0] ?? null;
}

/** Resolves userId: x-test-user-id (test/mock only) > Bearer > pl_session cookie. Null if none valid or user is gone. */
export async function authenticate(req: FastifyRequest): Promise<string | null> {
  let id: string | null = null;
  const test = req.headers['x-test-user-id'];
  if (testHeaderAllowed() && typeof test === 'string' && test) id = test;
  if (!id) {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && /^Bearer /i.test(auth)) id = verifySession(auth.slice(7).trim());
  }
  if (!id) id = verifySession(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  if (!id) return null;
  return (await loadUser(req.server.db, id)) ? id : null;
}

const unauth = (reply: FastifyReply) => reply.code(401).send({ error: 'AUTH_REQUIRED', redirectTo: '/auth/start' });

export async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  req.userId = await authenticate(req);
  if (!req.userId) return unauth(reply);
}

async function consentGuard(req: FastifyRequest, reply: FastifyReply, col: 'pool_consent' | 'crew_consent') {
  await requireAuth(req, reply);
  if (reply.sent) return;
  const u = await loadUser(req.server.db, req.userId!);
  if (!u) return unauth(reply);
  if (!u.verified_at || Number(u[col]) !== 1) {
    return reply.code(403).send({ error: 'CONSENT_OR_VERIFICATION_REQUIRED' });
  }
}
export const requireVerifiedPoolUser = (req: FastifyRequest, reply: FastifyReply) => consentGuard(req, reply, 'pool_consent');
export const requireVerifiedCrewUser = (req: FastifyRequest, reply: FastifyReply) => consentGuard(req, reply, 'crew_consent');

/* ---------- sliding-window rate limiter ---------- */
const hits = new Map<string, number[]>();

/** Returns retry-after seconds if limited, else 0 (and records the hit). */
export function checkRate(key: string, maxPerMin: number, nowMs = Date.now()): number {
  if (hits.size > 5000) for (const [k, v] of hits) if (nowMs - (v[v.length - 1] ?? 0) >= 60_000) hits.delete(k); // bound memory
  const recent = (hits.get(key) ?? []).filter((t) => nowMs - t < 60_000);
  if (recent.length >= maxPerMin) {
    hits.set(key, recent);
    return Math.max(1, Math.ceil((60_000 - (nowMs - recent[0]!)) / 1000));
  }
  recent.push(nowMs);
  hits.set(key, recent);
  return 0;
}
export const resetRateLimits = () => hits.clear();

/** preHandler factory; key = bucket + userId (or IP when unauthenticated). */
export function rateLimit(bucket: string, maxPerMin: number) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const who = req.userId ?? (await authenticate(req)) ?? req.ip;
    const retry = checkRate(`${bucket}:${who}`, maxPerMin);
    if (retry) return reply.header('retry-after', String(retry)).code(429).send({ error: 'RATE_LIMITED', retryAfterSec: retry });
  };
}

/* ---------- idempotency ---------- */
const IDEM_TTL_MS = 24 * 3600_000;
const idem = new Map<string, { at: number; result: Promise<unknown> }>();

/** Same key => handler runs once; concurrent/later callers get the same result. Failures are not cached. */
export function withIdempotency<T>(key: string, handler: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [k, v] of idem) if (now - v.at > IDEM_TTL_MS) idem.delete(k);
  const hit = idem.get(key);
  if (hit) return hit.result as Promise<T>;
  const result = handler();
  idem.set(key, { at: now, result });
  result.catch(() => idem.delete(key));
  return result;
}
export const resetIdempotency = () => idem.clear();

/* ---------- global error handler ---------- */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', issues: err.issues });
    }
    if (err instanceof SwiggyError) {
      if (err.code === 'AUTH_REQUIRED' || err.code === 'AUTH_EXPIRED') {
        return reply.code(401).send({ error: 'REAUTH_REQUIRED', redirectTo: '/auth/start' });
      }
      return reply.code(err.status ?? 502).send({ error: err.code, message: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'INTERNAL_ERROR' : (err as Error).message });
  });
}
