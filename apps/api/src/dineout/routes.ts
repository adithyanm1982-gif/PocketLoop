import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PaiseSchema } from '@pocketloop/shared';
import { rateLimit, requireAuth, requireVerifiedCrewUser, withIdempotency } from '../auth/middleware';
import { PoolError } from '../pools/errors';
import { approveCrewCoins, createCrew, getCrewSummary, joinCrewByCode, listUserCrews } from './crews';
import { markBookingCancelled, settleBookingBill } from './redemptions';
import { bookDineoutTable, getDineoutSlots, searchDineout, type DineoutGateway } from './service';

const Id = z.object({ id: z.string().min(1).max(64) });
const CreateBody = z.object({ name: z.string().trim().min(1).max(50) });
const JoinBody = z.object({ inviteCode: z.string().trim().length(6) });
const CoinsBody = z.object({ coins: z.number().int().min(0).max(1_000_000) });
const SettleBody = z.object({ billPaise: PaiseSchema });
const Geo = { latitude: z.coerce.number().min(-90).max(90), longitude: z.coerce.number().min(-180).max(180) };
const SearchQuery = z.object({ ...Geo, query: z.string().trim().max(80).optional() });
const SlotsQuery = z.object({ ...Geo, restaurantId: z.string().min(1).max(64), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), guestCount: z.coerce.number().int().min(1).max(20).optional() });

async function run<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof PoolError) return reply.code(e.status).send({ error: e.code, ...e.extra });
    throw e; // Zod and Swiggy errors go to the global handler
  }
}

/** Replay only for a client-supplied Idempotency-Key; without one the handler simply runs. */
function idem<T>(req: FastifyRequest, scope: string, work: () => Promise<T>): Promise<T> {
  const header = req.headers['idempotency-key'];
  return header ? withIdempotency(`${scope}:${req.userId}:${String(header)}`, work) : work();
}

export function registerDineoutRoutes(app: FastifyInstance, gateway: DineoutGateway): void {
  const crewGuard = requireVerifiedCrewUser;

  app.post('/crews', { preHandler: [crewGuard, rateLimit('crews', 20)] }, async (req, reply) =>
    run(reply, () => createCrew(app.db, req.userId!, CreateBody.parse(req.body).name)));
  app.post('/crews/join', { preHandler: [crewGuard, rateLimit('crews', 20)] }, async (req, reply) =>
    run(reply, () => joinCrewByCode(app.db, req.userId!, JoinBody.parse(req.body).inviteCode)));
  app.get('/crews', { preHandler: crewGuard }, async (req, reply) =>
    run(reply, () => listUserCrews(app.db, req.userId!)));
  app.get('/crews/:id', { preHandler: crewGuard }, async (req, reply) =>
    run(reply, () => getCrewSummary(app.db, req.userId!, Id.parse(req.params).id)));
  app.post('/crews/:id/coins', { preHandler: crewGuard }, async (req, reply) =>
    run(reply, () => {
      const { id } = Id.parse(req.params);
      const { coins } = CoinsBody.parse(req.body);
      return idem(req, `crew-coins:${id}`, () => approveCrewCoins(app.db, req.userId!, id, coins));
    }));

  app.get('/dineout/search', { preHandler: [requireAuth, rateLimit('dineout-read', 30)] }, async (req, reply) =>
    run(reply, () => searchDineout(gateway, req.userId!, SearchQuery.parse(req.query))));
  app.get('/dineout/slots', { preHandler: [requireAuth, rateLimit('dineout-read', 30)] }, async (req, reply) =>
    run(reply, () => getDineoutSlots(gateway, req.userId!, SlotsQuery.parse(req.query))));

  app.post('/dineout/book', { preHandler: [crewGuard, rateLimit('dineout-book', 10)] }, async (req, reply) =>
    run(reply, () => idem(req, 'dineout-book', () => bookDineoutTable(app.db, gateway, req.userId!, req.body))));
  app.post('/dineout/bookings/:id/settle', { preHandler: crewGuard }, async (req, reply) =>
    run(reply, () => {
      const { id } = Id.parse(req.params);
      const { billPaise } = SettleBody.parse(req.body);
      return idem(req, `dineout-settle:${id}`, () => settleBookingBill(app.db, req.userId!, id, billPaise));
    }));
  app.post('/dineout/bookings/:id/cancel', { preHandler: crewGuard }, async (req, reply) =>
    run(reply, () => {
      const { id } = Id.parse(req.params);
      return idem(req, `dineout-cancel:${id}`, () => markBookingCancelled(app.db, req.userId!, id));
    }));
}
