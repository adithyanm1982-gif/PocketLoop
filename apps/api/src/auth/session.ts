import { createHmac, timingSafeEqual } from 'node:crypto';
import { SESSION_COOKIE, SESSION_TTL_SEC, isMock, sessionSecret } from './config';

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const mac = (body: string) => createHmac('sha256', sessionSecret()).update(body).digest('base64url');

/** Token = base64url(JSON{uid,exp}).hmac */
export function signSession(userId: string, ttlSec = SESSION_TTL_SEC, nowMs = Date.now()): string {
  const body = b64u(JSON.stringify({ uid: userId, exp: Math.floor(nowMs / 1000) + ttlSec }));
  return `${body}.${mac(body)}`;
}

export function verifySession(token: string | undefined | null, nowMs = Date.now()): string | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = Buffer.from(mac(body));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { uid?: unknown; exp?: unknown };
    if (typeof p.uid !== 'string' || typeof p.exp !== 'number' || p.exp * 1000 <= nowMs) return null;
    return p.uid;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); } catch { out[part.slice(0, i).trim()] = raw; } // malformed %-escape: keep raw (will fail HMAC)
  }
  return out;
}

/** Separate web/API deployments need SameSite=None; production cookies are always Secure. */
const sameSite = (): 'Lax' | 'None' => {
  const configured = (process.env.COOKIE_SAMESITE ?? '').trim().toLowerCase();
  if (configured === 'none') return 'None';
  if (configured === 'lax') return 'Lax';
  return process.env.NODE_ENV === 'production' ? 'None' : 'Lax';
};
const attrs = () => {
  const site = sameSite();
  const secure = process.env.NODE_ENV === 'production' || !isMock() || site === 'None';
  return `Path=/; HttpOnly; SameSite=${site}${secure ? '; Secure' : ''}`;
};
export const sessionCookie = (token: string) => `${SESSION_COOKIE}=${token}; ${attrs()}; Max-Age=${SESSION_TTL_SEC}`;
export const clearSessionCookie = () => `${SESSION_COOKIE}=; ${attrs()}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
