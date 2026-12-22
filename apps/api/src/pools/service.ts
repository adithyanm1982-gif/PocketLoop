import { randomUUID } from 'node:crypto';
import {
  MAX_ORDERS, WINDOW_MIN, addMinutesIso, nowIso,
  type FallbackOption, type JoinPoolResponse,
} from '@pocketloop/shared';
import type { Db, Queryable } from '../db/client';
import { pooledPaise, priceCart, type ItemRequest, type LlmGateway } from './cart';
import { PoolError } from './errors';
import { publishPool } from './events';
import { simNow } from './clock';
import { clusterOf } from './cluster';
import { poolKey } from './key';
import { countMembers, forUpdate, getMember, getPool, type PoolRow } from './repo';
import { activeMembership, poolSnapshot, type PoolSnapshot } from './snapshot';
import { openDeadline, startPaying } from './state-machine';

type Obj = Record<string, any>;
const PROMISED_AFTER_MIN = 45;

export interface JoinParams {
  userId: string;
  restaurantId: string;
  items: ItemRequest[];
  fallback: FallbackOption;
  now?: Date;
}
export type JoinResult = JoinPoolResponse & { simulated: true; snapshot: PoolSnapshot };

const HOUR_MS = 3_600_000;

/** Closing time as epoch ms. Accepts ISO timestamps or "HH:MM" (IST). */
function closingMs(r: Obj, cutoffMs: number): number | null {
  const raw = r.closesAt ?? r.closingTime ?? r.nextClosingTime;
  if (typeof raw !== 'string') return null;
  if (/^\d{1,2}:\d{2}$/.test(raw)) {
    const istDate = new Date(cutoffMs + 330 * 60_000).toISOString().slice(0, 10);
    let t = Date.parse(`${istDate}T${raw.padStart(5, '0')}:00+05:30`);
    // Pick the occurrence nearest the window: from 6 h before it starts to 18 h after, so midnight cannot shift the day.
    const earliest = cutoffMs - WINDOW_MIN * 60_000 - 6 * HOUR_MS;
    if (t <= earliest) t += 24 * HOUR_MS;
    else if (t > earliest + 24 * HOUR_MS) t -= 24 * HOUR_MS;
    return t;
  }
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : t;
}

/** True if the restaurant is OPEN and will still take a solo order at `cutoffIso` (now + WINDOW_MIN). */
export async function soloStillPossible(gateway: LlmGateway, userId: string, restaurantId: string, cutoffIso: string): Promise<boolean> {
  const call = (tool: string, args: Obj) => gateway.callAsLlm(userId, 'food', tool, args) as Promise<Obj>;
  const addresses: Obj[] = (await call('get_addresses', {}))?.addresses ?? [];
  const address = addresses.find((a) => a.isDefault) ?? addresses[0];
  const data = await call('search_restaurants', address ? { addressId: address.address_id } : {});
  const r = ((data?.restaurants ?? []) as Obj[]).find((x) => x.restaurantId === restaurantId);
  if (!r || r.availabilityStatus !== 'OPEN' || r.acceptingOrders === false) return false;
  const cutoff = Date.parse(cutoffIso);
  const closes = closingMs(r, cutoff);
  return closes === null || closes > cutoff;
}

async function requirePoolUser(db: Queryable, userId: string, lock = ''): Promise<{ gate: string }> {
  const u = (await db.query<{ verified_at: string | null; pool_consent: number; gate: string | null }>(
    `SELECT verified_at, pool_consent, gate FROM users WHERE id = ?${lock}`, [userId],
  ))[0];
  if (!u || !u.verified_at || Number(u.pool_consent) !== 1) throw new PoolError('CONSENT_OR_VERIFICATION_REQUIRED', 403);
  if (!u.gate?.trim()) throw new PoolError('GATE_REQUIRED', 400);
  return { gate: u.gate };
}

