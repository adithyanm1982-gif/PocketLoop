/**
 * Essentials Pod student-facing service (Phase 3). SIMULATED: no real payment, no Swiggy/Instamart call.
 * Money is integer paise; earn_coins is INTEGER 0/1 in the DB and a boolean at this API boundary.
 * Stock only ever moves through reserveStockForOrder / restockCancelledOrder (append-only pod_stock_moves).
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ALLOWED_POD_CANCELLATION_STATES, ATTACHABLE_POOL_STATES, POD_COIN_MAX_PER_ORDER, POD_COIN_RATE_PAISE, POD_MIN_BASKET_PAISE,
  nowIso, type AttachPoolBody, type PodOrderCreateBody, type PodOrderState,
} from '@pocketloop/shared';
import type { Db, Queryable } from '../db/client';
import { PoolError } from '../pools/errors';
import { derivePickupCode, hashCode } from '../pools/pickup';
import { getPool } from '../pools/repo';
import { publishPodOrder } from './events';
import { FULFILMENT_MODEL } from './model';
import { getPodOnHandBySku, PodNotFoundError, PodPausedError } from './repo';
import { InsufficientStockError, reserveStockForOrder, restockCancelledOrder } from './stock';

export const LOW_STOCK_MAX = 3;
const MAX_CODE_ATTEMPTS = 20;
/** States in which a pod order still holds a live (unused) pickup code. */
const CODE_LIVE_STATES: PodOrderState[] = ['PAID', 'PICKING', 'PACKED', 'HANDED_TO_RIDER'];
const ACTIVE_STATES: PodOrderState[] = ['QUOTED', 'PAID', 'PICKING', 'PACKED', 'HANDED_TO_RIDER'];

interface OrderRow {
  id: string; user_id: string; pod_id: string; pool_id: string | null; total_paise: number | string; state: PodOrderState;
  pickup_code_hash: string | null; picking_at: string | null; packed_at: string | null; delivered_at: string | null;
  cancelled_at: string | null; created_at: string;
  [k: string]: unknown;
}
const notFound = () => new PoolError('POD_ORDER_NOT_FOUND', 404);

/** Owner-only load. A non-owner gets the same 404 as a missing id, so ids cannot be probed. */
async function loadOwned(db: Queryable, orderId: string, userId: string): Promise<OrderRow> {
  const r = (await db.query<OrderRow>('SELECT * FROM pod_orders WHERE id = ?', [orderId]))[0];
  if (!r || r.user_id !== userId) throw notFound();
  return r;
}

/* ------------------------------ catalog ------------------------------ */

export async function listPods(db: Queryable, gate?: string) {
  const g = gate?.trim().toLowerCase();
  const rows = await db.query<{ id: string; name: string; gate: string; shop_name: string; status: string; shelf_fee_paise: number | string; pick_fee_paise: number | string }>(
    `SELECT id, name, gate, shop_name, status, shelf_fee_paise, pick_fee_paise FROM pods WHERE status = 'ACTIVE'${g ? ' AND LOWER(TRIM(gate)) = ?' : ''} ORDER BY name`,
    g ? [g] : [],
  );
  return {
    pods: rows.map((p) => ({ ...p, shelf_fee_paise: Number(p.shelf_fee_paise), pick_fee_paise: Number(p.pick_fee_paise), fulfilment_model: FULFILMENT_MODEL.current, simulated: true as const })),
    fulfilment: FULFILMENT_MODEL,
    simulated: true as const,
  };
}

export async function podCatalog(db: Queryable, podId: string) {
  const pod = (await db.query<{ id: string; name: string; gate: string; shop_name: string; status: string }>(
    'SELECT id, name, gate, shop_name, status FROM pods WHERE id = ?', [podId]))[0];
  if (!pod || pod.status !== 'ACTIVE') throw new PoolError('POD_NOT_FOUND', 404);
  const skus = await db.query<{ id: string; name: string; category: string; price_paise: number | string; earn_coins: number | string; student_tag: string | null }>(
    'SELECT id, name, category, price_paise, earn_coins, student_tag FROM pod_skus ORDER BY category, name');
  const onHand = await getPodOnHandBySku(db, podId);
  return {
    pod: { id: pod.id, name: pod.name, gate: pod.gate, shop_name: pod.shop_name, fulfilment_model: FULFILMENT_MODEL.current },
    items: skus.map((s) => {
      const qty = onHand.get(s.id) ?? 0;
      return {
        sku_id: s.id, name: s.name, category: s.category, price_paise: Number(s.price_paise), earn_coins: Number(s.earn_coins) === 1,
        student_tag: s.student_tag, on_hand: qty, low_stock: qty > 0 && qty <= LOW_STOCK_MAX, in_stock: qty > 0,
      };
    }),
    fulfilment: FULFILMENT_MODEL,
    simulated: true as const,
  };
}

