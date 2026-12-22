import type { FastifyInstance } from 'fastify';
import type { Queryable } from '../db/client';
import { createDbTokenProvider } from './token-store';
import { createInstamartGateway, instamartConfig, type InstamartGateway } from './instamart';

export type ClosableInstamart = InstamartGateway & { close(): Promise<void> };

declare module 'fastify' {
  interface FastifyInstance { instamart: ClosableInstamart | null }
}

/**
 * 14C: optional read-only Instamart client. Created ONLY when SWIGGY_MODE !== 'mock' AND SWIGGY_INSTAMART_URL is set; otherwise
 * decorates `instamart` as null (no client, no network, no startup error). MCP sessions open lazily per user on first call, never at boot,
 * and are closed by the app's onClose hook (SIGTERM -> app.close()).
 */
export function wireInstamart(app: FastifyInstance, db: Queryable, env: NodeJS.ProcessEnv = process.env): ClosableInstamart | null {
  const cfg = instamartConfig(env);
  const tokens = createDbTokenProvider(db);
  const gw = cfg.enabled && cfg.url ? createInstamartGateway({ url: cfg.url, tokenProvider: (userId) => tokens(userId, 'food') }) : null;
  app.decorate('instamart', gw);
  if (gw) app.addHook('onClose', () => gw.close());
  return gw;
}
