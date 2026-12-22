/**
 * Phase 10 - Admin Pod Simulator & Seed routes. SIMULATED: no payment, no Swiggy/Instamart call, every response carries simulated: true.
 *   POST /admin/pods/seed                     idempotent seedPods(db)
 *   POST /admin/pod-orders/:id/handoff        PACKED -> HANDED_TO_RIDER (replay: replayed true). ADMIN-TRUSTED simulated rider run: no pickup code is checked here.
 *                                             The single-use, owner-only code check is verifyPodPickupCode (service.ts), the student-collect primitive for a future collect route.
 *   POST /admin/pod-orders/:id/deliver        HANDED_TO_RIDER -> DELIVERED + grantPodOrderCoins in the SAME transaction
 *   POST /admin/pod-orders/:id/refund         reversePodOrderCoins (rev:<orderId>) on a DELIVERED order
 *   POST /admin/pods/:id/inject-variance      appends a negative ADJUST move (never below 0 on_hand) so the next /shop/audit sees shrink
 *   POST /admin/clock/expiry-nudge            runExpiryNudgeJob(db) at the demo clock
 *   GET  /admin/pods/metrics                  Phase 11A read-only Swiggy-view metrics (?pod_id=&benchmark_paise=&rider_share_paise=)
 * Auth: signed-in user AND adminGuard (same as shop-routes.ts). pickup_code_hash is never selected.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { nowIso, type PodOrderState } from '@pocketloop/shared';
import { rateLimit, requireAuth } from '../auth/middleware';
import type { Db, Queryable } from '../db/client';
import { simNow } from '../pools/clock';
import { adminGuard } from '../pools/admin';
import { PoolError } from '../pools/errors';
import { FULFILMENT_MODEL } from './model';
import { grantPodOrderCoins, reversePodOrderCoins } from './coins';
import { publishPodOrder } from './events';
import { runExpiryNudgeJob } from './expiry';
import { getPodOnHandBySku, lockPodRow, PodNotFoundError, recordStockMove } from './repo';
import { getPodMetrics, PodMetricsNotFoundError } from './metrics';
import { seedPods } from './seed';

const Id = z.object({ id: z.string().min(1).max(64) });

/** Exactly one of drop_qty (> 0) or delta_qty (< 0). sku_id optional (defaults to the pod's lowest-id SKU with stock). key = caller replay key. */
export const InjectVarianceBodySchema = z.object({
  sku_id: z.string().min(1).max(64).optional(),
  drop_qty: z.number().int().positive().max(100000).optional(),
  delta_qty: z.number().int().negative().min(-100000).optional(),
  key: z.string().min(1).max(64).optional(),
}).strict().refine((b) => (b.drop_qty === undefined) !== (b.delta_qty === undefined), { message: 'send exactly one of drop_qty or delta_qty' });

/** Phase 11A: all optional. Paise values are non-negative integers. */
export const MetricsQuerySchema = z.object({
  pod_id: z.string().min(1).max(64).optional(),
  benchmark_paise: z.coerce.number().int().min(0).max(10_000_000).optional(),
  rider_share_paise: z.coerce.number().int().min(0).max(10_000_000).optional(),
}).strict();

interface OrderRow { id: string; pod_id: string; pool_id: string | null; total_paise: number | string; state: PodOrderState; created_at: string; picking_at: string | null; packed_at: string | null; delivered_at: string | null; [k: string]: unknown }
const ORDER_COLS = 'id, pod_id, pool_id, total_paise, state, created_at, picking_at, packed_at, delivered_at'; // deliberately no pickup_code_hash
const notFound = () => new PoolError('POD_ORDER_NOT_FOUND', 404);

async function orderView(db: Queryable, id: string) {
  const o = (await db.query<OrderRow>(`SELECT ${ORDER_COLS} FROM pod_orders WHERE id = ?`, [id]))[0];
  if (!o) throw notFound();
  return { ...o, total_paise: Number(o.total_paise) };
}

