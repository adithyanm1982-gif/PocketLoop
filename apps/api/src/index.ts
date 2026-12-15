import './config'; // MUST stay first: loads apps/api/.env and the root .env before anything reads process.env
import Fastify from 'fastify';
import { getDb } from './db/client';
import { migrate } from './db/schema';
import { createSwiggyGateway, registerToolRoutes } from './mcp';
import { registerAuthRoutes } from './auth/routes';
import { registerAgentRoutes } from './agent/routes';
import { registerAdminRoutes, registerPoolRoutes } from './pools/routes';
import { registerWalletRoutes } from './coins/routes';
import { registerDineoutRoutes } from './dineout/routes';
import { registerCors } from './cors';
import { startScheduler, stopScheduler } from './jobs/scheduler';

export async function buildServer() {
  const db = await getDb();
  await migrate(db);

  const app = Fastify({ logger: true });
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

  app.get('/health', async () => ({ ok: true, mode: process.env.SWIGGY_MODE ?? 'mock' }));
  registerAuthRoutes(app);
  registerAgentRoutes(app, swiggy);
  registerToolRoutes(app, swiggy);
  registerPoolRoutes(app, swiggy);
  registerWalletRoutes(app);
  registerDineoutRoutes(app, swiggy);
  registerAdminRoutes(app, swiggy);
  startScheduler(db, swiggy, (e) => app.log.error(e));
  return app;
}

async function main() {
  const app = await buildServer();
  const port = Number(process.env.PORT ?? 4000);
  await app.listen({ port, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
