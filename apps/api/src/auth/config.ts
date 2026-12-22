import { createHash } from 'node:crypto';
import { oauthRedirectUri } from '../config';
import { SwiggyError } from '../mcp/types';

/** Dev-only fallback key, used ONLY when SWIGGY_MODE=mock and no valid TOKEN_ENCRYPTION_KEY is set. */
export const DEV_TOKEN_KEY = createHash('sha256').update('pocketloop-dev-only-token-key').digest('hex');
const DEV_SESSION_SECRET = 'pocketloop-dev-only-session-secret';
export const SESSION_COOKIE = 'pl_session';
export const SESSION_TTL_SEC = 7 * 24 * 3600;

export const swiggyMode = (): 'mock' | 'staging' | 'live' => {
  const m = process.env.SWIGGY_MODE ?? 'mock';
  return m === 'staging' || m === 'live' ? m : 'mock';
};
export const isMock = () => swiggyMode() === 'mock';
export const testHeaderAllowed = () => process.env.NODE_ENV !== 'production' && (process.env.NODE_ENV === 'test' || isMock());

const HEX64 = /^[0-9a-fA-F]{64}$/;

/** Ensures token-store.ts has a usable key. Mock: deterministic dev fallback. staging/live: strict. */
export function ensureEncryptionKey(): void {
  if (HEX64.test(process.env.TOKEN_ENCRYPTION_KEY ?? '')) return;
  if (isMock()) {
    process.env.TOKEN_ENCRYPTION_KEY = DEV_TOKEN_KEY;
    return;
  }
  throw new SwiggyError('TOKEN_ENCRYPTION_KEY must be a real 64-hex-char key in staging/live', { code: 'CONFIG' });
}

export function sessionSecret(): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (isMock()) return DEV_SESSION_SECRET;
  ensureEncryptionKey();
  return createHash('sha256').update(`session:${process.env.TOKEN_ENCRYPTION_KEY}`).digest('hex');
}

export function refSalt(): string {
  return process.env.SWIGGY_REF_SALT ?? sessionSecret();
}

export const redirectUri = () => oauthRedirectUri();
export const webOrigin = () => process.env.WEB_URL ?? new URL(redirectUri()).origin;