/** Loads the order, returns it unchanged on replay, else flips from -> to with a state-guarded UPDATE (race-safe on SQLite and PostgreSQL). */
async function transition(db: Db, id: string, from: PodOrderState, to: PodOrderState, stampDelivered: boolean, afterFlip?: (tx: Queryable) => Promise<unknown>) {
  const now = simNow().toISOString();
  const out = await db.transaction(async (tx) => {
    const cur = (await tx.query<{ state: PodOrderState }>('SELECT state FROM pod_orders WHERE id = ?', [id]))[0];
    if (!cur) throw notFound();
    let replayed = false;
    if (cur.state === to) replayed = true;
    else if (cur.state !== from) throw new PoolError('INVALID_STATE', 409, { state: cur.state });
    else {
      const r = await tx.run(`UPDATE pod_orders SET state = ?${stampDelivered ? ', delivered_at = ?' : ''} WHERE id = ? AND state = ?`,
        [to, ...(stampDelivered ? [now] : []), id, from]);
      if (!r.changes) { // lost a race; re-read
        const again = (await tx.query<{ state: PodOrderState }>('SELECT state FROM pod_orders WHERE id = ?', [id]))[0]?.state;
        if (again !== to) throw new PoolError('INVALID_STATE', 409, { state: again ?? 'UNKNOWN' });
        replayed = true;
      }
    }
    const extra = afterFlip ? await afterFlip(tx) : undefined;
    return { replayed, extra };
  });
  if (!out.replayed) publishPodOrder(id);
  return out;
}

export const handoffPodOrder = async (db: Db, id: string) => {
  const { replayed } = await transition(db, id, 'PACKED', 'HANDED_TO_RIDER', false);
  return { order: await orderView(db, id), replayed, fulfilment: FULFILMENT_MODEL, simulated: true as const };
};

/** The grant runs inside the delivery transaction (on a safe replay it is a no-op: ref_key pod:<id> already exists). */
export const deliverPodOrder = async (db: Db, id: string) => {
  const { replayed, extra } = await transition(db, id, 'HANDED_TO_RIDER', 'DELIVERED', true, (tx) => grantPodOrderCoins(tx, id));
  return { order: await orderView(db, id), coins: extra as Awaited<ReturnType<typeof grantPodOrderCoins>>, replayed, fulfilment: FULFILMENT_MODEL, simulated: true as const };
};

export async function refundPodOrder(db: Db, id: string) {
  const o = await orderView(db, id);
  if (o.state !== 'DELIVERED') throw new PoolError('INVALID_STATE', 409, { state: o.state });
  const reversal = await db.transaction(async (tx) => {
    await tx.run('UPDATE pod_orders SET refunded_at = ? WHERE id = ? AND refunded_at IS NULL', [simNow().toISOString(), id]);
    return reversePodOrderCoins(tx, id);
  });
  return { order_id: id, reversal, simulated: true as const };
}

/**
 * Append-only: one ADJUST move (ref_key inject:<pod>:<key|uuid>:<sku>), so history is never edited. The drop is clamped to on_hand (never negative stock).
 * A repeated caller `key` appends nothing (injected_delta 0, replayed true).
 */
export async function injectVariance(db: Db, podId: string, body: z.infer<typeof InjectVarianceBodySchema>) {
  return db.transaction(async (tx) => {
    await lockPodRow(tx, db.driver, podId); // PodNotFoundError -> 404 POD_NOT_FOUND; a PAUSED pod is allowed
    let skuId = body.sku_id;
    if (skuId) {
      if (!(await tx.query('SELECT 1 FROM pod_skus WHERE id = ?', [skuId])).length) throw new PoolError('UNKNOWN_SKU', 400, { skuIds: [skuId] });
    } else {
      const onHand = await getPodOnHandBySku(tx, podId);
      skuId = [...onHand.entries()].filter(([, q]) => q > 0).map(([s]) => s).sort()[0];
      if (!skuId) throw new PoolError('NO_STOCK', 409);
    }
    const before = (await getPodOnHandBySku(tx, podId, [skuId])).get(skuId)!;
    const want = body.drop_qty ?? -body.delta_qty!;
    const drop = Math.min(want, before);
    const refKey = `inject:${podId}:${body.key ?? randomUUID()}:${skuId}`;
    const applied = drop > 0 && (await recordStockMove(tx, { podId, skuId, qty: -drop, kind: 'ADJUST', refKey, createdAt: nowIso() }));
    const on_hand = (await getPodOnHandBySku(tx, podId, [skuId])).get(skuId)!;
    return { pod_id: podId, sku_id: skuId, injected_delta: applied ? -drop : 0, on_hand, replayed: !applied && drop > 0, simulated: true as const };
  });
}

