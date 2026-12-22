import { z } from 'zod';
import { nowIso } from '@pocketloop/shared';
import type { Queryable } from '../db/client';
import type { UserRow } from './middleware';

export const UpdateMeSchema = z.object({
  studentEmailOrRoll: z.string().trim().min(1).max(120).optional(),
  verifyStudent: z.boolean().optional(),
  hostelBlock: z.string().trim().min(1).max(40),
  gate: z.string().trim().min(1).max(40),
  poolConsent: z.boolean(),
  crewConsent: z.boolean(),
});
export type UpdateMe = z.infer<typeof UpdateMeSchema>;

const EDU = /^[^\s@]+@[^\s@]+\.(edu|ac\.in)$/i;
const ROLL = /^[A-Z]{2,4}\d{2}[A-Z]?\d{2,5}$/i; // e.g. CS21B045, ME20B101

/** Mock Student Rewards verification. */
export function isStudentVerified(input: { verifyStudent?: boolean; studentEmailOrRoll?: string }): boolean {
  if (input.verifyStudent === true) return true;
  const v = input.studentEmailOrRoll?.trim();
  return !!v && (EDU.test(v) || ROLL.test(v));
}

export function toMeDto(u: UserRow) {
  return {
    id: u.id,
    verified: !!u.verified_at,
    verifiedAt: u.verified_at ?? null,
    hostelBlock: u.hostel_block ?? null,
    gate: u.gate ?? null,
    poolConsent: Number(u.pool_consent) === 1,
    crewConsent: Number(u.crew_consent) === 1,
  };
}

export async function updateProfile(db: Queryable, userId: string, body: UpdateMe): Promise<void> {
  const verifiedNow = isStudentVerified(body);
  // Never un-verify; keep the original verified_at once set.
  await db.run(
    `UPDATE users SET hostel_block = ?, gate = ?, pool_consent = ?, crew_consent = ?,
       verified_at = COALESCE(verified_at, ?) WHERE id = ?`,
    [body.hostelBlock, body.gate, body.poolConsent ? 1 : 0, body.crewConsent ? 1 : 0, verifiedNow ? nowIso() : null, userId],
  );
}
