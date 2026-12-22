/**
 * Phase 7A - shop-side pick/pack endpoints for Essentials Pod orders. SIMULATED: no payment, no Swiggy/Instamart call.
 *   GET  /shop/orders?pod_id=&state=     queue (default PAID, PICKING, PACKED)
 *   POST /shop/orders/:id/scan           one unit per scan; PAID -> PICKING on first valid scan, -> PACKED when every unit is scanned
 *   POST /shop/orders/:id/packed         manual PICKING -> PACKED (409 ITEMS_REMAINING unless fully scanned)
 *   POST /shop/stock/receive             (7B) RECEIVE moves, capped at avg_daily_demand x POD_STOCK_COVER_DAYS
 *   GET  /shop/audits?pod_id=&limit=     (14B) audit history, newest first
 *   POST /shop/audit                     (7B) count -> AUDIT_ADJUST moves + pod_audits row; two consecutive >5% audits PAUSE the pod
 * There is no pod_skus.on_hand column: on_hand = SUM(pod_stock_moves.qty) (append-only ledger), so both endpoints only append moves.
 * Auth (14C): shopStaffGuard = signed-in user AND (x-shop-staff-token matching SHOP_STAFF_TOKEN, or the demo-admin guard: mock / explicit opt-in, never production).
 * pickup_code_hash is never selected, so it cannot leak.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AuditBodySchema, POD_STOCK_COVER_DAYS, PodOrderStateSchema, ReceiveStockBodySchema, SHRINK_ALLOWANCE_PCT, SHRINK_PAUSE_PCT, nowIso,
  type PodOrderState,
} from '@pocketloop/shared';
import { rateLimit, requireAuth, withIdempotency } from '../auth/middleware';
import type { Db, Queryable } from '../db/client';
import { PoolError } from '../pools/errors';
import { adminGuard } from '../pools/admin';
import { publishPodOrder } from './events';
import { getPodOnHandBySku, lockPodRow, PodNotFoundError, recordStockMove } from './repo';
import { FULFILMENT_MODEL } from './model';
import { LOW_STOCK_MAX } from './service';

const Id = z.object({ id: z.string().min(1).max(64) });
const DEFAULT_QUEUE: PodOrderState[] = ['PAID', 'PICKING', 'PACKED'];
const QUEUE_LIMIT = 200;

const Query = z.object({
  pod_id: z.string().min(1).max(64).optional(),
  state: z.string().max(120).optional(), // single state or comma list, e.g. "PAID,PICKING"
});

/**
 * Shop scan body. The shared ScanBodySchema ({ order_id, pickup_code }) is the student pickup-code hand-over contract and has no SKU,
 * so it is left untouched; an item scan sends the SKU (barcode == sku id in the pilot) as `sku_id`, or `code` as an alias. Exactly one.
 */
export const ShopScanBodySchema = z.object({
  sku_id: z.string().min(1).max(64).optional(),
  code: z.string().min(1).max(64).optional(),
}).strict().refine((b) => (b.sku_id === undefined) !== (b.code === undefined), { message: 'send exactly one of sku_id or code' });

/** Rejected scans: pino warn + bounded in-memory ring (no new table, TABLE_NAMES / POD_TABLE_NAMES untouched). */
export interface RejectedScan { at: string; order_id: string; sku_id: string; reason: 'UNKNOWN_ITEM' | 'ALREADY_SCANNED' | 'INVALID_STATE'; state?: string }
const REJECTED_MAX = 200;
const rejected: RejectedScan[] = [];
export const recentRejectedScans = (): readonly RejectedScan[] => rejected;
export const resetRejectedScans = (): void => { rejected.length = 0; };
function logRejected(app: FastifyInstance, r: RejectedScan): void {
  rejected.push(r);
  if (rejected.length > REJECTED_MAX) rejected.shift();
  app.log.warn(r, 'shop scan rejected');
}

