/** Coin-expiry nudges (Phase 4): in-app notices at 7 and 2 days before a grant expires. Deduplicated by UNIQUE (coin_entry_id, window_days). */
import { randomUUID } from 'node:crypto';
import { EXPIRY_NUDGE_DAYS, formatIST } from '@pocketloop/shared';
import { addDays, replayLedger } from '../coins/ledger';
import type { Queryable } from '../db/client';
import { simNow } from '../pools/clock';

const IST_OFFSET_MS = 330 * 60_000;

/** True on Friday (IST) from 17:00 through 23:59:59 only (Guide S7: "after 5 PM IST Friday"); Saturday/Sunday are intentionally false. Drives the weekend-outing CTA (/crew). */
export function isWeekendOutingTime(nowIso: string = simNow().toISOString()): boolean {
  const d = new Date(Date.parse(nowIso) + IST_OFFSET_MS);
  return d.getUTCDay() === 5 && d.getUTCHours() >= 17;
}

/**
 * Per unexpired positive grant that still has coins left: one notice for the TIGHTEST window it is in
 * (<= 2 days -> window 2, else <= 7 days -> window 7). Re-running (hourly) is a no-op thanks to ON CONFLICT DO NOTHING;
 * a grant moving from the 7-day to the 2-day band gets its second notice. coins_expiring = coins left in that grant (after spending).
 */
export async function runExpiryNudgeJob(db: Queryable, nowIso: string = simNow().toISOString()): Promise<{ created: number; considered: number }> {
  const [wide, tight] = [Math.max(...EXPIRY_NUDGE_DAYS), Math.min(...EXPIRY_NUDGE_DAYS)];
  const rows = await db.query<{ id: string; user_id: string; ref_key: string; expires_at: string }>(
    'SELECT id, user_id, ref_key, expires_at FROM coin_entries WHERE amount > 0 AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ? ORDER BY expires_at',
    [nowIso, addDays(nowIso, wide)]);
  const leftByUser = new Map<string, Map<string, number>>();
  let created = 0;
  for (const r of rows) {
    if (!leftByUser.has(r.user_id)) leftByUser.set(r.user_id, new Map((await replayLedger(db, r.user_id)).lots.map((l) => [l.refKey, l.left])));
    const left = leftByUser.get(r.user_id)!.get(r.ref_key) ?? 0;
    if (left <= 0) continue;
    const windowDays = r.expires_at <= addDays(nowIso, tight) ? tight : wide;
    const text = `${left} ${left === 1 ? 'coin expires' : 'coins expire'} within ${windowDays} days - use ${left === 1 ? 'it' : 'them'} before ${formatIST(r.expires_at)}`;
    const ins = await db.run(
      `INSERT INTO coin_expiry_notices (id, user_id, coin_entry_id, window_days, coins_expiring, expires_at, notice_text, dismissed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT (coin_entry_id, window_days) DO NOTHING`,
      [randomUUID(), r.user_id, r.id, windowDays, left, r.expires_at, text, nowIso]);
    created += ins.changes;
  }
  return { created, considered: rows.length };
}