/* ------------------------------ views ------------------------------ */

export function coinPreview(lines: { paise: number; earn: boolean }[]) {
  const eligiblePaise = lines.reduce((a, l) => a + (l.earn ? l.paise : 0), 0);
  const coins = Math.min(Math.floor(eligiblePaise / POD_COIN_RATE_PAISE), POD_COIN_MAX_PER_ORDER);
  return { coins, eligiblePaise, message: `You will earn ${coins} coins after delivery` };
}

async function viewOf(db: Queryable, o: OrderRow) {
  const items = await db.query<{ sku_id: string; name: string; qty: number | string; price_paise: number | string; earn_coins: number | string }>(
    `SELECT i.sku_id, s.name, i.qty, i.price_paise, s.earn_coins FROM pod_order_items i JOIN pod_skus s ON s.id = i.sku_id WHERE i.order_id = ? ORDER BY i.sku_id`, [o.id]);
  const lines = items.map((i) => ({ sku_id: i.sku_id, name: i.name, qty: Number(i.qty), price_paise: Number(i.price_paise), earn_coins: Number(i.earn_coins) === 1 }));
  const pool = o.pool_id ? await getPool(db, o.pool_id) : null;
  return {
    order: {
      id: o.id, pod_id: o.pod_id, pool_id: o.pool_id, total_paise: Number(o.total_paise), state: o.state, created_at: o.created_at,
      picking_at: o.picking_at, packed_at: o.packed_at, delivered_at: o.delivered_at, cancelled_at: o.cancelled_at,
    }, // pickup_code_hash is never part of the view
    items: lines,
    state: o.state,
    pool_id: o.pool_id,
    poolState: pool?.state ?? null,
    /** Attached pool went UNFILLED: the student must choose standalone (POST .../standalone) or free cancel (POST .../cancel). */
    awaitingStudentChoice: !!pool && pool.state === 'UNFILLED' && ACTIVE_STATES.includes(o.state),
    coinPreview: coinPreview(lines.map((l) => ({ paise: l.price_paise * l.qty, earn: l.earn_coins }))),
    pickupCodeAvailable: !!o.pickup_code_hash,
    fulfilment: FULFILMENT_MODEL,
    simulated: true as const,
  };
}
export type PodOrderView = Awaited<ReturnType<typeof viewOf>>;

export async function getOwnedPodOrderView(db: Queryable, orderId: string, userId: string): Promise<PodOrderView> {
  return viewOf(db, await loadOwned(db, orderId, userId));
}

/** Caller's own orders, newest first (portable SQL: ? placeholders, LIMIT ?). Same safe view as GET /pod-orders/:id; pickup_code_hash is never returned. */
export async function listOwnedPodOrderViews(db: Queryable, userId: string, f: { state?: PodOrderState; poolId?: string; limit: number }): Promise<PodOrderView[]> {
  const where = ['user_id = ?']; const params: (string | number)[] = [userId];
  if (f.state) { where.push('state = ?'); params.push(f.state); }
  if (f.poolId) { where.push('pool_id = ?'); params.push(f.poolId); }
  const rows = await db.query<OrderRow>(`SELECT * FROM pod_orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`, [...params, f.limit]);
  const out: PodOrderView[] = [];
  for (const r of rows) out.push(await viewOf(db, r));
  return out;
}

/* ------------------------------ create ------------------------------ */

