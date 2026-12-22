/** Demo simulator: delivery transitions, clock fast-forward and seeded students. */
import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { MAX_ORDERS, MIN_ORDERS, addMinutesIso } from '@pocketloop/shared';
import { isMock } from '../auth/config';
import { refundOrder } from '../coins/ledger';
import type { Db, Queryable } from '../db/client';
import type { LlmGateway } from './cart';
import { advanceClockTo, simNow } from './clock';
import { HANDOVER_STATES, closeIfDone, handOver } from './collect';
import { PoolError } from './errors';
import { publishPool } from './events';
import { payMember } from './payment';
import { clusterOf } from './cluster';
import { forUpdate, getPool, poolMembers, type PoolRow } from './repo';
import { restaurantName } from './restaurant-name';
import { joinPool } from './service';
import { activeMembership } from './snapshot';
import { tick } from './state-machine';

type Obj = Record<string, any>;

/** Demo admin: mock mode, or an explicit ALLOW_DEMO_ADMIN=true opt-in with `x-admin-demo: true`. Never in production. */
export async function requireAdminDemo(req: FastifyRequest, reply: FastifyReply) {
  if (process.env.NODE_ENV === 'production') return reply.code(403).send({ error: 'ADMIN_ONLY' });
  if (isMock()) return;
  if (process.env.ALLOW_DEMO_ADMIN === 'true' && req.headers['x-admin-demo'] === 'true') return;
  return reply.code(403).send({ error: 'ADMIN_ONLY' });
}
export const adminGuard = requireAdminDemo;

/** Ids and states only: no user ids or items. */
async function summary(db: Queryable, poolId: string) {
  const p = (await getPool(db, poolId))!;
  return {
    poolId: p.id,
    state: p.state,
    promisedAt: p.promised_at,
    arrivedAt: (p.arrived_at as string | null) ?? null,
    members: (await poolMembers(db, poolId)).map((m) => ({ memberId: m.id, state: m.state })),
    simulated: true as const,
  };
}

async function withPool(db: Db, poolId: string, fn: (tx: Queryable, pool: PoolRow) => Promise<void>) {
  await db.transaction(async (tx) => {
    const pool = await getPool(tx, poolId, forUpdate(db));
    if (!pool) throw new PoolError('POOL_NOT_FOUND', 404);
    await fn(tx, pool);
  });
  publishPool(poolId);
  return summary(db, poolId);
}

export const dispatch = (db: Db, poolId: string) =>
  withPool(db, poolId, async (tx, pool) => {
    if (pool.state !== 'LOCKED') throw new PoolError('INVALID_POOL_STATE', 409, { state: pool.state });
    await tx.run("UPDATE pools SET state = 'OUT_FOR_DELIVERY' WHERE id = ?", [pool.id]);
  });

export const arrive = (db: Db, poolId: string, body: { arriveAtIso?: string; forceLateMin?: number }) =>
  withPool(db, poolId, async (tx, pool) => {
    if (pool.state !== 'OUT_FOR_DELIVERY') throw new PoolError('INVALID_POOL_STATE', 409, { state: pool.state });
    const explicit = body.arriveAtIso ??
      (body.forceLateMin !== undefined && pool.promised_at ? addMinutesIso(pool.promised_at, body.forceLateMin) : undefined);
    const arrivedAt = explicit ? new Date(explicit).toISOString() : ((pool.arrived_at as string | null) ?? simNow().toISOString());
    await tx.run("UPDATE pools SET state = 'ARRIVED', arrived_at = ? WHERE id = ?", [arrivedAt, pool.id]);
  });

export const deliver = (db: Db, poolId: string, body: { memberIds?: string[]; nowIso?: string }) =>
  withPool(db, poolId, async (tx, pool) => {
    if (!HANDOVER_STATES.has(pool.state)) throw new PoolError('INVALID_POOL_STATE', 409, { state: pool.state });
    const now = body.nowIso ? new Date(body.nowIso).toISOString() : simNow().toISOString();
    const ids = body.memberIds ?? (await poolMembers(tx, pool.id)).filter((m) => m.state === 'PAID').map((m) => m.id);
    for (const id of ids) {
      if (!(await handOver(tx, pool.id, id, now))) throw new PoolError('MEMBER_NOT_DELIVERABLE', 409, { memberId: id });
    }
    await closeIfDone(tx, pool.id, now);
  });

