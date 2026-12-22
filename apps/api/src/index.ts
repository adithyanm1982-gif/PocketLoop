import './config'; // MUST stay first: loads apps/api/.env and the root .env before anything reads process.env
import Fastify from 'fastify';
import { isMock } from './auth/config';
import { getDb } from './db/client';
import { migrate } from './db/schema';
import { createSwiggyGateway, registerToolRoutes } from './mcp';
import { wireInstamart } from './mcp/instamart-wire';
import { registerAuthRoutes } from './auth/routes';
import { registerAgentRoutes } from './agent/routes';
import { registerAdminRoutes, registerPoolRoutes } from './pools/routes';
import { registerWalletRoutes } from './coins/routes';
import { registerPodRoutes } from './pod/routes';
import { registerAdminPodRoutes } from './pod/admin-routes';
import { registerShopRoutes } from './pod/shop-routes';
import { registerDineoutRoutes } from './dineout/routes';
import { registerCatalogRoutes } from './datasets/routes';
import { registerCors } from './cors';
import { startScheduler, stopScheduler } from './jobs/scheduler';
import { seedPods } from './pod/seed';

export async function buildServer() {
  const db = await getDb();
  await migrate(db);

  const app = Fastify({ logger: true });
  // Idempotent Essentials pod catalog (ON CONFLICT DO NOTHING + ref_key-guarded stock moves): fresh local/Render DBs are never empty. Never blocks boot.
  try {
    const r = await seedPods(db);
    app.log.info(r, 'essentials pods seeded (idempotent; moves=0 means already seeded)');
  } catch (e) {
    app.log.error({ err: e }, 'essentials pod auto-seed failed; continuing boot (POST /admin/pods/seed can retry)');
  }
  app.decorate('db', db);
  registerCors(app);

  const swiggy = createSwiggyGateway({ db, log: (msg, extra) => app.log.info(extra ?? {}, msg) });
  app.decorate('swiggy', swiggy);
  await swiggy.init(); // tools/list probe in staging/live; no-op in mock
  app.addHook('onClose', async () => {
    await stopScheduler(); // let an in-flight tick finish before the DB closes
    await swiggy.close();
    await db.close();
  });

  wireInstamart(app, db); // 14C: no-op (instamart = null) in mock mode or without SWIGGY_INSTAMART_URL; closed on shutdown otherwise

  app.get('/health', async () => ({ ok: true, mode: process.env.SWIGGY_MODE ?? 'mock', db: db.driver })); // no auth; Render healthCheckPath
  registerAuthRoutes(app);
  registerAgentRoutes(app, swiggy);
  registerToolRoutes(app, swiggy);
  registerPoolRoutes(app, swiggy);
  registerWalletRoutes(app);
  registerPodRoutes(app);
  registerShopRoutes(app);
  registerAdminPodRoutes(app);
  registerDineoutRoutes(app, swiggy);
  registerCatalogRoutes(app);
  registerAdminRoutes(app, swiggy);
  startScheduler(db, swiggy, (e) => app.log.error(e));
  return app;
}

async function main() {
  // Startup only (never from buildServer, which tests use).
  if (isMock() && process.env.NODE_ENV !== 'production' && process.env.NODE_TEST_CONTEXT === undefined) {
    console.warn('[PocketLoop] WARNING: mock mode without NODE_ENV=production. The x-test-user-id header and mock auth BYPASS real authentication. Set NODE_ENV=production in any deployed environment.');
  }
  const app = await buildServer();
  const port = Number(process.env.PORT ?? 4000);
  await app.listen({ port, host: '0.0.0.0' });
  // Render sends SIGTERM on deploy/scale-down: close() runs the onClose hooks (scheduler timers, MCP sessions, DB pool) and SSE preClose.
  let closing = false;
  const shutdown = (sig: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ sig }, 'shutting down');
    app.close().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