interface OrderRow {
  id: string; pod_id: string; pool_id: string | null; total_paise: number | string; state: PodOrderState;
  created_at: string; picking_at: string | null; packed_at: string | null; [k: string]: unknown;
}
const ORDER_COLS = 'id, pod_id, pool_id, total_paise, state, created_at, picking_at, packed_at'; // deliberately no pickup_code_hash
const notFound = () => new PoolError('POD_ORDER_NOT_FOUND', 404);

interface ItemRow { order_id: string; sku_id: string; name: string; qty: number | string; price_paise: number | string; scanned: number | string; [k: string]: unknown }

async function itemsFor(db: Queryable, orderIds: string[]): Promise<Map<string, ItemRow[]>> {
  const out = new Map<string, ItemRow[]>();
  if (!orderIds.length) return out;
  const rows = await db.query<ItemRow>(
    `SELECT i.order_id, i.sku_id, s.name, i.qty, i.price_paise,
            (SELECT COUNT(*) FROM pod_order_scans c WHERE c.order_id = i.order_id AND c.sku_id = i.sku_id) AS scanned
       FROM pod_order_items i JOIN pod_skus s ON s.id = i.sku_id
      WHERE i.order_id IN (${orderIds.map(() => '?').join(', ')}) ORDER BY i.order_id, i.sku_id`, orderIds);
  for (const r of rows) (out.get(r.order_id) ?? out.set(r.order_id, []).get(r.order_id)!).push(r);
  return out;
}

function shopView(o: OrderRow, items: ItemRow[]) {
  const lines = items.map((i) => ({ sku_id: i.sku_id, name: i.name, qty: Number(i.qty), price_paise: Number(i.price_paise), scanned: Number(i.scanned) }));
  return {
    id: o.id, pod_id: o.pod_id, pool_id: o.pool_id, total_paise: Number(o.total_paise), state: o.state,
    created_at: o.created_at, picking_at: o.picking_at, packed_at: o.packed_at,
    items: lines,
    scanned_units: lines.reduce((a, l) => a + l.scanned, 0),
    total_units: lines.reduce((a, l) => a + l.qty, 0),
    fulfilment: FULFILMENT_MODEL,
    simulated: true as const,
  };
}

async function loadView(db: Queryable, orderId: string) {
  const o = (await db.query<OrderRow>(`SELECT ${ORDER_COLS} FROM pod_orders WHERE id = ?`, [orderId]))[0];
  if (!o) throw notFound();
  return shopView(o, (await itemsFor(db, [orderId])).get(orderId) ?? []);
}

export async function listShopOrders(db: Queryable, q: { podId?: string; states?: PodOrderState[] }) {
  const states = q.states?.length ? q.states : DEFAULT_QUEUE;
  const params: string[] = [...states];
  let sql = `SELECT ${ORDER_COLS} FROM pod_orders WHERE state IN (${states.map(() => '?').join(', ')})`;
  if (q.podId) { sql += ' AND pod_id = ?'; params.push(q.podId); }
  sql += ` ORDER BY created_at, id LIMIT ${QUEUE_LIMIT}`;
  const orders = await db.query<OrderRow>(sql, params);
  const items = await itemsFor(db, orders.map((o) => o.id));
  return { orders: orders.map((o) => shopView(o, items.get(o.id) ?? [])), simulated: true as const };
}

export class ScanRejected extends PoolError {
  constructor(code: 'UNKNOWN_ITEM' | 'ALREADY_SCANNED' | 'INVALID_STATE', status: number, public readonly reject: Omit<RejectedScan, 'at'>, extra?: Record<string, unknown>) {
    super(code, status, extra);
  }
}

