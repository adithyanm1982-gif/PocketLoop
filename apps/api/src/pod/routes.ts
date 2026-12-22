import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AttachPoolBodySchema, PodOrderCreateBodySchema, PodOrderStateSchema } from '@pocketloop/shared';
import { rateLimit, requireAuth, withIdempotency } from '../auth/middleware';
import { PoolError } from '../pools/errors';
import { InsufficientStockError, PodNotFoundError, PodPausedError } from './service';
import { getInstamartStatus } from '../mcp/instamart';
import { closeAllPodStreams, streamPodOrder } from './sse';
import {
  attachPodOrderToPool, cancelPodOrder, confirmPodOrderStandalone, createPodOrder, getOwnedPodOrderView, listOwnedPodOrderViews, listPods, payPodOrder, podCatalog,
} from './service';

const Id = z.object({ id: z.string().min(1).max(64) });
const GateQuery = z.object({ gate: z.string().max(60).optional() });
const ListOrdersQuery = z.object({
  state: PodOrderStateSchema.optional(),
  pool_id: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

/** Same contract as pools/routes.ts: business errors -> { error: CODE, ...extra }; Zod/unknown errors go to the global handler. */
async function run<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof PoolError) return reply.code(e.status).send({ error: e.code, ...e.extra });
    if (e instanceof InsufficientStockError) return reply.code(409).send({ error: 'INSUFFICIENT_STOCK', deficits: e.deficits });
    if (e instanceof PodPausedError) return reply.code(409).send({ error: 'POD_PAUSED' });
    if (e instanceof PodNotFoundError) return reply.code(404).send({ error: 'POD_NOT_FOUND' });
    throw e;
  }
}

export function registerPodRoutes(app: FastifyInstance): void {
  app.addHook('preClose', async () => closeAllPodStreams());

  app.get('/pods', async (req) => listPods(app.db, GateQuery.parse(req.query).gate));

  // Read-only Instamart probe status: config + last discovery only, no network, no auth, order tools never allowed.
  app.get('/pods/instamart/status', async () => getInstamartStatus());

  app.get('/pods/:id/catalog', async (req, reply) => run(reply, () => podCatalog(app.db, Id.parse(req.params).id)));

  app.post('/pod-orders', { preHandler: [requireAuth, rateLimit('pod-order', 30)] }, async (req, reply) =>
    run(reply, async () => {
      const body = PodOrderCreateBodySchema.parse(req.body);
      return reply.code(201).send(await createPodOrder(app.db, req.userId!, body));
    }));

  app.get('/pod-orders', { preHandler: requireAuth }, async (req, reply) =>
    run(reply, async () => {
      const q = ListOrdersQuery.parse(req.query ?? {});
      return { orders: await listOwnedPodOrderViews(app.db, req.userId!, { state: q.state, poolId: q.pool_id, limit: q.limit }), simulated: true as const };
    }));

  app.get('/pod-orders/:id', { preHandler: requireAuth }, async (req, reply) =>
    run(reply, () => getOwnedPodOrderView(app.db, Id.parse(req.params).id, req.userId!)));

  // Replay only for a client-supplied Idempotency-Key; without one, a repeat on an already-PAID order returns the current state (pickupCode null).
  const idempotent = <T>(bucket: string, userId: string, id: string, header: unknown, extra: string, work: () => Promise<T>) =>
    header ? withIdempotency<T>(`${bucket}:${userId}:${id}:${extra}:${String(header)}`, work) : work();

  app.post('/pod-orders/:id/pay', { preHandler: [requireAuth, rateLimit('pod-pay', 30)] }, async (req, reply) =>
    run(reply, () => {
      const { id } = Id.parse(req.params);
      return idempotent('podpay', req.userId!, id, req.headers['idempotency-key'], '', () => payPodOrder(app.db, req.userId!, id));
    }));

  app.post('/pod-orders/:id/cancel', { preHandler: [requireAuth, rateLimit('pod-cancel', 30)] }, async (req, reply) =>
    run(reply, () => cancelPodOrder(app.db, req.userId!, Id.parse(req.params).id)));

  app.post('/pod-orders/:id/attach-pool', { preHandler: [requireAuth, rateLimit('pod-attach', 30)] }, async (req, reply) =>
    run(reply, () => {
      const { id } = Id.parse(req.params);
      const body = AttachPoolBodySchema.parse(req.body);
      return idempotent('podattach', req.userId!, id, req.headers['idempotency-key'], JSON.stringify(body), () => attachPodOrderToPool(app.db, req.userId!, id, body));
    }));

  app.post('/pod-orders/:id/standalone', { preHandler: [requireAuth, rateLimit('pod-standalone', 30)] }, async (req, reply) =>
    run(reply, () => confirmPodOrderStandalone(app.db, req.userId!, Id.parse(req.params).id)));

  app.get('/pod-orders/:id/events', { preHandler: requireAuth }, async (req, reply) =>
    streamPodOrder(app.db, req, reply, Id.parse(req.params).id));
}