/** A missing order is refunded; coins already earned for it are reversed. */
export const markMissing = (db: Db, poolId: string, memberId: string) =>
  withPool(db, poolId, async (tx, pool) => {
    // Only an order that was locked in can go missing; during PAYING there is nothing to deliver yet.
    if (!['LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED', 'CLOSED'].includes(pool.state)) {
      throw new PoolError('INVALID_POOL_STATE', 409, { state: pool.state });
    }
    const now = simNow().toISOString();
    const r = await tx.run(
      "UPDATE members SET state = 'CANCELLED', pickup_code_hash = NULL WHERE id = ? AND pool_id = ? AND state IN ('PAID', 'DELIVERED')",
      [memberId, pool.id],
    );
    if (!r.changes) throw new PoolError('MEMBER_NOT_REFUNDABLE', 409);
    for (const o of await tx.query<{ id: string }>("SELECT id FROM orders WHERE member_id = ? AND state <> 'REFUNDED'", [memberId])) {
      await refundOrder(tx, o.id, now);
    }
    await closeIfDone(tx, pool.id, now);
  });

export async function advanceTime(db: Db, gateway: LlmGateway, body: { minutes?: number; toIso?: string }) {
  if ((body.minutes === undefined) === (body.toIso === undefined)) throw new PoolError('PROVIDE_MINUTES_OR_TOISO', 400);
  const now = simNow();
  const target = body.toIso ? new Date(body.toIso) : new Date(now.getTime() + body.minutes! * 60_000);
  if (target < now) throw new PoolError('TIME_CANNOT_GO_BACKWARDS', 400);
  advanceClockTo(target);
  await tick(db, gateway, target.toISOString());
  // A clock jump can move a pool into PAYING: pay for the opted-in seeded students there.
  for (const p of await db.query<{ id: string }>("SELECT id FROM pools WHERE state = 'PAYING'")) {
    await paySeeded(db, gateway, p.id, (userId) => autoPay.has(userId));
  }
  return { nowIso: target.toISOString(), simulated: true as const };
}

/**
 * Active pools plus the 10 most recently opened closed ones. Ids and states only.
 * Phase 20: clusterId + poolRestaurants + restaurantCount, same fallback rules as the student snapshot (pools/snapshot.ts):
 * a pool without cluster_id uses clusterOf(anchor); a member without restaurant_id counts under the pool's anchor restaurant;
 * a pool with no live members still lists its anchor restaurant. restaurantId stays the anchor (backward compatible).
 */
export async function listPools(db: Queryable) {
  const cols = 'SELECT id, key, restaurant_id, cluster_id, state, deadline, opened_at FROM pools';
  type R = { id: string; key: string; restaurant_id: string; cluster_id: string | null; state: string; deadline: string; opened_at: string };
  const rows = [
    ...(await db.query<R>(`${cols} WHERE state <> 'CLOSED' ORDER BY opened_at DESC`)),
    ...(await db.query<R>(`${cols} WHERE state = 'CLOSED' ORDER BY opened_at DESC LIMIT 10`)),
  ];
  const pools = [];
  for (const p of rows) {
    const members = (await poolMembers(db, p.id)).map((m) => ({ memberId: m.id, state: m.state, restaurantId: m.restaurant_id || p.restaurant_id }));
    const live = members.filter((m) => m.state !== 'CANCELLED');
    const ids = [...new Set(live.map((m) => m.restaurantId))].sort();
    if (!ids.length) ids.push(p.restaurant_id);
    pools.push({
      id: p.id, key: p.key, restaurantId: p.restaurant_id, clusterId: p.cluster_id || clusterOf(p.restaurant_id),
      poolRestaurants: ids.map((id) => ({ restaurantId: id, restaurantName: restaurantName(id) })), restaurantCount: ids.length,
      state: p.state, deadline: p.deadline, members, memberCount: live.length,
    });
  }
  return { pools, nowIso: simNow().toISOString(), simulated: true as const };
}

export interface SeedBody { poolId?: string; count?: number; gate?: string; restaurantId?: string; pay?: boolean }
const SEED_PREFIX = 'sim:';
/** Seeded students whose "auto-pay" box was ticked. In memory, like the demo clock. */
const autoPay = new Set<string>();

