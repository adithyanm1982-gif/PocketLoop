/** Essentials Pod coin grant / reversal (Phase 4). SIMULATED pilot economics. Reusable by the Phase 9 admin delivery route. */
import { COIN_EXPIRY_DAYS, POD_COIN_MAX_PER_ORDER, POD_COIN_RATE_PAISE, COIN_WEEKLY_CAP_TOTAL } from '@pocketloop/shared';
import { getGrantedCoinsThisWeek } from '../coins/cap';
import { addDays, grantCoins } from '../coins/ledger';
import type { Queryable } from '../db/client';
import { simNow } from '../pools/clock';
import { PoolError } from '../pools/errors';

export { getGrantedCoinsThisWeek };

export const podGrantRef = (orderId: string) => `pod:${orderId}`;
export const podReversalRef = (orderId: string) => `rev:${orderId}`;

/**
 * DELIVERED orders only. eligible = SUM(price_paise*qty) of earn_coins=1 lines;
 * rawCoins = min(floor(eligible / 4000), 10); coins = min(rawCoins, max(0, 40 - grantedThisWeek)).
 * Idempotent on ref_key `pod:<orderId>`; a replay returns granted 0 and replayed true. Call inside the delivery transaction.
 */
export async function grantPodOrderCoins(db: Queryable, orderId: string, nowIso: string = simNow().toISOString()) {
  const refKey = podGrantRef(orderId);
  const order = (await db.query<{ id: string; user_id: string; state: string }>('SELECT id, user_id, state FROM pod_orders WHERE id = ?', [orderId]))[0];
  if (!order) throw new PoolError('POD_ORDER_NOT_FOUND', 404);
  if (order.state !== 'DELIVERED') throw new PoolError('NOT_DELIVERED', 409, { state: order.state });
  const eligible = Number((await db.query<{ n: number | string | null }>(
    `SELECT COALESCE(SUM(i.price_paise * i.qty), 0) AS n FROM pod_order_items i JOIN pod_skus s ON s.id = i.sku_id
     WHERE i.order_id = ? AND s.earn_coins = 1`, [orderId]))[0]?.n ?? 0);
  const rawCoins = Math.min(Math.floor(eligible / POD_COIN_RATE_PAISE), POD_COIN_MAX_PER_ORDER);
  const existing = await db.query('SELECT 1 FROM coin_entries WHERE ref_key = ?', [refKey]);
  const remainingCapBefore = Math.max(0, COIN_WEEKLY_CAP_TOTAL - (await getGrantedCoinsThisWeek(db, order.user_id, nowIso)));
  if (existing.length) return { granted: 0, rawCoins, remainingCapBefore, replayed: true, refKey };
  const coins = Math.min(rawCoins, remainingCapBefore);
  if (coins <= 0) return { granted: 0, rawCoins, remainingCapBefore, replayed: false, refKey };
  const added = await grantCoins(db, { userId: order.user_id, amount: coins, kind: 'pod_purchase', refKey, expiresAt: addDays(nowIso, COIN_EXPIRY_DAYS), createdAt: nowIso });
  return { granted: added ? coins : 0, rawCoins, remainingCapBefore, replayed: !added, refKey };
}

/** Reverses the order's pod grant with ONE entry `rev:<orderId>` (-grant, kind REVERSAL). No grant (e.g. capped to 0) => reversed 0. */
export async function reversePodOrderCoins(db: Queryable, orderId: string, nowIso: string = simNow().toISOString()) {
  const refKey = podReversalRef(orderId);
  const grant = (await db.query<{ user_id: string; amount: number | string }>('SELECT user_id, amount FROM coin_entries WHERE ref_key = ? AND kind = ? AND amount > 0', [podGrantRef(orderId), 'pod_purchase']))[0];
  if (!grant) return { reversed: 0, replayed: false, refKey };
  const added = await grantCoins(db, { userId: grant.user_id, amount: -Number(grant.amount), kind: 'REVERSAL', refKey, expiresAt: null, createdAt: nowIso });
  return { reversed: added ? Number(grant.amount) : 0, replayed: !added, refKey };
}