/** One scan = one unit. Everything (count check, scan row, state moves) is one transaction, so a rejected scan writes nothing. */
export async function scanShopOrder(db: Db, orderId: string, skuId: string) {
  const result = await db.transaction(async (tx) => {
    const o = (await tx.query<OrderRow>(`SELECT ${ORDER_COLS} FROM pod_orders WHERE id = ?`, [orderId]))[0];
    if (!o) throw notFound();
    if (o.state !== 'PAID' && o.state !== 'PICKING') {
      throw new ScanRejected('INVALID_STATE', 409, { order_id: orderId, sku_id: skuId, reason: 'INVALID_STATE', state: o.state }, { state: o.state });
    }
    const item = (await tx.query<{ qty: number | string }>('SELECT qty FROM pod_order_items WHERE order_id = ? AND sku_id = ?', [orderId, skuId]))[0];
    if (!item) throw new ScanRejected('UNKNOWN_ITEM', 400, { order_id: orderId, sku_id: skuId, reason: 'UNKNOWN_ITEM' }, { sku_id: skuId });
    const qty = Number(item.qty);
    const have = Number((await tx.query<{ c: number | string }>('SELECT COUNT(*) AS c FROM pod_order_scans WHERE order_id = ? AND sku_id = ?', [orderId, skuId]))[0]!.c);
    if (have >= qty) throw new ScanRejected('ALREADY_SCANNED', 400, { order_id: orderId, sku_id: skuId, reason: 'ALREADY_SCANNED' }, { sku_id: skuId, qty, scanned: have });

    const now = nowIso();
    // PK (order_id, sku_id, unit_no) also stops two concurrent scans from claiming the same unit on PostgreSQL.
    await tx.run('INSERT INTO pod_order_scans (order_id, sku_id, unit_no, scanned_at) VALUES (?, ?, ?, ?)', [orderId, skuId, have + 1, now]);

    if (o.state === 'PAID') {
      const r = await tx.run("UPDATE pod_orders SET state = 'PICKING', picking_at = ? WHERE id = ? AND state = 'PAID'", [now, orderId]);
      if (!r.changes) { // lost a race (e.g. student cancelled): roll the scan back
        const cur = (await tx.query<{ state: string }>('SELECT state FROM pod_orders WHERE id = ?', [orderId]))[0]?.state ?? 'UNKNOWN';
        throw new ScanRejected('INVALID_STATE', 409, { order_id: orderId, sku_id: skuId, reason: 'INVALID_STATE', state: cur }, { state: cur });
      }
    }
    const view = await loadView(tx, orderId);
    if (view.scanned_units >= view.total_units) {
      await tx.run("UPDATE pod_orders SET state = 'PACKED', packed_at = ? WHERE id = ? AND state = 'PICKING'", [now, orderId]);
    }
    return { sku_id: skuId, scanned: have + 1, qty };
  });
  publishPodOrder(orderId);
  return { scan: result, order: await loadView(db, orderId), simulated: true as const };
}

/** Manual PICKING -> PACKED. Already PACKED = idempotent no-op (replayed: true, no second SSE). */
export async function markShopOrderPacked(db: Db, orderId: string) {
  const o = (await db.query<OrderRow>(`SELECT ${ORDER_COLS} FROM pod_orders WHERE id = ?`, [orderId]))[0];
  if (!o) throw notFound();
  if (o.state === 'PACKED') return { order: await loadView(db, orderId), replayed: true as const, simulated: true as const };
  if (o.state !== 'PICKING') throw new PoolError('INVALID_STATE', 409, { state: o.state });

  const view = await loadView(db, orderId);
  const remaining = view.items.filter((i) => i.scanned < i.qty).map((i) => ({ sku_id: i.sku_id, remaining: i.qty - i.scanned }));
  if (remaining.length) throw new PoolError('ITEMS_REMAINING', 409, { remaining });

  const r = await db.run("UPDATE pod_orders SET state = 'PACKED', packed_at = ? WHERE id = ? AND state = 'PICKING'", [nowIso(), orderId]);
  if (!r.changes) { // concurrent pack already happened
    const cur = (await loadView(db, orderId));
    if (cur.state === 'PACKED') return { order: cur, replayed: true as const, simulated: true as const };
    throw new PoolError('INVALID_STATE', 409, { state: cur.state });
  }
  publishPodOrder(orderId);
  return { order: await loadView(db, orderId), replayed: false as const, simulated: true as const };
}