export async function createPodOrder(db: Db, userId: string, body: PodOrderCreateBody) {
  if (body.pool_id) throw new PoolError('USE_ATTACH_POOL', 400); // pool linking only goes through attach-pool
  const pod = (await db.query<{ id: string; status: string }>('SELECT id, status FROM pods WHERE id = ?', [body.pod_id]))[0];
  if (!pod) throw new PoolError('POD_NOT_FOUND', 404);
  if (pod.status !== 'ACTIVE') throw new PoolError('POD_PAUSED', 409);

  const wanted = new Map<string, number>(); // duplicate sku lines are summed
  for (const l of body.items) wanted.set(l.sku_id, (wanted.get(l.sku_id) ?? 0) + l.qty);
  const skuIds = [...wanted.keys()];
  const skus = await db.query<{ id: string; price_paise: number | string; earn_coins: number | string }>(
    `SELECT id, price_paise, earn_coins FROM pod_skus WHERE id IN (${skuIds.map(() => '?').join(', ')})`, skuIds);
  const bySku = new Map(skus.map((s) => [s.id, s]));
  const unknown = skuIds.filter((s) => !bySku.has(s));
  if (unknown.length) throw new PoolError('UNKNOWN_SKU', 400, { skuIds: unknown });

  const onHand = await getPodOnHandBySku(db, pod.id, skuIds);
  const deficits = skuIds.flatMap((skuId) => {
    const available = onHand.get(skuId) ?? 0, requested = wanted.get(skuId)!;
    return available < requested ? [{ skuId, requested, available, deficit: requested - available }] : [];
  });
  if (deficits.length) {
    // Phase 14B: best-effort log; a logging failure must never mask the 409.
    try {
      await db.run('INSERT INTO pod_quote_rejections (id, pod_id, user_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
        [randomUUID(), pod.id, userId, 'INSUFFICIENT_STOCK', nowIso()]);
    } catch { /* ignore */ }
    throw new PoolError('INSUFFICIENT_STOCK', 409, { deficits });
  }

  const lines = skuIds.map((skuId) => ({ skuId, qty: wanted.get(skuId)!, price: Number(bySku.get(skuId)!.price_paise), earn: Number(bySku.get(skuId)!.earn_coins) === 1 }));
  const total = lines.reduce((a, l) => a + l.price * l.qty, 0);
  if (total < POD_MIN_BASKET_PAISE) throw new PoolError('BELOW_MIN_BASKET', 400, { minPaise: POD_MIN_BASKET_PAISE, totalPaise: total });

  const orderId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.run(
      "INSERT INTO pod_orders (id, user_id, pod_id, pool_id, total_paise, state, created_at) VALUES (?, ?, ?, NULL, ?, 'QUOTED', ?)",
      [orderId, userId, pod.id, total, nowIso()]);
    for (const l of lines) await tx.run('INSERT INTO pod_order_items (order_id, sku_id, qty, price_paise) VALUES (?, ?, ?, ?)', [orderId, l.skuId, l.qty, l.price]);
  });
  return getOwnedPodOrderView(db, orderId, userId);
}

/* ------------------------------ pay ------------------------------ */

async function assignPodPickupCode(tx: Queryable, orderId: string): Promise<string> {
  for (let n = 0; n < MAX_CODE_ATTEMPTS; n++) {
    const code = derivePickupCode(orderId, n);
    const hash = hashCode(code);
    const clash = await tx.query(
      `SELECT id FROM pod_orders WHERE pickup_code_hash = ? AND state IN (${CODE_LIVE_STATES.map(() => '?').join(', ')})`, [hash, ...CODE_LIVE_STATES]);
    if (clash.length) continue;
    return code;
  }
  throw new Error('could not allocate a unique pod pickup code');
}

const itemsOf = async (db: Queryable, orderId: string) =>
  (await db.query<{ sku_id: string; qty: number | string }>('SELECT sku_id, qty FROM pod_order_items WHERE order_id = ?', [orderId]))
    .map((i) => ({ skuId: i.sku_id, qty: Number(i.qty) }));

/**
 * Simulated payment. QUOTED -> PAID only.
 * reserveStockForOrder() opens its own transaction (and SQLite cannot nest them), so the flow is two atomic steps:
 *   1) reserve (all-or-nothing, replay-safe via ref_key pick:<order>:<sku>);
 *   2) one guarded UPDATE ... WHERE state = 'QUOTED' that also stores the code hash.
 * If step 2 loses a race (order cancelled meanwhile) the reservation is rolled back through restockCancelledOrder.
 * The plaintext code is returned only by the call that performed the transition.
 */
