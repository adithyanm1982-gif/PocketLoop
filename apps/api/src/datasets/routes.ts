/** Public, read-only /catalog/* browsing routes over the v2.0.0 datasets. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { getAllFoodVenues, getDatasetSummary, getDineoutVenues, getDiscountsData, getPoolingConfig, type Row } from './loader';

class BadQuery extends Error {}

function str(query: unknown, name: string): string | undefined {
  const v = (query as Record<string, unknown>)[name];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > 100) throw new BadQuery(name);
  return v.trim() || undefined;
}
function int(query: unknown, name: string, min: number, max: number): number | undefined {
  const v = str(query, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < min || n > max) throw new BadQuery(name);
  return n;
}
function oneOf<T extends string>(query: unknown, name: string, allowed: readonly T[], fallback: T): T {
  const v = str(query, name) ?? fallback;
  if (!(allowed as readonly string[]).includes(v)) throw new BadQuery(name);
  return v as T;
}
const matches = (q: string | undefined, fields: unknown[]): boolean =>
  !q || fields.flat().some((f) => typeof f === 'string' && f.toLowerCase().includes(q.toLowerCase()));

function guard<T>(reply: FastifyReply, build: () => T) {
  try {
    return build();
  } catch (e) {
    if (!(e instanceof BadQuery)) throw e;
    return reply.code(400).send({ error: 'INVALID_QUERY', param: e.message });
  }
}
const page = <T>(rows: T[], limit = 50) => {
  const venues = rows.slice(0, limit);
  return { total: rows.length, count: venues.length, venues };
};

export function registerCatalogRoutes(app: FastifyInstance): void {
  app.get('/catalog/summary', async () => ({ ...getDatasetSummary(), types: ['restaurant', 'cafe', 'all'] }));

  app.get('/catalog/venues', async (req, reply) => guard(reply, () => {
    const type = oneOf(req.query, 'type', ['restaurant', 'cafe', 'all'] as const, 'all');
    const q = str(req.query, 'q');
    const limit = int(req.query, 'limit', 1, 100);
    const fields = oneOf(req.query, 'fields', ['full', 'summary'] as const, 'full');
    const venues = getAllFoodVenues().filter((v) => (type === 'all' || v.kind === type) && matches(q, [v.name, v.area, v.cuisines, v.highlights]));
    if (fields === 'summary') {
      return page(venues.map((v) => {
        const { menu, ...metadata } = v;
        return { ...metadata, menuCount: Array.isArray(menu) ? menu.length : 0 };
      }), limit);
    }
    return page(venues, limit);
  }));

  app.get('/catalog/dineout', async (req, reply) => guard(reply, () => {
    const q = str(req.query, 'q');
    const limit = int(req.query, 'limit', 1, 100);
    return page(getDineoutVenues().filter((v) => matches(q, [v.name, v.address, v.diningType, v.ambienceTags])), limit);
  }));

  app.get('/catalog/deals', async (req, reply) => guard(reply, () => {
    const section = oneOf(req.query, 'section', ['coupons', 'combos', 'templates', 'directory', 'all'] as const, 'all');
    const maxPrice = int(req.query, 'maxPrice', 0, 100000);
    const d = getDiscountsData();
    const pick = (s: typeof section, rows: Row[]) => (section === 'all' || section === s ? rows : []);
    return {
      coupons: pick('coupons', d.coupons),
      studentBudgetCombos: pick('combos', d.studentBudgetCombos).filter((c) => maxPrice === undefined || Number(c.priceINR) <= maxPrice),
      weeklyBudgetTemplates: pick('templates', d.weeklyBudgetTemplates),
      venueDirectory: pick('directory', d.venueDirectory),
    };
  }));

  app.get('/catalog/pooling', async (req, reply) => guard(reply, () => {
    const cluster = str(req.query, 'cluster');
    const p = getPoolingConfig();
    const only = (rows: Row[]) => rows.filter((r) => !cluster || r.clusterId === cluster);
    return { restaurantClusters: only(p.restaurantClusters), activePoolTemplates: only(p.activePoolTemplates) };
  }));
}