/* ------------------------------ 7B: stock receive ------------------------------ */

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
interface SkuRow { id: string; name: string; avg_daily_demand: number | string; [k: string]: unknown }
const lowStock = (q: number) => q > 0 && q <= LOW_STOCK_MAX;
const skuMap = async (tx: Queryable, ids: string[]) =>
  new Map((await tx.query<SkuRow>(`SELECT id, name, avg_daily_demand FROM pod_skus WHERE id IN (${ids.map(() => '?').join(', ')})`, ids)).map((r) => [r.id, r]));

/**
 * All-or-nothing. cap per SKU: max_allowed = avg_daily_demand x POD_STOCK_COVER_DAYS (3); rejected when on_hand + qty > max_allowed.
 * avg_daily_demand is the pilot's only demand figure (no sales history table), so it is the "history". Duplicate SKU lines are summed.
 * With an Idempotency-Key, each RECEIVE move gets ref_key shoprecv:<pod>:<key>:<sku>, so a replay is a no-op even across restarts
 * (and is not re-checked against the cap). Without a key every call appends fresh moves.
 */
export async function receiveShopStock(db: Db, log: Log, body: z.infer<typeof ReceiveStockBodySchema>, idemKey?: string) {
  const wanted = new Map<string, number>();
  for (const l of body.items) wanted.set(l.sku_id, (wanted.get(l.sku_id) ?? 0) + l.qty);
  const ids = [...wanted.keys()];
  const out = await db.transaction(async (tx) => {
    await lockPodRow(tx, db.driver, body.pod_id); // receiving into a PAUSED pod is allowed
    const skus = await skuMap(tx, ids);
    const unknown = ids.filter((i) => !skus.has(i));
    if (unknown.length) throw new PoolError('UNKNOWN_SKU', 400, { skuIds: unknown });
    const onHand = await getPodOnHandBySku(tx, body.pod_id, ids);
    const refOf = (sku: string) => (idemKey ? `shoprecv:${body.pod_id}:${idemKey}:${sku}` : `shoprecv:${body.pod_id}:${randomUUID()}:${sku}`);

    const over: { sku_id: string; on_hand: number; requested: number; max_allowed: number }[] = [];
    const plan: { id: string; qty: number; max: number; replay: boolean }[] = [];
    for (const [id, qty] of wanted) {
      const max = Number(skus.get(id)!.avg_daily_demand) * POD_STOCK_COVER_DAYS;
      const replay = !!idemKey && (await tx.query('SELECT 1 FROM pod_stock_moves WHERE ref_key = ?', [refOf(id)])).length > 0;
      if (!replay && onHand.get(id)! + qty > max) over.push({ sku_id: id, on_hand: onHand.get(id)!, requested: qty, max_allowed: max });
      plan.push({ id, qty, max, replay });
    }
    if (over.length) throw new PoolError('STOCK_COVER_EXCEEDED', 409, { ...over[0]!, items: over }); // rolls back: nothing applied
    for (const p of plan) if (!p.replay) await recordStockMove(tx, { podId: body.pod_id, skuId: p.id, qty: p.qty, kind: 'RECEIVE', refKey: refOf(p.id) });
    const after = await getPodOnHandBySku(tx, body.pod_id, ids);
    return plan.map((p) => ({
      sku: { id: p.id, pod_id: body.pod_id, name: skus.get(p.id)!.name, on_hand: after.get(p.id)!, low_stock: lowStock(after.get(p.id)!) },
      added: p.replay ? 0 : p.qty, max_allowed: p.max, replayed: p.replay,
    }));
  });
  log.info({ pod_id: body.pod_id, received: out.map((o) => ({ sku_id: o.sku.id, added: o.added })) }, 'shop stock received');
  return { pod_id: body.pod_id, items: out, fulfilment: FULFILMENT_MODEL, simulated: true as const };
}

