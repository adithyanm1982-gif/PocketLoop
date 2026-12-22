import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { JoinPoolRequestSchema, PaiseSchema } from '@pocketloop/shared';
import { rateLimit, requireAuth, requireVerifiedPoolUser, withIdempotency } from '../auth/middleware';
import type { LlmGateway } from './cart';
import { adminGuard, advanceTime, arrive, deliver, dispatch, listPools, markMissing, seedStudents, simulatePoolSeat } from './admin';
import { activeDrop, collectOrder } from './collect';
import { PoolError } from './errors';
import { podOfferForUser } from '../pod/assistant';
import { confirmSolo, payMember } from './payment';
import { declineSolo, joinPool, leavePool } from './service';
import { activeMembership, latestMembership, poolSnapshot } from './snapshot';
import { closeAllStreams, streamPool } from './sse';

const CollectBody = z.object({ poolId: z.string().min(1).max(64), code: z.string().min(4).max(16) });
const Id = z.object({ id: z.string().min(1).max(64) });
const ConfirmBody = z.object({ acceptPriceChange: z.boolean().optional(), expectedPaise: PaiseSchema.optional() });

async function run<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof PoolError) return reply.code(e.status).send({ error: e.code, ...e.extra });
    throw e; // Zod/Swiggy errors go to the global handler
  }
}

export function registerPoolRoutes(app: FastifyInstance, gateway: LlmGateway): void {
  app.addHook('preClose', async () => closeAllStreams());

  app.post('/pools/join', { preHandler: [requireVerifiedPoolUser, rateLimit('pool-join', 20)] }, async (req, reply) =>
    run(reply, async () => {
      const body = JoinPoolRequestSchema.parse(req.body);
      const work = () => joinPool(app.db, gateway, { userId: req.userId!, ...body });
      // A retry after a lost response replays the first result instead of failing or joining twice.
      const header = req.headers['idempotency-key'];
      const joined = header ? await withIdempotency(`join:${req.userId}:${String(header)}:${JSON.stringify(body)}`, work) : await work();
      // Phase 9B additive field: read-only offer from the student's gate pod. Never attaches, reserves or pays.
      return { ...joined, podOffer: await podOfferForUser(app.db, req.userId!) };
    }));

  app.post('/pools/:id/leave', { preHandler: requireAuth }, async (req, reply) =>
    run(reply, () => leavePool(app.db, req.userId!, Id.parse(req.params).id)));

  app.get('/pools/active', { preHandler: requireAuth }, async (req) => {
    const m = await activeMembership(app.db, req.userId!);
    return { pool: m ? await poolSnapshot(app.db, m.pool_id, req.userId!) : null };
  });

  app.get('/pools/latest', { preHandler: requireAuth }, async (req) => {
    const m = await latestMembership(app.db, req.userId!);
    return { pool: m ? await poolSnapshot(app.db, m.pool_id, req.userId!) : null };
  });

  app.get('/pools/:id', { preHandler: requireAuth }, async (req, reply) => {
    const pool = await poolSnapshot(app.db, Id.parse(req.params).id, req.userId!);
    return pool ? { pool } : reply.code(404).send({ error: 'POOL_NOT_FOUND' });
  });

  app.post('/pools/:id/simulate-seat', { preHandler: [requireAuth, rateLimit('pool-simulate-seat', 20)] }, async (req, reply) =>
    run(reply, () => simulatePoolSeat(app.db, gateway, req.userId!, Id.parse(req.params).id)));

  app.get('/pools/:id/events', { preHandler: requireAuth }, async (req, reply) =>
    streamPool(app.db, req, reply, Id.parse(req.params).id));

  const confirm = (path: string, bucket: string, fn: typeof payMember | typeof confirmSolo) =>
    app.post(path, { preHandler: [requireAuth, rateLimit(bucket, 20)] }, async (req, reply) =>
      run(reply, () => {
        const { id } = Id.parse(req.params);
        const body = ConfirmBody.parse(req.body ?? {});
        const work = () => fn(app.db, gateway, { userId: req.userId!, memberId: id, ...body });
        // Replay only for a client-supplied Idempotency-Key; without one the handler simply runs.
        const header = req.headers['idempotency-key'];
        return header ? withIdempotency<unknown>(`${bucket}:${req.userId}:${id}:${String(header)}`, work) : work();
      }));

  app.post('/collect', { preHandler: [requireAuth, rateLimit('collect', 15)] }, async (req, reply) =>
    run(reply, () => {
      const body = CollectBody.parse(req.body);
      const work = () => collectOrder(app.db, { userId: req.userId!, ...body });
      // Replay only for a client-supplied Idempotency-Key: without one a used code must fail.
      const header = req.headers['idempotency-key'];
      if (!header) return work();
      const digest = createHash('sha256').update(body.code).digest('hex');
      return withIdempotency(`collect:${req.userId}:${body.poolId}:${digest}:${String(header)}`, work);
    }));

  app.get('/drops/active', { preHandler: requireAuth }, async (req) => ({ drop: await activeDrop(app.db, req.userId!) }));

  confirm('/members/:id/pay', 'pool-pay', payMember);
  confirm('/members/:id/solo', 'pool-solo', confirmSolo);

  app.post('/members/:id/decline', { preHandler: requireAuth }, async (req, reply) =>
    run(reply, () => declineSolo(app.db, req.userId!, Id.parse(req.params).id)));
}

