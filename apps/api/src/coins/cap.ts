/**
 * Shared weekly coin cap (COIN_WEEKLY_CAP_TOTAL = 40, a pilot ASSUMPTION) across pool AND essentials coins.
 * Kept free of ledger imports so coins/ledger.ts (pool grants) and pod/coins.ts can both use it without a cycle.
 * Week = Monday 00:00 IST (repo convention: weekStartIST) up to the next Monday.
 */
import { COIN_WEEKLY_CAP_TOTAL, addMinutesIso, weekStartIST } from '@pocketloop/shared';
import type { Queryable } from '../db/client';
import { simNow } from '../pools/clock';

/** Grant kinds that count toward the cap. DROP and LATE (pool) and pod_purchase (essentials). RELEASED is a refund of spent coins, not earning. */
export const CAP_KINDS = ['DROP', 'LATE', 'pod_purchase'] as const;

export function weekWindowIST(nowIso: string): { start: string; end: string } {
  const start = new Date(`${weekStartIST(nowIso)}T00:00:00+05:30`).toISOString();
  return { start, end: addMinutesIso(start, 7 * 1440) };
}

/**
 * Coins granted to the user in the current IST week across DROP + LATE + pod_purchase, MINUS grants that were later reversed
 * (a grant counts as reversed when `rev:<orderId>` exists: pod grants are `pod:<orderId>`, pool grants map member -> order).
 */
export async function getGrantedCoinsThisWeek(db: Queryable, userId: string, nowIso: string = simNow().toISOString()): Promise<number> {
  const { start, end } = weekWindowIST(nowIso);
  const grants = await db.query<{ ref_key: string; amount: number | string }>(
    `SELECT ref_key, amount FROM coin_entries WHERE user_id = ? AND amount > 0 AND kind IN (${CAP_KINDS.map(() => '?').join(', ')})
     AND created_at >= ? AND created_at < ?`, [userId, ...CAP_KINDS, start, end]);
  if (!grants.length) return 0;
  const reversed = new Set((await db.query<{ ref_key: string }>("SELECT ref_key FROM coin_entries WHERE user_id = ? AND kind = 'REVERSAL'", [userId])).map((r) => r.ref_key));
  const orderOfMember = new Map((await db.query<{ id: string; member_id: string }>('SELECT id, member_id FROM orders WHERE user_id = ? AND member_id IS NOT NULL', [userId])).map((o) => [o.member_id, o.id]));
  let used = 0;
  for (const g of grants) {
    const orderId = g.ref_key.startsWith('pod:') ? g.ref_key.slice(4) : orderOfMember.get(g.ref_key.split(':')[2] ?? '');
    if (orderId && reversed.has(`rev:${orderId}`)) continue;
    used += Number(g.amount);
  }
  return used;
}

export async function remainingWeeklyCap(db: Queryable, userId: string, nowIso: string = simNow().toISOString()): Promise<number> {
  return Math.max(0, COIN_WEEKLY_CAP_TOTAL - (await getGrantedCoinsThisWeek(db, userId, nowIso)));
}