/* ------------------------------ 7B: audit ------------------------------ */

/**
 * Per SKU: expected = ledger on_hand, variance = counted - expected, pct = expected > 0 ? |variance| / expected : (counted > 0 ? 1 : 0).
 * Percent values (pct x 100) are what is returned/stored, matching SHRINK_*_PCT. flagged = pct > 2%; severe = pct > 5%.
 * pod_audits stores one row per request: variance_pct = MAX per-SKU percent, flagged = any SKU flagged (so "previous audit severe" = previous variance_pct > 5).
 * Pause: this audit severe AND the pod's previous audit severe -> pods.status = 'PAUSED'. Reconcile = one AUDIT_ADJUST move per non-zero variance.
 */
export async function auditShopStock(db: Db, log: Log, body: z.infer<typeof AuditBodySchema>) {
  const ids = body.counted.map((c) => c.sku_id);
  if (new Set(ids).size !== ids.length) throw new PoolError('DUPLICATE_SKU', 400);
  const auditId = randomUUID(); const now = nowIso();
  const res = await db.transaction(async (tx) => {
    const pod = await lockPodRow(tx, db.driver, body.pod_id);
    const skus = await skuMap(tx, ids);
    const unknown = ids.filter((i) => !skus.has(i));
    if (unknown.length) throw new PoolError('UNKNOWN_SKU', 400, { skuIds: unknown });
    const onHand = await getPodOnHandBySku(tx, body.pod_id, ids);
    const lines = body.counted.map((c) => {
      const expected = onHand.get(c.sku_id)!; const variance = c.qty - expected;
      const pct = (expected > 0 ? Math.abs(variance) / expected : c.qty > 0 ? 1 : 0) * 100;
      return { sku_id: c.sku_id, expected, counted: c.qty, variance, variance_pct: Math.round(pct * 100) / 100, pct, flagged: pct > SHRINK_ALLOWANCE_PCT };
    });
    const maxPct = Math.max(...lines.map((l) => l.pct));
    const flagged = lines.some((l) => l.flagged); const severe = maxPct > SHRINK_PAUSE_PCT;
    const prev = (await tx.query<{ variance_pct: number | string }>('SELECT variance_pct FROM pod_audits WHERE pod_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', [body.pod_id]))[0];
    const pause = severe && !!prev && Number(prev.variance_pct) > SHRINK_PAUSE_PCT;

    await tx.run('INSERT INTO pod_audits (id, pod_id, counted_json, expected_json, variance_pct, flagged, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [auditId, body.pod_id, JSON.stringify(Object.fromEntries(lines.map((l) => [l.sku_id, l.counted]))),
        JSON.stringify(Object.fromEntries(lines.map((l) => [l.sku_id, l.expected]))), maxPct, flagged ? 1 : 0, now]);
    for (const l of lines) if (l.variance !== 0) await recordStockMove(tx, { podId: body.pod_id, skuId: l.sku_id, qty: l.variance, kind: 'AUDIT_ADJUST', refKey: `audit:${auditId}:${l.sku_id}`, createdAt: now });
    if (pause) await tx.run("UPDATE pods SET status = 'PAUSED' WHERE id = ?", [body.pod_id]);
    return { lines, flagged, pod_paused: pause || pod.status === 'PAUSED' };
  });
  if (res.flagged) log.warn({ pod_id: body.pod_id, audit_id: auditId, flagged: res.lines.filter((l) => l.flagged).map((l) => [l.sku_id, l.variance_pct]) }, 'shop audit flagged');
  if (res.pod_paused) log.warn({ pod_id: body.pod_id, audit_id: auditId }, 'pod paused');
  return {
    audit_id: auditId, pod_id: body.pod_id,
    audits: res.lines.map(({ pct: _p, ...l }) => l),
    flagged: res.flagged, pod_paused: res.pod_paused, fulfilment: FULFILMENT_MODEL, simulated: true as const,
  };
}

