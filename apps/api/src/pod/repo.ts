/** Pod DB helpers. pod_stock_moves is APPEND-ONLY (on_hand = SUM(qty)); nothing here updates or deletes it. */
import { randomUUID } from 'node:crypto';
import type { PodStatus, PodStockMoveKind } from '@pocketloop/shared';
import type { Db, Queryable } from '../db/client';

export class PodNotFoundError extends Error {
  constructor(public readonly podId: string) { super(`Pod ${podId} not found`); this.name = 'PodNotFoundError'; }
}
export class PodPausedError extends Error {
  constructor(public readonly podId: string) { super(`Pod ${podId} is paused`); this.name = 'PodPausedError'; }
}

export type PodRow = {
  id: string; status: PodStatus; gate: string; shop_name: string; shelf_fee_paise: number; pick_fee_paise: number;
};

/**
 * Serialises writers on one pod. MUST be called with the `tx` of Db.transaction():
 *  - PostgreSQL: row lock via SELECT ... FOR UPDATE (released at COMMIT/ROLLBACK).
 *  - SQLite: Db.transaction() already issues BEGIN IMMEDIATE (database-wide write lock) and queues transactions,
 *    so a plain SELECT inside it is serialised; FOR UPDATE is not valid SQLite syntax.
 * Throws PodNotFoundError, and PodPausedError when `forPurchase` and the pod is PAUSED.
 */
export async function lockPodRow(tx: Queryable, driver: Db['driver'], podId: string, opts: { forPurchase?: boolean } = {}): Promise<PodRow> {
  const sql = 'SELECT id, status, gate, shop_name, shelf_fee_paise, pick_fee_paise FROM pods WHERE id = ?' + (driver === 'pg' ? ' FOR UPDATE' : '');
  const r = (await tx.query<PodRow>(sql, [podId]))[0];
  if (!r) throw new PodNotFoundError(podId);
  if (opts.forPurchase && r.status === 'PAUSED') throw new PodPausedError(podId);
  return { ...r, shelf_fee_paise: Number(r.shelf_fee_paise), pick_fee_paise: Number(r.pick_fee_paise) };
}

/** on_hand per SKU (SUM(qty)); SKUs with no moves are 0. When skuIds is omitted, returns every SKU that has moves. */
export async function getPodOnHandBySku(tx: Queryable, podId: string, skuIds?: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(skuIds?.map((s) => [s, 0]));
  const filter = skuIds?.length ? ` AND sku_id IN (${skuIds.map(() => '?').join(', ')})` : '';
  const rows = await tx.query<{ sku_id: string; on_hand: number | string }>(
    `SELECT sku_id, SUM(qty) AS on_hand FROM pod_stock_moves WHERE pod_id = ?${filter} GROUP BY sku_id`,
    [podId, ...(skuIds ?? [])],
  );
  for (const r of rows) out.set(r.sku_id, Number(r.on_hand)); // pg returns bigint sums as strings
  return out;
}

export interface StockMoveInput {
  podId: string; skuId: string; qty: number; kind: PodStockMoveKind; refKey: string; createdAt?: string;
}

/** Append-only insert. Returns false when refKey already exists (idempotent replay). Sign rules: RECEIVE > 0, PICK < 0. */
export async function recordStockMove(db: Queryable, m: StockMoveInput): Promise<boolean> {
  if (!Number.isInteger(m.qty) || m.qty === 0) throw new Error(`invalid stock qty ${m.qty}`);
  if ((m.kind === 'RECEIVE' && m.qty < 0) || (m.kind === 'PICK' && m.qty > 0)) throw new Error(`${m.kind} has wrong sign ${m.qty}`);
  const r = await db.run(
    `INSERT INTO pod_stock_moves (id, pod_id, sku_id, qty, kind, ref_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (ref_key) DO NOTHING`,
    [randomUUID(), m.podId, m.skuId, m.qty, m.kind, m.refKey, m.createdAt ?? new Date().toISOString()],
  );
  return r.changes > 0;
}
