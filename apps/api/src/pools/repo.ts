import type { Db, Queryable } from '../db/client';

export interface PoolRow {
  id: string; key: string; restaurant_id: string; state: string; opened_at: string; deadline: string;
  pay_deadline: string | null; promised_at: string | null; notice_sent: number;
  cluster_id?: string | null; // NULL on pools created before Phase 19
  [k: string]: unknown;
}
export interface MemberRow {
  id: string; pool_id: string; user_id: string; items_json: string; quoted_paise: number | string;
  fallback: string; state: string; pickup_code_hash: string | null; solo_paise: number | string | null;
  restaurant_id?: string | null; // the restaurant THIS member ordered from; NULL on pre-Phase-19 rows
  [k: string]: unknown;
}

/** Cart total without the pooled discount (rows from before solo_paise existed were never discounted). */
export const soloPaise = (m: MemberRow): number => Number(m.solo_paise ?? m.quoted_paise);

/** Restaurant a member's cart belongs to: their own, else the pool's anchor (legacy single-restaurant rows). */
export const memberRestaurantId = (m: MemberRow, pool: PoolRow): string => m.restaurant_id || pool.restaurant_id;

/** Row lock on PostgreSQL. SQLite relies on BEGIN IMMEDIATE + serialised transactions. */
export const forUpdate = (db: Db): string => (db.driver === 'pg' ? ' FOR UPDATE' : '');

export async function getPool(db: Queryable, id: string, lock = ''): Promise<PoolRow | null> {
  return (await db.query<PoolRow>(`SELECT * FROM pools WHERE id = ?${lock}`, [id]))[0] ?? null;
}
export async function getMember(db: Queryable, id: string): Promise<MemberRow | null> {
  return (await db.query<MemberRow>('SELECT * FROM members WHERE id = ?', [id]))[0] ?? null;
}
export const poolMembers = (db: Queryable, poolId: string) =>
  db.query<MemberRow>('SELECT * FROM members WHERE pool_id = ? ORDER BY id', [poolId]);

export async function countMembers(db: Queryable, poolId: string, state: string): Promise<number> {
  const r = await db.query<{ n: number | string }>('SELECT COUNT(*) AS n FROM members WHERE pool_id = ? AND state = ?', [poolId, state]);
  return Number(r[0]?.n ?? 0);
}