/* ------------------------------ 14B: audit history ------------------------------ */

const AlertsQuery = z.object({ pod_id: z.string().min(1).max(64).optional() }).strict();
const AuditsQuery = z.object({
  pod_id: z.string().min(1).max(64).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(100)).default('20'),
}).strict();

function safeCounts(raw: unknown): Record<string, number> {
  try {
    const v = JSON.parse(String(raw));
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, number> = {};
    for (const [k, n] of Object.entries(v)) if (typeof n === 'number' && Number.isFinite(n)) out[k] = n;
    return out;
  } catch { return {}; }
}

export async function listShopAudits(db: Queryable, q: { podId?: string | undefined; limit: number }) {
  const rows = await db.query<{ id: string; pod_id: string; counted_json: string; expected_json: string; variance_pct: number | string; flagged: number | string; created_at: string }>(
    `SELECT id, pod_id, counted_json, expected_json, variance_pct, flagged, created_at FROM pod_audits${q.podId ? ' WHERE pod_id = ?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
    q.podId ? [q.podId, q.limit] : [q.limit]);
  return {
    audits: rows.map((r) => ({
      id: r.id, pod_id: r.pod_id, variance_pct: Number(r.variance_pct), flagged: Number(r.flagged) === 1,
      counted: safeCounts(r.counted_json), expected: safeCounts(r.expected_json), created_at: r.created_at,
    })),
    fulfilment: FULFILMENT_MODEL,
    simulated: true as const,
  };
}

/* ------------------------------ Phase 20: stock alerts ------------------------------ */

/**
 * Read-only low/out-of-stock alerts per pod, from the same ledger and the same LOW_STOCK_MAX the student catalog uses.
 * level OUT = on_hand 0; LOW = 1..LOW_STOCK_MAX. suggested_receive_qty = room under the cover cap (avg_daily_demand x POD_STOCK_COVER_DAYS), i.e. what
 * POST /shop/stock/receive would currently accept. A PAUSED pod is still reported (receiving into it is allowed). Writes nothing.
 */
export async function listStockAlerts(db: Queryable, podId?: string) {
  const pods = await db.query<{ id: string; name: string; gate: string; status: string }>(
    `SELECT id, name, gate, status FROM pods${podId ? ' WHERE id = ?' : ''} ORDER BY id`, podId ? [podId] : []);
  if (podId && !pods.length) throw new PodNotFoundError(podId);
  const skus = await db.query<{ id: string; name: string; avg_daily_demand: number | string }>('SELECT id, name, avg_daily_demand FROM pod_skus ORDER BY id');
  const out = [];
  for (const p of pods) {
    const onHand = await getPodOnHandBySku(db, p.id);
    const alerts = skus.flatMap((s) => {
      const qty = onHand.get(s.id) ?? 0;
      if (qty > LOW_STOCK_MAX) return [];
      const max = Number(s.avg_daily_demand) * POD_STOCK_COVER_DAYS;
      return [{ sku_id: s.id, name: s.name, on_hand: qty, level: qty <= 0 ? ('OUT' as const) : ('LOW' as const), max_allowed: max, suggested_receive_qty: Math.max(0, max - qty) }];
    });
    out.push({ pod_id: p.id, pod_name: p.name, gate: p.gate, pod_status: p.status, low_stock_max: LOW_STOCK_MAX, alerts, alert_count: alerts.length });
  }
  return { pods: out, fulfilment: FULFILMENT_MODEL, simulated: true as const };
}

/* ------------------------------ 14C: shop staff guard ------------------------------ */

const sha = (v: string) => createHash('sha256').update(v).digest();
/** Constant-time compare (both sides hashed to 32 bytes, so length never leaks). An unset/empty SHOP_STAFF_TOKEN never matches. */
export function shopStaffTokenValid(header: unknown, secret: string | undefined = process.env.SHOP_STAFF_TOKEN): boolean {
  if (!secret || typeof header !== 'string' || !header) return false;
  return timingSafeEqual(sha(header), sha(secret));
}

/**
 * /shop/* guard: signed-in user, then EITHER a valid x-shop-staff-token (== SHOP_STAFF_TOKEN, works in production) OR the existing adminGuard
 * (mock / ALLOW_DEMO_ADMIN + x-admin-demo, never production). Without SHOP_STAFF_TOKEN, production stays 403 ADMIN_ONLY. /admin/* keeps adminGuard only.
 */
export async function shopStaffGuard(req: FastifyRequest, reply: FastifyReply) {
  await requireAuth(req, reply);
  if (reply.sent) return;
  if (shopStaffTokenValid(req.headers['x-shop-staff-token'])) return;
  return adminGuard(req, reply);
}

/* ------------------------------ routes ------------------------------ */

export function registerShopRoutes(app: FastifyInstance): void {
  const run = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ScanRejected) logRejected(app, { at: nowIso(), ...e.reject });
      if (e instanceof PoolError) return reply.code(e.status).send({ error: e.code, ...e.extra });
      if (e instanceof PodNotFoundError) return reply.code(404).send({ error: 'POD_NOT_FOUND' });
      throw e;
    }
  };
  const guard = [shopStaffGuard];

  app.get('/shop/orders', { preHandler: [...guard, rateLimit('shop-orders', 120)] }, async (req) => {
    const q = Query.parse(req.query);
    const states = q.state ? z.array(PodOrderStateSchema).min(1).parse(q.state.split(',').map((s) => s.trim())) : undefined;
    return listShopOrders(app.db, { podId: q.pod_id, states });
  });

  app.post('/shop/orders/:id/scan', { preHandler: [...guard, rateLimit('shop-scan', 240)] }, async (req, reply) =>
    run(reply, () => {
      const { id } = Id.parse(req.params);
      const body = ShopScanBodySchema.parse(req.body);
      const sku = (body.sku_id ?? body.code)!;
      const key = req.headers['idempotency-key'];
      const work = () => scanShopOrder(app.db, id, sku);
      // Same key replays the first result without scanning again. Without a key every valid scan counts one unit.
      return key ? withIdempotency(`shopscan:${req.userId}:${id}:${sku}:${String(key)}`, work) : work();
    }));

  app.post('/shop/orders/:id/packed', { preHandler: [...guard, rateLimit('shop-packed', 60)] }, async (req, reply) =>
    run(reply, () => markShopOrderPacked(app.db, Id.parse(req.params).id)));

  app.post('/shop/stock/receive', { preHandler: [...guard, rateLimit('shop-receive', 60)] }, async (req, reply) =>
    run(reply, () => {
      const body = ReceiveStockBodySchema.parse(req.body);
      const key = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : undefined;
      const work = () => receiveShopStock(app.db, app.log, body, key);
      return key ? withIdempotency(`shoprecv:${req.userId}:${key}:${JSON.stringify(body)}`, work) : work();
    }));

  app.get('/shop/stock/alerts', { preHandler: [...guard, rateLimit('shop-alerts', 60)] }, async (req, reply) =>
    run(reply, () => listStockAlerts(app.db, AlertsQuery.parse(req.query ?? {}).pod_id)));

  app.get('/shop/audits', { preHandler: [...guard, rateLimit('shop-audits', 60)] }, async (req) => {
    const q = AuditsQuery.parse(req.query);
    return listShopAudits(app.db, { podId: q.pod_id, limit: q.limit });
  });

  app.post('/shop/audit', { preHandler: [...guard, rateLimit('shop-audit', 30)] }, async (req, reply) =>
    run(reply, () => {
      const body = AuditBodySchema.parse(req.body);
      const key = req.headers['idempotency-key'];
      const work = () => auditShopStock(app.db, app.log, body);
      return key ? withIdempotency(`shopaudit:${req.userId}:${String(key)}:${JSON.stringify(body)}`, work) : work();
    }));
}
