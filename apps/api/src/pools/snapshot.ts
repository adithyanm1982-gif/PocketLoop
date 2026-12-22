/** The only shape that leaves the API: pool totals plus the caller's own member row. */
import { COINS_TIER_LARGE, COINS_TIER_SMALL, MAX_ORDERS, MIN_ORDERS } from '@pocketloop/shared';
import { isMock } from '../auth/config';
import type { Queryable } from '../db/client';
import { simNow } from './clock';
import { revealPickupCode } from './pickup';
import { restaurantName } from './restaurant-name';
import { clusterOf } from './cluster';
import { getPool, memberRestaurantId, soloPaise, type MemberRow } from './repo';

export interface PoolSnapshot {
  /** restaurantId/restaurantName = the restaurant the CALLER ordered from (the pool's anchor restaurant on legacy rows). */
  poolId: string; restaurantId: string; restaurantName: string; state: string;
  /** Additive (Phase 19): the pool's restaurant cluster and every distinct restaurant currently in it. */
  clusterId: string; poolRestaurants: Array<{ restaurantId: string; restaurantName: string }>;
  memberCount: number; neededForMin: number; timeLeftSec: number;
  noticeMessage: string | null;
  deadline: string; payDeadline: string | null;
  coinPreview: { current: number; small: number; large: number };
  myMemberId: string; myMemberState: string; myQuotedPaise: number; myPickupCode: string | null;
  myFallback: string; mySoloPaise: number;
  canAddSimulatedPeers: boolean;
  simulated: true;
}

const coinTier = (n: number) => (n >= 5 ? COINS_TIER_LARGE : n >= MIN_ORDERS ? COINS_TIER_SMALL : 0);

/** null when the pool does not exist or the user was never in it. */
export async function poolSnapshot(db: Queryable, poolId: string, userId: string, now: Date = simNow()): Promise<PoolSnapshot | null> {
  const pool = await getPool(db, poolId);
  if (!pool) return null;
  const mine = (
    await db.query<MemberRow>(
      "SELECT * FROM members WHERE pool_id = ? AND user_id = ? ORDER BY CASE WHEN state = 'CANCELLED' THEN 1 ELSE 0 END LIMIT 1",
      [poolId, userId],
    )
  )[0];
  if (!mine) return null;
  const c = await db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM members WHERE pool_id = ? AND state <> 'CANCELLED'", [poolId]);
  const memberCount = Number(c[0]?.n ?? 0);
  const neededForMin = Math.max(0, MIN_ORDERS - memberCount);
  const live = await db.query<{ restaurant_id: string | null }>("SELECT DISTINCT restaurant_id FROM members WHERE pool_id = ? AND state <> 'CANCELLED'", [poolId]);
  const ids = [...new Set(live.map((r) => r.restaurant_id || pool.restaurant_id))].sort();
  const myRestaurantId = memberRestaurantId(mine, pool);
  const until = pool.state === 'OPEN' ? pool.deadline : pool.state === 'PAYING' ? pool.pay_deadline : null;
  return {
    poolId: pool.id,
    restaurantId: myRestaurantId,
    restaurantName: restaurantName(myRestaurantId),
    clusterId: pool.cluster_id || clusterOf(pool.restaurant_id),
    poolRestaurants: ids.map((id) => ({ restaurantId: id, restaurantName: restaurantName(id) })),
    state: pool.state,
    memberCount,
    neededForMin,
    timeLeftSec: until ? Math.max(0, Math.ceil((Date.parse(until) - now.getTime()) / 1000)) : 0,
    noticeMessage: pool.state === 'OPEN' && Number(pool.notice_sent) === 1 && neededForMin > 0 ? `${neededForMin} more needed` : null,
    deadline: pool.deadline,
    payDeadline: pool.pay_deadline,
    coinPreview: { current: coinTier(memberCount), small: COINS_TIER_SMALL, large: COINS_TIER_LARGE },
    myMemberId: mine.id,
    myMemberState: mine.state,
    myQuotedPaise: Number(mine.quoted_paise),
    myPickupCode: revealPickupCode(mine.id, mine.pickup_code_hash),
    myFallback: mine.fallback,
    mySoloPaise: soloPaise(mine),
    canAddSimulatedPeers: isMock() && pool.state === 'OPEN' && memberCount < MAX_ORDERS,
    simulated: true,
  };
}

/** Membership that still occupies the user (blocks a second join). */
export async function activeMembership(db: Queryable, userId: string): Promise<{ id: string; pool_id: string } | null> {
  const rows = await db.query<{ id: string; pool_id: string }>(
    `SELECT m.id, m.pool_id FROM members m JOIN pools p ON p.id = m.pool_id
     WHERE m.user_id = ? AND (
       (m.state IN ('JOINED', 'AWAITING_PAYMENT') AND p.state IN ('OPEN', 'PAYING')) OR
       (m.state = 'PAID' AND p.state IN ('PAYING', 'LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED')) OR
       (m.state = 'SOLO_OFFERED' AND p.state = 'UNFILLED'))
     ORDER BY p.opened_at DESC LIMIT 1`,
    [userId],
  );
  return rows[0] ?? null;
}

/** Most recent non-cancelled pool membership, including a completed delivery. */
export async function latestMembership(db: Queryable, userId: string): Promise<{ pool_id: string } | null> {
  const rows = await db.query<{ pool_id: string }>(
    `SELECT m.pool_id FROM members m JOIN pools p ON p.id = m.pool_id
     WHERE m.user_id = ? AND m.state <> 'CANCELLED'
     ORDER BY p.opened_at DESC LIMIT 1`,
    [userId],
  );
  return rows[0] ?? null;
}
