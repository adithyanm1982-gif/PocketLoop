import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Queryable } from '../db/client';
import { SwiggyError, type SwiggyServer } from './types';

/** Hook used by LiveSwiggyGateway to obtain a user's bearer token for one Swiggy server. */
export type TokenProvider = (userId: string, server: SwiggyServer) => Promise<string | null>;

function key(): Buffer {
  const hex = process.env.TOKEN_ENCRYPTION_KEY ?? '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new SwiggyError('TOKEN_ENCRYPTION_KEY must be 64 hex chars (32 bytes)', { code: 'CONFIG' });
  }
  return Buffer.from(hex, 'hex');
}

/** AES-256-GCM. Format: base64(iv).base64(tag).base64(ciphertext) */
export function encryptToken(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}

export function decryptToken(blob: string): string {
  const parts = blob.split('.');
  const [iv, tag, ct] = parts.map((x) => Buffer.from(x, 'base64'));
  // Strict shape: a truncated GCM tag must never be accepted (Node would otherwise allow short tags).
  if (parts.length !== 3 || !iv || !tag || !ct || iv.length !== 12 || tag.length !== 16 || ct.length === 0) {
    throw new SwiggyError('Malformed token ciphertext', { code: 'AUTH_REQUIRED', status: 401 });
  }
  try {
    const d = createDecipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  } catch (e) {
    if (e instanceof SwiggyError) throw e; // e.g. CONFIG (bad key)
    throw new SwiggyError('Stored Swiggy token could not be decrypted; please sign in again', { code: 'AUTH_REQUIRED', status: 401 });
  }
}

/** Reads and decrypts tokens from the `tokens` table (server_scope = 'swiggy' shared, or 'food' | 'dineout'). */
export function createDbTokenProvider(db: Queryable): TokenProvider {
  return async (userId, server) => {
    // Phase 3 stores one shared 'swiggy' token reused by food + dineout; a per-server row wins if present.
    const rows = await db.query<{ ciphertext: string; expires_at: string; server_scope: string }>(
      "SELECT ciphertext, expires_at, server_scope FROM tokens WHERE user_id = ? AND server_scope IN (?, 'swiggy')",
      [userId, server],
    );
    const row = rows.find((r) => r.server_scope === server) ?? rows[0];
    if (!row) return null;
    if (!(new Date(row.expires_at).getTime() > Date.now())) { // also rejects an unparseable expiry
      throw new SwiggyError('Swiggy token expired; please sign in again', { code: 'AUTH_EXPIRED', status: 401 });
    }
    return decryptToken(row.ciphertext);
  };
}
