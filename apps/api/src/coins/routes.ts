import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth/middleware';
import { simNow } from '../pools/clock';
import { computeWallet } from './ledger';

export function registerWalletRoutes(app: FastifyInstance): void {
  app.get('/wallet', { preHandler: requireAuth }, async (req) => computeWallet(app.db, req.userId!, simNow().toISOString()));
}
