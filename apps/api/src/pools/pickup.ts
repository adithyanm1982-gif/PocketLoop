/**
 * Pickup codes are derived from HMAC(server secret, memberId, attempt), so only the SHA-256 hash is stored,
 * no plaintext is kept at rest, and the owner can still see the code after a restart.
 */
import { createHash, createHmac } from 'node:crypto';
import { sessionSecret } from '../auth/config';
import type { Queryable } from '../db/client';

const MAX_ATTEMPTS = 20;
/** Also used by pod orders (pod/service.ts): the first argument is any UUID id, here a pod order id. */
export const derivePickupCode = (memberId: string, n: number) =>
  String(createHmac('sha256', sessionSecret()).update(`pickup:${memberId}:${n}`).digest().readUInt32BE(0) % 1_000_000).padStart(6, '0');
export const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

/** Stores a code hash that no other uncollected member currently holds. */
export async function assignPickupCode(tx: Queryable, memberId: string): Promise<void> {
  for (let n = 0; n < MAX_ATTEMPTS; n++) {
    const hash = hashCode(derivePickupCode(memberId, n));
    const clash = await tx.query("SELECT id FROM members WHERE pickup_code_hash = ? AND state = 'PAID'", [hash]);
    if (clash.length) continue;
    await tx.run('UPDATE members SET pickup_code_hash = ? WHERE id = ?', [hash, memberId]);
    return;
  }
  throw new Error('could not allocate a unique pickup code');
}

/** Call only for the member's owner. */
export function revealPickupCode(memberId: string, hash: string | null): string | null {
  for (let n = 0; hash && n < MAX_ATTEMPTS; n++) {
    const code = derivePickupCode(memberId, n);
    if (hashCode(code) === hash) return code;
  }
  return null;
}
