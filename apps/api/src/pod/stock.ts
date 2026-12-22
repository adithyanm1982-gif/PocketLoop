/** Atomic stock reservation / restock on the append-only pod_stock_moves ledger. */
import type { Db } from '../db/client';
import { getPodOnHandBySku, lockPodRow, recordStockMove } from './repo';

export interface StockDeficit { skuId: string; requested: number; available: number; deficit: number }
export class InsufficientStockError extends Error {
  constructor(public readonly deficits: StockDeficit[]) {
    super(`Insufficient stock for ${deficits.map((d) => d.skuId).join(', ')}`);
    this.name = 'InsufficientStockError';
  }
}
export interface StockItem { skuId: string; qty: number }
export interface OrderStockArgs { podId: string; orderId: string; items: StockItem[]; now?: string }

function aggregate(items: StockItem[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const i of items) {
    if (!Number.isInteger(i.qty) || i.qty <= 0) throw new Error(`invalid qty ${i.qty} for ${i.skuId}`);
    m.set(i.skuId, (m.get(i.skuId) ?? 0) + i.qty);
  }
  return m;
}

/**
 * ONE transaction: lock pod (refuses PAUSED) -> check on_hand >= qty for EVERY sku -> insert negative PICK moves.
 * Any shortfall throws InsufficientStockError and rolls back (zero partial inserts).
 * Replay-safe: SKUs whose `pick:${orderId}:${skuId}` already exists are skipped and never re-checked or re-deducted.
 */
export async function reserveStockForOrder(db: Db, a: OrderStockArgs): Promise<{ reserved: string[]; alreadyReserved: string[] }> {
  const wanted = aggregate(a.items);
  return db.transaction(async (tx) => {
    await lockPodRow(tx, db.driver, a.podId, { forPurchase: true });
    const refs = [...wanted.keys()].map((s) => `pick:${a.orderId}:${s}`);
    const done = new Set((await tx.query<{ ref_key: string }>(
      `SELECT ref_key FROM pod_stock_moves WHERE ref_key IN (${refs.map(() => '?').join(', ')})`, refs,
    )).map((r) => r.ref_key));
    const todo = [...wanted].filter(([s]) => !done.has(`pick:${a.orderId}:${s}`));
    const onHand = await getPodOnHandBySku(tx, a.podId, todo.map(([s]) => s));
    const deficits: StockDeficit[] = [];
    for (const [skuId, qty] of todo) {
      const available = onHand.get(skuId) ?? 0;
      if (available < qty) deficits.push({ skuId, requested: qty, available, deficit: qty - available });
    }
    if (deficits.length) throw new InsufficientStockError(deficits);
    for (const [skuId, qty] of todo) {
      await recordStockMove(tx, { podId: a.podId, skuId, qty: -qty, kind: 'PICK', refKey: `pick:${a.orderId}:${skuId}`, ...(a.now ? { createdAt: a.now } : {}) });
    }
    return { reserved: todo.map(([s]) => s), alreadyReserved: [...wanted.keys()].filter((s) => done.has(`pick:${a.orderId}:${s}`)) };
  });
}

/** Puts picked stock back (positive ADJUST, ref `restock:${orderId}:${skuId}`). Only SKUs that were actually picked
 *  for this order are restocked, so a replay or a bogus call can never mint stock. Returns the SKUs restored now. */
export async function restockCancelledOrder(db: Db, a: OrderStockArgs): Promise<string[]> {
  const wanted = aggregate(a.items);
  return db.transaction(async (tx) => {
    await lockPodRow(tx, db.driver, a.podId);
    const restored: string[] = [];
    for (const [skuId, qty] of wanted) {
      const picked = await tx.query('SELECT 1 FROM pod_stock_moves WHERE ref_key = ?', [`pick:${a.orderId}:${skuId}`]);
      if (picked.length === 0) continue;
      const ok = await recordStockMove(tx, { podId: a.podId, skuId, qty, kind: 'ADJUST', refKey: `restock:${a.orderId}:${skuId}`, ...(a.now ? { createdAt: a.now } : {}) });
      if (ok) restored.push(skuId);
    }
    return restored;
  });
}