export async function joinPool(db: Db, gateway: LlmGateway, params: JoinParams): Promise<JoinResult> {
  const { userId, restaurantId, items, fallback } = params;
  const at = params.now ?? simNow();
  const now = nowIso(at);

  // Cheap checks and all Swiggy calls happen before the transaction.
  await requirePoolUser(db, userId);
  if (await activeMembership(db, userId)) throw new PoolError('ALREADY_IN_POOL');
  if (!(await soloStillPossible(gateway, userId, restaurantId, addMinutesIso(now, WINDOW_MIN)))) throw new PoolError('SOLO_CUTOFF_PASSED');
  const priced = await priceCart(gateway, userId, restaurantId, items);

  // An expired pool the scheduler has not reached yet still holds the one-OPEN-per-key slot: settle it first.
  const { gate: userGate } = await requirePoolUser(db, userId);
  const stale = await db.query<PoolRow>("SELECT * FROM pools WHERE key = ? AND state = 'OPEN' AND deadline <= ?", [poolKey(userGate, restaurantId), now]);
  for (const p of stale) await openDeadline(db, gateway, p, now);

  const out = await db.transaction(async (tx) => {
    const lock = forUpdate(db);
    const { gate } = await requirePoolUser(tx, userId, lock); // also serialises this user's joins on pg
    if (await activeMembership(tx, userId)) throw new PoolError('ALREADY_IN_POOL');
    const key = poolKey(gate, restaurantId);
    const findOpen = async () =>
      (await tx.query<PoolRow>(`SELECT * FROM pools WHERE key = ? AND state = 'OPEN' AND deadline > ?${lock}`, [key, now]))[0];

    let pool: PoolRow | undefined;
    for (let attempt = 0; attempt < 3 && !pool; attempt++) {
      let found = await findOpen();
      if (found && (await countMembers(tx, found.id, 'JOINED')) >= MAX_ORDERS) {
        await startPaying(tx, found, now);
        found = undefined;
      }
      if (!found) {
        // idx_pools_one_open_per_key makes a concurrent creator a no-op here; we then join theirs.
        await tx.run(
          `INSERT INTO pools (id, key, restaurant_id, cluster_id, state, opened_at, deadline, promised_at)
           VALUES (?, ?, ?, ?, 'OPEN', ?, ?, ?) ON CONFLICT DO NOTHING`,
          [randomUUID(), key, restaurantId, clusterOf(restaurantId), now, addMinutesIso(now, WINDOW_MIN), addMinutesIso(now, PROMISED_AFTER_MIN)],
        );
        found = await findOpen();
      }
      pool = found;
    }
    if (!pool) throw new PoolError('POOL_BUSY');

    const memberId = randomUUID();
    await tx.run(
      "INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, solo_paise, fallback, state, restaurant_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'JOINED', ?)",
      [memberId, pool.id, userId, JSON.stringify(priced.items), pooledPaise(priced.toPayPaise, priced.freeDelivery), priced.toPayPaise, fallback, restaurantId],
    );
    if ((await countMembers(tx, pool.id, 'JOINED')) >= MAX_ORDERS) await startPaying(tx, pool, now);
    const after = (await getPool(tx, pool.id))!;
    return { pool: after, memberId, snapshot: (await poolSnapshot(tx, pool.id, userId, at))! };
  });

  publishPool(out.pool.id);
  return {
    poolId: out.pool.id,
    memberId: out.memberId,
    poolState: out.snapshot.state as JoinResult['poolState'],
    memberState: out.snapshot.myMemberState as JoinResult['memberState'],
    quotedPaise: pooledPaise(priced.toPayPaise, priced.freeDelivery),
    deadline: out.pool.deadline,
    simulated: true,
    snapshot: out.snapshot,
  };
}

export async function leavePool(db: Db, userId: string, poolId: string): Promise<{ poolId: string; memberState: 'CANCELLED' }> {
  await db.transaction(async (tx) => {
    const pool = await getPool(tx, poolId, forUpdate(db));
    const mine = (await tx.query<{ id: string; state: string }>(
      "SELECT id, state FROM members WHERE pool_id = ? AND user_id = ? AND state <> 'CANCELLED'", [poolId, userId],
    ))[0];
    if (!pool || !mine) throw new PoolError('NOT_A_MEMBER', 404);
    if (pool.state !== 'OPEN' || mine.state !== 'JOINED') throw new PoolError('POOL_NOT_OPEN');
    await tx.run("UPDATE members SET state = 'CANCELLED' WHERE id = ?", [mine.id]);
  });
  publishPool(poolId);
  return { poolId, memberState: 'CANCELLED' };
}

/** Turns down a solo offer, which frees the student to join another pool. */
export async function declineSolo(db: Db, userId: string, memberId: string): Promise<{ memberId: string; memberState: 'CANCELLED' }> {
  const poolId = await db.transaction(async (tx) => {
    const m = await getMember(tx, memberId);
    if (!m) throw new PoolError('MEMBER_NOT_FOUND', 404);
    if (m.user_id !== userId) throw new PoolError('NOT_YOUR_MEMBERSHIP', 403);
    const r = await tx.run("UPDATE members SET state = 'CANCELLED' WHERE id = ? AND state = 'SOLO_OFFERED'", [memberId]);
    if (!r.changes) throw new PoolError('NO_SOLO_OFFER');
    return m.pool_id;
  });
  publishPool(poolId);
  return { memberId, memberState: 'CANCELLED' };
}