/** PAUSED -> ACTIVE (state-guarded UPDATE, race-safe on SQLite and PostgreSQL). Already ACTIVE = replayed: true. Audit history is left untouched.
 * KNOWN BEHAVIOUR (Phase 16A, flagged): the pause rule reads the pod's latest pod_audits row, so after an unpause that row is still
 * 'severe' and ONE further severe audit re-pauses the pod immediately. Stock was already reconciled by the pausing audit's AUDIT_ADJUST moves,
 * so a re-pause needs genuinely new >5% shrink. Left as is on purpose (audit rows are history; existing unpause tests rely on it). */
export async function unpausePod(db: Db, podId: string) {
  return db.transaction(async (tx) => {
    const cur = await lockPodRow(tx, db.driver, podId); // PodNotFoundError -> 404 POD_NOT_FOUND
    let replayed = true;
    if (cur.status !== 'ACTIVE') replayed = !(await tx.run("UPDATE pods SET status = 'ACTIVE' WHERE id = ? AND status = 'PAUSED'", [podId])).changes;
    const pod = (await tx.query<{ id: string; name: string; gate: string; shop_name: string; status: string }>('SELECT id, name, gate, shop_name, status FROM pods WHERE id = ?', [podId]))[0]!;
    return { pod, replayed, simulated: true as const };
  });
}

export function registerAdminPodRoutes(app: FastifyInstance): void {
  const run = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof PoolError) return reply.code(e.status).send({ error: e.code, ...e.extra });
      if (e instanceof PodNotFoundError || e instanceof PodMetricsNotFoundError) return reply.code(404).send({ error: 'POD_NOT_FOUND' });
      throw e; // ZodError -> global 400 handler
    }
  };
  const guard = [requireAuth, adminGuard];

  app.post('/admin/pods/seed', { preHandler: [...guard, rateLimit('admin-pod-seed', 20)] }, async (_req, reply) =>
    run(reply, async () => ({ seeded: await seedPods(app.db), simulated: true as const })));

  app.post('/admin/pod-orders/:id/handoff', { preHandler: [...guard, rateLimit('admin-pod-handoff', 60)] }, async (req, reply) =>
    run(reply, () => handoffPodOrder(app.db, Id.parse(req.params).id)));

  app.post('/admin/pod-orders/:id/deliver', { preHandler: [...guard, rateLimit('admin-pod-deliver', 60)] }, async (req, reply) =>
    run(reply, () => deliverPodOrder(app.db, Id.parse(req.params).id)));

  app.post('/admin/pod-orders/:id/refund', { preHandler: [...guard, rateLimit('admin-pod-refund', 60)] }, async (req, reply) =>
    run(reply, () => refundPodOrder(app.db, Id.parse(req.params).id)));

  app.post('/admin/pods/:id/inject-variance', { preHandler: [...guard, rateLimit('admin-pod-variance', 60)] }, async (req, reply) =>
    run(reply, () => injectVariance(app.db, Id.parse(req.params).id, InjectVarianceBodySchema.parse(req.body ?? {}))));

  app.post('/admin/pods/:id/unpause', { preHandler: [...guard, rateLimit('admin-pod-unpause', 30)] }, async (req, reply) =>
    run(reply, () => unpausePod(app.db, Id.parse(req.params).id)));

  app.post('/admin/clock/expiry-nudge', { preHandler: [...guard, rateLimit('admin-expiry-nudge', 30)] }, async (_req, reply) =>
    run(reply, async () => ({ ...(await runExpiryNudgeJob(app.db)), simulated: true as const })));

  app.get('/admin/pods/metrics', { preHandler: [...guard, rateLimit('admin-pod-metrics', 60)] }, async (req, reply) =>
    run(reply, async () => {
      const q = MetricsQuerySchema.parse(req.query ?? {});
      return getPodMetrics(app.db, { podId: q.pod_id, benchmarkPaise: q.benchmark_paise, riderSharePaise: q.rider_share_paise });
    }));
}