export async function payPodOrder(db: Db, userId: string, orderId: string) {
  const o = await loadOwned(db, orderId, userId);
  if (o.state === 'PAID') return { ...(await viewOf(db, o)), pickupCode: null as string | null, replayed: true as const };
  if (o.state !== 'QUOTED') throw new PoolError('INVALID_STATE', 409, { state: o.state });

  const items = await itemsOf(db, orderId);
  await reserveStockForOrder(db, { podId: o.pod_id, orderId, items }); // PodPausedError / InsufficientStockError propagate

  const code = await db.transaction(async (tx) => {
    const c = await assignPodPickupCode(tx, orderId);
    const r = await tx.run("UPDATE pod_orders SET state = 'PAID', pickup_code_hash = ? WHERE id = ? AND state = 'QUOTED'", [hashCode(c), orderId]);
    return r.changes > 0 ? c : null;
  });
  if (!code) {
    const now = await loadOwned(db, orderId, userId);
    if (now.state === 'PAID') return { ...(await viewOf(db, now)), pickupCode: null as string | null, replayed: true as const };
    await restockCancelledOrder(db, { podId: o.pod_id, orderId, items }); // order was cancelled while we reserved
    throw new PoolError('INVALID_STATE', 409, { state: now.state });
  }
  publishPodOrder(orderId);
  return { ...(await getOwnedPodOrderView(db, orderId, userId)), pickupCode: code, replayed: false as const };
}

/* ------------------------------ cancel ------------------------------ */

/** QUOTED/PAID only. A PAID order gets its stock back through idempotent ADJUST moves. Repeating a cancel is a safe no-op. */
export async function cancelPodOrder(db: Db, userId: string, orderId: string) {
  const o = await loadOwned(db, orderId, userId);
  const allowed = (ALLOWED_POD_CANCELLATION_STATES as readonly string[]).includes(o.state);
  if (!allowed && o.state !== 'CANCELLED') throw new PoolError('NOT_CANCELLABLE', 409, { state: o.state });

  if (allowed) {
    const r = await db.run(
      "UPDATE pod_orders SET state = 'CANCELLED', cancelled_at = ?, pickup_code_hash = NULL WHERE id = ? AND state IN ('QUOTED', 'PAID')", [nowIso(), orderId]);
    if (!r.changes) { // lost a race with the shop moving it to PICKING
      const now = await loadOwned(db, orderId, userId);
      if (now.state !== 'CANCELLED') throw new PoolError('NOT_CANCELLABLE', 409, { state: now.state });
    }
  }
  // Always (re)try the restock: only SKUs that were actually picked come back, so QUOTED orders and replays restore nothing,
  // and a crash between the two steps heals on the next call.
  await restockCancelledOrder(db, { podId: o.pod_id, orderId, items: await itemsOf(db, orderId) });
  publishPodOrder(orderId);
  return { ...(await getOwnedPodOrderView(db, orderId, userId)), replayed: !allowed };
}

/* ------------------------------ pool link ------------------------------ */

const gateOfKey = (key: string) => key.split('|')[0]!; // pools.key = "<gate lower>|<restaurantId>"

/** Links a pod order to a pool the student is an active member of at the SAME gate; pool must be OPEN or PAYING (never LOCKED or later). */
export async function attachPodOrderToPool(db: Db, userId: string, orderId: string, body: AttachPoolBody) {
  const o = await loadOwned(db, orderId, userId);
  if (o.state === 'CANCELLED' || o.state === 'DELIVERED') throw new PoolError('INVALID_STATE', 409, { state: o.state });
  const pool = await getPool(db, body.pool_id);
  if (!pool) throw new PoolError('POOL_NOT_FOUND', 404);
  const member = (await db.query<{ id: string }>("SELECT id FROM members WHERE pool_id = ? AND user_id = ? AND state <> 'CANCELLED'", [pool.id, userId]))[0];
  if (!member) throw new PoolError('NOT_A_MEMBER', 403);
  const pod = (await db.query<{ gate: string }>('SELECT gate FROM pods WHERE id = ?', [o.pod_id]))[0];
  if (!pod) throw new PoolError('POD_NOT_FOUND', 404);
  if (gateOfKey(pool.key) !== pod.gate.trim().toLowerCase()) throw new PoolError('GATE_MISMATCH', 409);
  if (o.pool_id === pool.id) return getOwnedPodOrderView(db, orderId, userId); // idempotent re-attach
  if (!(ATTACHABLE_POOL_STATES as readonly string[]).includes(pool.state)) throw new PoolError('POOL_NOT_ATTACHABLE', 409, { poolState: pool.state });
  if (o.pool_id) throw new PoolError('ALREADY_ATTACHED', 409, { poolId: o.pool_id });
  const r = await db.run('UPDATE pod_orders SET pool_id = ? WHERE id = ? AND pool_id IS NULL AND state NOT IN (\'CANCELLED\', \'DELIVERED\')', [pool.id, orderId]);
  if (!r.changes) throw new PoolError('INVALID_STATE', 409);
  publishPodOrder(orderId);
  return getOwnedPodOrderView(db, orderId, userId);
}

