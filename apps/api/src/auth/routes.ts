import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { deleteUserAccount } from '../db/privacy';
import { ensureEncryptionKey, isMock, webOrigin } from './config';
import { PutBudgetSchema, GetBudgetQuerySchema, computeBudget, putBudget } from './budget';
import { loadUser, rateLimit, registerErrorHandler, requireAuth } from './middleware';
import { completeAuth, consumeState, startAuth } from './oauth';
import { UpdateMeSchema, toMeDto, updateProfile } from './profile';
import { clearSessionCookie, sessionCookie, signSession } from './session';

const wantsJson = (req: FastifyRequest) => (req.headers.accept ?? '').includes('application/json');

export function registerAuthRoutes(app: FastifyInstance): void {
  if (!isMock()) ensureEncryptionKey(); // strict in staging/live: fail at boot
  if (!app.hasRequestDecorator('userId')) app.decorateRequest('userId', null);
  registerErrorHandler(app);

  app.get('/auth/start', { preHandler: rateLimit('auth_start', 30) }, async (req, reply) => {
    const q = z.object({ as: z.string().regex(/^[\w.-]{1,40}$/).optional() }).parse(req.query);
    const { authUrl, mock } = await startAuth({ mockAs: isMock() ? q.as : undefined });
    if (wantsJson(req)) return reply.send({ authUrl, mock });
    return reply.redirect(authUrl, 302);
  });

  app.get('/callback', { preHandler: rateLimit('auth_callback', 30) }, async (req, reply) => {
    const denied = z.object({ error: z.string(), state: z.string().optional() }).safeParse(req.query);
    if (denied.success) {
      consumeState(denied.data.state); // an error callback still ends the attempt: state is single-use
      const reason = /^[\w.-]{1,40}$/.test(denied.data.error) ? denied.data.error : 'unknown';
      return reply.code(400).send({ error: 'OAUTH_DENIED', reason });
    }
    const q = z.object({ code: z.string().min(1), state: z.string().min(1) }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'INVALID_CALLBACK' });
    const pend = consumeState(q.data.state);
    if (!pend) return reply.code(400).send({ error: 'INVALID_OR_EXPIRED_STATE' });

    const userId = await completeAuth(app.db, q.data.code, pend);
    const sessionToken = signSession(userId);
    reply.header('set-cookie', sessionCookie(sessionToken));
    if (wantsJson(req)) {
      const user = toMeDto((await loadUser(app.db, userId))!);
      return reply.send({ user, sessionToken });
    }
    return reply.redirect(`${webOrigin()}/onboard`, 302);
  });

  app.post('/auth/logout', async (_req, reply) => {
    reply.header('set-cookie', clearSessionCookie());
    return reply.send({ ok: true });
  });

  app.get('/me', { preHandler: requireAuth }, async (req) => {
    return { user: toMeDto((await loadUser(app.db, req.userId!))!) };
  });

  app.put('/me', { preHandler: requireAuth }, async (req) => {
    const body = UpdateMeSchema.parse(req.body);
    await updateProfile(app.db, req.userId!, body);
    return { user: toMeDto((await loadUser(app.db, req.userId!))!) };
  });

  app.delete('/me', { preHandler: requireAuth }, async (req, reply) => {
    await deleteUserAccount(req.userId!, app.db);
    reply.header('set-cookie', clearSessionCookie());
    return { deleted: true };
  });

  app.put('/budget', { preHandler: requireAuth }, async (req) => {
    const body = PutBudgetSchema.parse(req.body);
    await putBudget(app.db, req.userId!, body.amountPaise, body.weekStart);
    return computeBudget(app.db, req.userId!, body.weekStart);
  });

  app.get('/budget', { preHandler: requireAuth }, async (req) => {
    const q = GetBudgetQuerySchema.parse(req.query);
    return computeBudget(app.db, req.userId!, q.weekStart);
  });
}