/** Pays only for seeded students, never for real ones. */
async function paySeeded(db: Db, gateway: LlmGateway, poolId: string, only: (userId: string) => boolean = () => true): Promise<string[]> {
  const rows = await db.query<{ id: string; user_id: string }>(
    `SELECT m.id, m.user_id FROM members m JOIN users u ON u.id = m.user_id
     WHERE m.pool_id = ? AND m.state = 'AWAITING_PAYMENT' AND u.swiggy_ref_hash LIKE '${SEED_PREFIX}%'`,
    [poolId],
  );
  const due = rows.filter((r) => only(r.user_id));
  const paid: string[] = [];
  for (const r of due) {
    try {
      await payMember(db, gateway, { userId: r.user_id, memberId: r.id, acceptPriceChange: true });
      paid.push(r.id);
    } catch (e) {
      if (!(e instanceof PoolError)) throw e; // one sold-out or late seed must not fail the whole admin call
    }
  }
  return paid;
}

export async function seedStudents(db: Db, gateway: LlmGateway, callerId: string, body: SeedBody) {
  let target = body.poolId ? await getPool(db, body.poolId) : null;
  if (body.poolId && !target) throw new PoolError('POOL_NOT_FOUND', 404);
  if (!target && !body.restaurantId) {
    const mine = await activeMembership(db, callerId);
    target = mine ? await getPool(db, mine.pool_id) : null;
    if (!target) throw new PoolError('POOL_OR_RESTAURANT_REQUIRED', 400);
  }
  if (target && target.state !== 'OPEN' && target.state !== 'PAYING') {
    throw new PoolError('INVALID_POOL_STATE', 409, { state: target.state });
  }

  const students: Array<{ userId: string; memberId: string; poolId: string; paid: boolean }> = [];
  let poolId = target?.id;
  if (!target || target.state === 'OPEN') {
    const restaurantId = target?.restaurant_id ?? body.restaurantId!;
    const caller = (await db.query<{ gate: string | null }>('SELECT gate FROM users WHERE id = ?', [callerId]))[0];
    const gate = target ? target.key.split('|')[0]! : (body.gate ?? caller?.gate ?? 'Main Gate');
    const menu = (await gateway.callAsLlm(callerId, 'food', 'get_restaurant_menu', { restaurantId, page: 1, pageSize: 20 })) as Obj;
    const item = ((menu?.items ?? []) as Obj[]).filter((i) => i.inStock === true).sort((a, b) => a.pricePaise - b.pricePaise)[0];
    if (!item) throw new PoolError('NO_AVAILABLE_ITEM');

    let count = body.count ?? 2;
    // Never spill past the targeted pool into a new one.
    if (target) count = Math.min(count, MAX_ORDERS - (await poolMembers(db, target.id)).filter((m) => m.state === 'JOINED').length);
    for (let i = 0; i < count; i++) {
      const userId = `sim_${randomUUID()}`;
      await db.run(
        'INSERT INTO users (id, swiggy_ref_hash, verified_at, gate, pool_consent) VALUES (?, ?, ?, ?, 1)',
        [userId, `${SEED_PREFIX}${userId}`, simNow().toISOString(), gate],
      );
      if (body.pay === true) autoPay.add(userId);
      const joined = await joinPool(db, gateway, { userId, restaurantId, items: [{ itemId: item.menu_item_id, quantity: 1 }], fallback: 'SOLO' });
      poolId = joined.poolId;
      students.push({ userId, memberId: joined.memberId, poolId: joined.poolId, paid: false });
    }
  }

  let paid: string[] = [];
  if (body.pay !== false && poolId && (await getPool(db, poolId))!.state === 'PAYING') paid = await paySeeded(db, gateway, poolId);
  for (const s of students) s.paid = paid.includes(s.memberId);
  const pool = await summary(db, poolId!);
  return { pool, students, paidMemberIds: paid, neededForMin: Math.max(0, MIN_ORDERS - pool.members.filter((m) => m.state !== 'CANCELLED').length), simulated: true as const };
}

/** Adds one simulated peer to the caller's own open pool in mock mode only. */
export async function simulatePoolSeat(db: Db, gateway: LlmGateway, callerId: string, poolId: string) {
  if (!isMock()) throw new PoolError('SIMULATION_DISABLED', 403);
  const membership = await activeMembership(db, callerId);
  if (!membership || membership.pool_id !== poolId) throw new PoolError('NOT_A_MEMBER', 403);
  const pool = await getPool(db, poolId);
  if (!pool) throw new PoolError('POOL_NOT_FOUND', 404);
  if (pool.state !== 'OPEN') throw new PoolError('INVALID_POOL_STATE', 409, { state: pool.state });
  const result = await seedStudents(db, gateway, callerId, { poolId, count: 1, pay: true });
  if (result.students.length !== 1) throw new PoolError('INVALID_POOL_STATE', 409);
  return { pool: result.pool, neededForMin: result.neededForMin, simulated: true as const };
}
