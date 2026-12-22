import Fastify from 'fastify';
import { nowIso } from '@pocketloop/shared';
import { registerAgentRoutes } from '../agent/routes';
import type { MealAssistantLLM } from '../agent/llm';
import { resetIdempotency, resetRateLimits } from '../auth/middleware';
import { registerAuthRoutes } from '../auth/routes';
import { registerWalletRoutes } from '../coins/routes';
import { createDb, type Db } from '../db/client';
import { migrate } from '../db/schema';
import { registerDineoutRoutes } from '../dineout/routes';
import { createSwiggyGateway, registerToolRoutes } from '../mcp';
import { resetClock } from '../pools/clock';
import { registerPodRoutes } from '../pod/routes';
import { registerAdminPodRoutes } from '../pod/admin-routes';
import { registerShopRoutes } from '../pod/shop-routes';
import { registerAdminRoutes, registerPoolRoutes } from '../pools/routes';

process.env.NODE_ENV = 'test';
process.env.SWIGGY_MODE = 'mock';
process.env.ALLOW_REAL_ORDERS = 'false';
process.env.ALLOW_REAL_BOOKINGS = 'false';

export type J = Record<string, any>;
export const RID = 'rst_gate1_tiffins';
export const DOSA = [{ itemId: 'itm_g1_002', name: 'Plain Dosa', quantity: 1, pricePaise: 6000 }];

export async function world(users = 0, llm?: MealAssistantLLM) {
  resetClock(); resetRateLimits(); resetIdempotency();
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  for (let i = 1; i <= users; i++) await addUser(db, `u${i}`);
  const gw = createSwiggyGateway({ db });
  const app = Fastify();
  app.decorate('db', db);
  registerAuthRoutes(app);
  registerAgentRoutes(app, gw, llm);
  registerToolRoutes(app, gw);
  registerPoolRoutes(app, gw);
  registerWalletRoutes(app);
  registerPodRoutes(app);
  registerShopRoutes(app);
  registerAdminPodRoutes(app);
  registerDineoutRoutes(app, gw);
  registerAdminRoutes(app, gw);
  await app.ready();
  const http = async (method: 'GET' | 'POST' | 'PUT', url: string, user: string, body?: J) => {
    const r = await app.inject({ method, url, headers: { 'x-test-user-id': user }, ...(body ? { payload: body } : {}) });
    return { status: r.statusCode, body: r.json() as J, raw: r.body };
  };
  const close = async () => { await app.close(); await db.close(); };
  return { db, gw, app, http, close };
}

export const addUser = (db: Db, id: string) =>
  db.run('INSERT INTO users (id, swiggy_ref_hash, verified_at, gate, pool_consent, crew_consent) VALUES (?, ?, ?, ?, 1, 1)', [id, `h_${id}`, nowIso(), 'Main Gate']);

export const rows = async (db: Db, sql: string, params: string[] = []) => (await db.query(sql, params)) as J[];
