import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mcpFoodUrl } from '../config';
import type { Queryable } from '../db/client';
import { encryptToken } from '../mcp/token-store';
import { SwiggyError } from '../mcp/types';
import { ensureEncryptionKey, isMock, redirectUri, refSalt, swiggyMode } from './config';

const STATE_TTL_MS = 10 * 60_000;
interface PendingAuth { verifier: string; expiresAt: number; mockAs?: string }
const pending = new Map<string, PendingAuth>();

/** fetch with a hard timeout; network failures become a 502 SwiggyError instead of an unhandled 500. */
async function oauthFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new SwiggyError('OAuth server unreachable', { code: 'OAUTH_NETWORK', status: 502, cause: e });
  }
}

const rand = (n = 32) => randomBytes(n).toString('base64url');
export const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

function sweep(now = Date.now()) {
  for (const [k, v] of pending) if (v.expiresAt <= now) pending.delete(k);
}
/** Test helper: inspect (without consuming) a pending state. */
export const peekPending = (state: string) => pending.get(state);
export const expirePending = (state: string) => { const p = pending.get(state); if (p) p.expiresAt = 0; };

/** Single-use: returns the pending entry and removes it, or null if unknown/expired. */
export function consumeState(state: string | undefined, now = Date.now()): PendingAuth | null {
  if (!state) return null;
  const p = pending.get(state);
  pending.delete(state);
  return p && p.expiresAt > now ? p : null;
}

/* ---------- Authorization-server metadata + RFC 7591 DCR (staging/live) ---------- */
interface AsMeta { authorization_endpoint: string; token_endpoint: string; registration_endpoint?: string; userinfo_endpoint?: string }
let metaCache: AsMeta | undefined;
let clientIdCache: string | undefined;
export const resetOAuthCaches = () => { metaCache = undefined; clientIdCache = undefined; pending.clear(); };

async function metadata(): Promise<AsMeta> {
  if (metaCache) return metaCache;
  const base = new URL(mcpFoodUrl()).origin;
  const url = process.env.SWIGGY_OAUTH_METADATA_URL ?? `${base}/.well-known/oauth-authorization-server`;
  const res = await oauthFetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new SwiggyError(`OAuth metadata fetch failed (${res.status})`, { code: 'OAUTH_METADATA', status: 502 });
  const m = (await res.json()) as Partial<AsMeta>;
  if (!m.authorization_endpoint || !m.token_endpoint) {
    throw new SwiggyError('OAuth metadata missing endpoints', { code: 'OAUTH_METADATA', status: 502 });
  }
  return (metaCache = m as AsMeta);
}

async function clientId(m: AsMeta): Promise<string> {
  if (process.env.SWIGGY_CLIENT_ID) return process.env.SWIGGY_CLIENT_ID;
  if (clientIdCache) return clientIdCache;
  if (!m.registration_endpoint) throw new SwiggyError('No registration_endpoint; set SWIGGY_CLIENT_ID', { code: 'OAUTH_DCR', status: 502 });
  const res = await oauthFetch(m.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Swiggy PocketLoop',
      redirect_uris: [redirectUri()],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  if (!res.ok) throw new SwiggyError(`Dynamic client registration failed (${res.status})`, { code: 'OAUTH_DCR', status: 502 });
  const body = (await res.json()) as { client_id?: string };
  if (!body.client_id) throw new SwiggyError('DCR response missing client_id', { code: 'OAUTH_DCR', status: 502 });
  return (clientIdCache = body.client_id);
}

/** Builds the authorization redirect and records state + verifier. */
export async function startAuth(opts: { mockAs?: string } = {}): Promise<{ authUrl: string; state: string; mock: boolean }> {
  sweep();
  const state = rand(24);
  const verifier = rand(48);
  pending.set(state, { verifier, expiresAt: Date.now() + STATE_TTL_MS, mockAs: opts.mockAs });

  if (isMock()) {
    const u = new URL(redirectUri());
    u.searchParams.set('code', `mock_code_${rand(12)}`);
    u.searchParams.set('state', state);
    return { authUrl: u.toString(), state, mock: true };
  }
  ensureEncryptionKey(); // fail fast in staging/live
  const m = await metadata();
  const u = new URL(m.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', await clientId(m));
  u.searchParams.set('redirect_uri', redirectUri());
  u.searchParams.set('code_challenge', s256(verifier));
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', state);
  return { authUrl: u.toString(), state, mock: false };
}

/* ---------- user + token persistence ---------- */
export const hashSwiggyRef = (ref: string) => createHash('sha256').update(`${refSalt()}:${ref}`).digest('hex');

export async function upsertUserByRef(db: Queryable, ref: string): Promise<string> {
  const h = hashSwiggyRef(ref); // raw Swiggy identifier is never stored
  const found = await db.query<{ id: string }>('SELECT id FROM users WHERE swiggy_ref_hash = ?', [h]);
  if (found[0]) return found[0].id;
  const id = `usr_${randomUUID()}`;
  await db.run('INSERT INTO users (id, swiggy_ref_hash, pool_consent, crew_consent) VALUES (?, ?, 0, 0)', [id, h]);
  return id;
}

export async function saveSwiggyToken(db: Queryable, userId: string, accessToken: string, expiresAtIso: string): Promise<void> {
  await db.run(
    `INSERT INTO tokens (user_id, server_scope, ciphertext, expires_at) VALUES (?, 'swiggy', ?, ?)
     ON CONFLICT (user_id, server_scope) DO UPDATE SET ciphertext = excluded.ciphertext, expires_at = excluded.expires_at`,
    [userId, encryptToken(accessToken), expiresAtIso],
  );
}

/** Completes the flow. Returns the userId. Caller has already consumed + validated `state`. */
export async function completeAuth(db: Queryable, code: string, pend: PendingAuth): Promise<string> {
  ensureEncryptionKey();
  if (swiggyMode() === 'mock') {
    if (!code.startsWith('mock_code_')) throw new SwiggyError('Invalid mock code', { code: 'OAUTH_CODE', status: 400 });
    const userId = await upsertUserByRef(db, `mock:${pend.mockAs ?? 'demo-student'}`);
    await saveSwiggyToken(db, userId, `mock_access_${rand(16)}`, new Date(Date.now() + 3600_000).toISOString());
    return userId;
  }
  const m = await metadata();
  const res = await oauthFetch(m.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: pend.verifier,
      redirect_uri: redirectUri(),
      client_id: await clientId(m),
    }),
  });
  if (!res.ok) throw new SwiggyError(`Token exchange failed (${res.status})`, { code: 'OAUTH_TOKEN', status: 502 });
  const t = (await res.json()) as { access_token?: string; expires_in?: number; sub?: string; user_id?: string };
  if (!t.access_token) throw new SwiggyError('Token response missing access_token', { code: 'OAUTH_TOKEN', status: 502 });

  let ref = t.sub ?? t.user_id;
  if (!ref && m.userinfo_endpoint) {
    const ui = await oauthFetch(m.userinfo_endpoint, { headers: { authorization: `Bearer ${t.access_token}` } });
    if (ui.ok) { const j = (await ui.json()) as { sub?: string; id?: string }; ref = j.sub ?? j.id; }
  }
  if (!ref) throw new SwiggyError('Could not derive a stable Swiggy identity', { code: 'OAUTH_IDENTITY', status: 502 });

  const userId = await upsertUserByRef(db, ref);
  await saveSwiggyToken(db, userId, t.access_token, new Date(Date.now() + (Number.isFinite(Number(t.expires_in)) && Number(t.expires_in) > 0 ? Number(t.expires_in) : 3600) * 1000).toISOString());
  return userId;
}