/** UNFILLED fallback: the student explicitly keeps the pod order as a standalone order (pool_id cleared, state untouched). */
export async function confirmPodOrderStandalone(db: Db, userId: string, orderId: string) {
  const o = await loadOwned(db, orderId, userId);
  if (!ACTIVE_STATES.includes(o.state)) throw new PoolError('INVALID_STATE', 409, { state: o.state });
  if (!o.pool_id) return { ...(await viewOf(db, o)), replayed: true as const }; // already standalone
  const pool = await getPool(db, o.pool_id);
  if (!pool || pool.state !== 'UNFILLED') throw new PoolError('POOL_NOT_UNFILLED', 409, { poolState: pool?.state ?? null });
  await db.run('UPDATE pod_orders SET pool_id = NULL WHERE id = ? AND pool_id = ?', [orderId, o.pool_id]);
  publishPodOrder(orderId);
  return { ...(await getOwnedPodOrderView(db, orderId, userId)), replayed: false as const };
}

/* ------------------------------ UNFILLED hook ------------------------------ */

/** Pod orders still attached to a pool that is UNFILLED = awaiting the student's standalone / free-cancel choice. */
export async function podOrdersAwaitingChoice(db: Queryable, poolId: string): Promise<{ id: string; user_id: string }[]> {
  return db.query<{ id: string; user_id: string }>(
    `SELECT o.id, o.user_id FROM pod_orders o JOIN pools p ON p.id = o.pool_id
     WHERE o.pool_id = ? AND p.state = 'UNFILLED' AND o.state IN (${ACTIVE_STATES.map(() => '?').join(', ')})`, [poolId, ...ACTIVE_STATES]);
}

/** Called by pools/state-machine.ts right after a pool turns UNFILLED: pushes SSE so every attached pod order surfaces awaitingStudentChoice. */
export async function notifyPodOrdersOfUnfilledPool(db: Queryable, poolId: string): Promise<number> {
  const rows = await podOrdersAwaitingChoice(db, poolId);
  for (const r of rows) publishPodOrder(r.id);
  return rows.length;
}

/* ------------------------------ pickup code ------------------------------ */

/**
 * Single-use, owner-only pickup-code check for the hand-over flows (Phase 7/9). Same scheme as pools/collect.ts:
 * SHA-256 of the code compared in constant time against the stored hash; the hash is cleared on success, so reuse fails.
 * Does NOT change order state; the caller moves it on. Another user's order looks like a missing one (404).
 * Phase 16B: intentionally NOT routed yet. Hand-over is split on purpose: STUDENT-COLLECT uses this check (code owner only), while the simulated
 * rider run (/admin/pod-orders/:id/handoff) is ADMIN-TRUSTED and never sees the code. The plaintext code is only returned by the pay call.
 */
export async function verifyPodPickupCode(db: Db, p: { orderId: string; userId: string; code: string }): Promise<{ orderId: string; verified: true; state: PodOrderState }> {
  return db.transaction(async (tx) => {
    const o = (await tx.query<OrderRow>('SELECT * FROM pod_orders WHERE id = ?', [p.orderId]))[0];
    if (!o || o.user_id !== p.userId) throw notFound();
    if (!CODE_LIVE_STATES.includes(o.state) || !o.pickup_code_hash) throw new PoolError('NOT_COLLECTABLE', 409);
    const given = Buffer.from(hashCode(p.code));
    const stored = Buffer.from(o.pickup_code_hash);
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) throw new PoolError('INVALID_PICKUP_CODE', 400);
    const r = await tx.run('UPDATE pod_orders SET pickup_code_hash = NULL WHERE id = ? AND pickup_code_hash = ?', [o.id, o.pickup_code_hash]);
    if (!r.changes) throw new PoolError('NOT_COLLECTABLE', 409);
    return { orderId: o.id, verified: true as const, state: o.state };
  });
}

export { InsufficientStockError, PodNotFoundError, PodPausedError };