const Iso = z.string().datetime();
const ArriveBody = z.object({ arriveAtIso: Iso.optional(), forceLateMin: z.number().int().min(0).max(1440).optional() });
const DeliverBody = z.object({ memberIds: z.array(z.string().min(1)).min(1).max(20).optional(), nowIso: Iso.optional() });
const MissingBody = z.object({ memberId: z.string().min(1) });
const AdvanceBody = z.object({ minutes: z.number().positive().max(525_600).optional(), toIso: Iso.optional() });
const SeedBody = z.object({
  poolId: z.string().min(1).optional(),
  count: z.number().int().min(1).max(6).optional(),
  gate: z.string().trim().min(1).max(40).optional(),
  restaurantId: z.string().min(1).optional(),
  pay: z.boolean().optional(),
});

export function registerAdminRoutes(app: FastifyInstance, gateway: LlmGateway): void {
  const preHandler = [requireAuth, adminGuard];
  // Limits are per user per minute, in memory (per API process).
  const post = (path: string, bucket: string, max: number, fn: (id: () => string, body: unknown, userId: string) => Promise<unknown>) =>
    app.post(path, { preHandler: [...preHandler, rateLimit(bucket, max)] }, async (req, reply) =>
      run(reply, () => fn(() => Id.parse(req.params).id, req.body ?? {}, req.userId!)));

  app.get('/admin/pools', { preHandler }, async (_req, reply) => run(reply, () => listPools(app.db)));
  post('/admin/pools/:id/dispatch', 'admin-pool-dispatch', 60, (id) => dispatch(app.db, id()));
  post('/admin/pools/:id/arrive', 'admin-pool-arrive', 60, (id, body) => arrive(app.db, id(), ArriveBody.parse(body)));
  post('/admin/pools/:id/deliver', 'admin-pool-deliver', 60, (id, body) => deliver(app.db, id(), DeliverBody.parse(body)));
  post('/admin/pools/:id/missing', 'admin-pool-missing', 60, (id, body) => markMissing(app.db, id(), MissingBody.parse(body).memberId));
  post('/admin/time/advance', 'admin-time-advance', 120, (_id, body) => advanceTime(app.db, gateway, AdvanceBody.parse(body)));
  post('/admin/seed/students', 'admin-seed-students', 120, (_id, body, userId) => seedStudents(app.db, gateway, userId, SeedBody.parse(body)));
}
