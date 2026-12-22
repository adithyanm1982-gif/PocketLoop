/** Gate hand-over: owner-only, single-use pickup codes, and pool closing. */
import { timingSafeEqual } from 'node:crypto';
import { onPoolClosed } from '../coins/ledger';
import type { Db, Queryable } from '../db/client';
import { simNow } from './clock';
import { PoolError } from './errors';
import { publishPool } from './events';
import { hashCode, revealPickupCode } from './pickup';
import { restaurantName } from './restaurant-name';
import { countMembers, forUpdate, getPool, type MemberRow } from './repo';

export const HANDOVER_STATES = new Set(['OUT_FOR_DELIVERY', 'ARRIVED']);

/** Closes the pool once nobody is left to collect, granting coins in the same transaction. */
export async function closeIfDone(tx: Queryable, poolId: string, now: string): Promise<boolean> {
  if ((await countMembers(tx, poolId, 'PAID')) > 0) return false;
  const r = await tx.run("UPDATE pools SET state = 'CLOSED' WHERE id = ? AND state IN ('LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED')", [poolId]);
  if (!r.changes) return false;
  await onPoolClosed(tx, poolId, now);
  return true;
}

/** PAID -> DELIVERED exactly once; the code hash is cleared. The first hand-over also dates the arrival. */
export async function handOver(tx: Queryable, poolId: string, memberId: string, now: string): Promise<boolean> {
  const r = await tx.run("UPDATE members SET state = 'DELIVERED', pickup_code_hash = NULL WHERE id = ? AND pool_id = ? AND state = 'PAID'", [memberId, poolId]);
  if (r.changes) await tx.run('UPDATE pools SET arrived_at = COALESCE(arrived_at, ?) WHERE id = ?', [now, poolId]);
  return r.changes > 0;
}

export interface CollectParams { userId: string; poolId: string; code: string; now?: Date }

export async function collectOrder(db: Db, p: CollectParams) {
  const now = (p.now ?? simNow()).toISOString();
  const out = await db.transaction(async (tx) => {
    const pool = await getPool(tx, p.poolId, forUpdate(db));
    // Only the caller's own row is ever compared, so another student's code is just a wrong code.
    const mine = (await tx.query<MemberRow>(
      "SELECT * FROM members WHERE pool_id = ? AND user_id = ? AND state <> 'CANCELLED'", [p.poolId, p.userId],
    ))[0];
    if (!pool || !mine) throw new PoolError('NOT_A_MEMBER', 404);
    if (!HANDOVER_STATES.has(pool.state) || mine.state !== 'PAID' || !mine.pickup_code_hash) throw new PoolError('NOT_COLLECTABLE');
    const given = Buffer.from(hashCode(p.code));
    const stored = Buffer.from(mine.pickup_code_hash);
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) throw new PoolError('INVALID_PICKUP_CODE', 400);
    if (!(await handOver(tx, pool.id, mine.id, now))) throw new PoolError('NOT_COLLECTABLE');
    const closed = await closeIfDone(tx, pool.id, now);
    return { poolId: pool.id, memberId: mine.id, memberState: 'DELIVERED' as const, poolState: closed ? 'CLOSED' : pool.state, simulated: true as const };
  });
  publishPool(p.poolId);
  return out;
}

const RECENT_MS = 24 * 3600_000;

/** The caller's delivery card: an in-flight drop first, else one finished or refunded in the last 24 hours. */
export async function activeDrop(db: Db, userId: string, now: Date = simNow()) {
  const row = (await db.query<{
    member_id: string; member_state: string; hash: string | null; pool_id: string; restaurant_id: string; pool_state: string;
    promised_at: string | null; arrived_at: string | null; gate: string | null;
  }>(
    `SELECT m.id AS member_id, m.state AS member_state, m.pickup_code_hash AS hash, p.id AS pool_id, COALESCE(m.restaurant_id, p.restaurant_id) AS restaurant_id,
            p.state AS pool_state, p.promised_at, p.arrived_at, u.gate
     FROM members m JOIN pools p ON p.id = m.pool_id JOIN users u ON u.id = m.user_id
     WHERE m.user_id = ? AND (
       m.state IN ('PAID', 'DELIVERED') OR
       (m.state = 'CANCELLED' AND p.opened_at > ? AND EXISTS (SELECT 1 FROM orders o WHERE o.member_id = m.id AND o.state = 'REFUNDED'))
     ) AND (
       p.state IN ('LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED') OR (p.state = 'CLOSED' AND p.opened_at > ?))
     ORDER BY CASE WHEN p.state = 'CLOSED' OR m.state <> 'PAID' THEN 1 ELSE 0 END, p.opened_at DESC LIMIT 1`,
    [userId, new Date(now.getTime() - RECENT_MS).toISOString(), new Date(now.getTime() - RECENT_MS).toISOString()],
  ))[0];
  if (!row) return null;
  // Late by arrival time if it has arrived, otherwise by how overdue it is right now.
  const end = row.arrived_at ? Date.parse(row.arrived_at) : row.pool_state === 'CLOSED' ? null : now.getTime();
  const earned = (await db.query<{ n: number | string }>(
    'SELECT COALESCE(SUM(amount), 0) AS n FROM coin_entries WHERE user_id = ? AND ref_key IN (?, ?)',
    [userId, `drop:${row.pool_id}:${row.member_id}`, `late:${row.pool_id}:${row.member_id}`],
  ))[0];
  return {
    poolId: row.pool_id,
    restaurantId: row.restaurant_id,
    restaurantName: restaurantName(row.restaurant_id),
    /** Coins granted for this order; 0 until the pool closes. */
    earnedCoins: Number(earned?.n ?? 0),
    poolState: row.pool_state,
    memberState: row.member_state,
    gate: row.gate,
    promisedAt: row.promised_at,
    arrivedAt: row.arrived_at,
    lateMin: row.promised_at && end !== null ? Math.max(0, Math.floor((end - Date.parse(row.promised_at)) / 60_000)) : 0,
    pickupCode: revealPickupCode(row.member_id, row.hash),
    simulated: true as const,
  };
}
