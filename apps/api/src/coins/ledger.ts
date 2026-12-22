/**
 * Append-only coin ledger. Rows are inserted, never updated; `ref_key` makes every grant idempotent.
 * Balances are derived by replaying the rows.
 */
import { randomUUID } from 'node:crypto';
import {
  COINS_TIER_LARGE, COINS_TIER_SMALL, COIN_EXPIRY_DAYS, LATE_AFTER_MIN, LATE_BONUS, MIN_ORDERS,
  addMinutesIso, type CoinEntryKind,
} from '@pocketloop/shared';
import type { Queryable } from '../db/client';
import { remainingWeeklyCap } from './cap';

const EXPIRING_SOON_DAYS = 7;
const CREDIT_KINDS = new Set<CoinEntryKind>(['DROP', 'LATE', 'RELEASED', 'pod_purchase']);
export const addDays = (iso: string, days: number) => addMinutesIso(iso, days * 1440);

export interface Grant {
  userId: string;
  /** Signed: positive for DROP/LATE/RELEASED/pod_purchase, negative for RESERVED/USED/REVERSAL. */
  amount: number;
  kind: CoinEntryKind;
  refKey: string;
  expiresAt: string | null;
  createdAt: string;
}

/** Returns false when this refKey was already recorded. */
export async function grantCoins(db: Queryable, g: Grant): Promise<boolean> {
  if (!Number.isInteger(g.amount) || g.amount === 0 || CREDIT_KINDS.has(g.kind) !== g.amount > 0) {
    throw new Error(`invalid ${g.kind} amount ${g.amount}`);
  }
  const r = await db.run(
    `INSERT INTO coin_entries (id, user_id, amount, kind, ref_key, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ref_key) DO NOTHING`,
    [randomUUID(), g.userId, g.amount, g.kind, g.refKey, g.expiresAt, g.createdAt],
  );
  return r.changes > 0;
}

export const tierCoins = (delivered: number) => (delivered >= 5 ? COINS_TIER_LARGE : delivered >= MIN_ORDERS ? COINS_TIER_SMALL : 0);

export async function onPoolClosed(db: Queryable, poolId: string, now: string): Promise<void> {
  const pool = (await db.query<{ promised_at: string | null; arrived_at: string | null }>(
    'SELECT promised_at, arrived_at FROM pools WHERE id = ?', [poolId],
  ))[0];
  if (!pool) return;
  const delivered = await db.query<{ id: string; user_id: string }>(
    "SELECT id, user_id FROM members WHERE pool_id = ? AND state = 'DELIVERED'", [poolId],
  );
  const coins = tierCoins(delivered.length);
  const lateMin = pool.arrived_at && pool.promised_at ? Math.floor((Date.parse(pool.arrived_at) - Date.parse(pool.promised_at)) / 60_000) : 0;
  const expiresAt = addDays(now, COIN_EXPIRY_DAYS);
  for (const m of delivered) {
    const base = { userId: m.user_id, expiresAt, createdAt: now };
    // Phase 4: tier math is unchanged; each grant is only clipped to what is left of the shared weekly cap (pool + essentials).
    // A replay of an already-recorded grant is a no-op in grantCoins whatever the clipped amount is.
    const capped = async (amount: number) => Math.min(amount, await remainingWeeklyCap(db, m.user_id, now));
    if (coins > 0) { const a = await capped(coins); if (a > 0) await grantCoins(db, { ...base, amount: a, kind: 'DROP', refKey: `drop:${poolId}:${m.id}` }); }
    // The late bonus does not depend on the pool reaching a drop tier.
    if (lateMin > LATE_AFTER_MIN) { const a = await capped(LATE_BONUS); if (a > 0) await grantCoins(db, { ...base, amount: a, kind: 'LATE', refKey: `late:${poolId}:${m.id}` }); }
  }
}

/** Marks the order REFUNDED (the weekly budget is derived from orders) and reverses the coins it earned. */
export async function refundOrder(db: Queryable, orderId: string, now: string): Promise<{ reversedCoins: number }> {
  const order = (await db.query<{ user_id: string; member_id: string | null }>('SELECT user_id, member_id FROM orders WHERE id = ?', [orderId]))[0];
  if (!order) return { reversedCoins: 0 };
  await db.run("UPDATE orders SET state = 'REFUNDED' WHERE id = ?", [orderId]);
  const member = order.member_id
    ? (await db.query<{ pool_id: string }>('SELECT pool_id FROM members WHERE id = ?', [order.member_id]))[0]
    : undefined;
  if (!member) return { reversedCoins: 0 };
  const suffix = `${member.pool_id}:${order.member_id}`;
  const earned = await db.query<{ amount: number | string }>(
    'SELECT amount FROM coin_entries WHERE user_id = ? AND ref_key IN (?, ?) AND amount > 0',
    [order.user_id, `drop:${suffix}`, `late:${suffix}`],
  );
  const total = earned.reduce((n, e) => n + Number(e.amount), 0);
  if (total === 0) return { reversedCoins: 0 };
  const added = await grantCoins(db, { userId: order.user_id, amount: -total, kind: 'REVERSAL', refKey: `rev:${orderId}`, expiresAt: null, createdAt: now });
  return { reversedCoins: added ? total : 0 };
}

export interface WalletEntry { id: string; amount: number; kind: string; expiresAt: string | null; createdAt: string }
export interface Wallet {
  availableCoins: number;
  reservedCoins: number;
  expiringSoonCoins: number;
  entries: WalletEntry[];
  simulated: true;
}

type Row = { id: string; amount: number | string; kind: string; ref_key: string; expires_at: string | null; created_at: string };
export interface Lot { id: string; kind: string; refKey: string; left: number; expiresAt: string | null; seq: number }

const liveAt = (lot: { expiresAt: string | null }, at: string) => lot.expiresAt === null || lot.expiresAt > at;
function take(lot: { left: number }, owed: number): number {
  const used = Math.min(lot.left, owed);
  lot.left -= used;
  return owed - used;
}
/** FIFO order: earliest expiry first (never-expiring last), then earliest grant. */
const byExpiry = (a: Lot, b: Lot) => {
  if (a.expiresAt !== b.expiresAt) {
    if (a.expiresAt === null) return 1;
    if (b.expiresAt === null) return -1;
    return a.expiresAt < b.expiresAt ? -1 : 1;
  }
  return a.seq - b.seq;
};

export interface Replay { rows: Row[]; lots: Lot[]; debt: number; reserved: number }

/**
 * Replays the append-only ledger in time order (read-only; nothing is ever updated).
 * - A debit consumes grants that were unexpired when it happened, EARLIEST EXPIRY first, then oldest grant.
 *   Anything it cannot cover is debt, repaid by later grants.
 * - A REVERSAL first cancels the drop/late grants of the refunded order (even if expired since), so lapsed coins are not charged twice.
 * - A USED entry first consumes the lots its own booking released (even if they lapsed in between), so settling
 *   never takes a second set of coins from the wallet.
 */
export async function replayLedger(db: Queryable, userId: string): Promise<Replay> {
  const rows = await db.query<Row>(
    // same instant: credits before debits
    `SELECT id, amount, kind, ref_key, expires_at, created_at FROM coin_entries WHERE user_id = ?
     ORDER BY created_at ASC, CASE WHEN amount > 0 THEN 0 ELSE 1 END, ref_key ASC`,
    [userId],
  );
  const orders = await db.query<{ id: string; member_id: string | null }>('SELECT id, member_id FROM orders WHERE user_id = ?', [userId]);
  const memberOfOrder = new Map(orders.map((o) => [o.id, o.member_id]));

  const lots: Lot[] = [];
  let debt = 0;
  let reserved = 0;
  for (const [seq, r] of rows.entries()) {
    const amount = Number(r.amount);
    if (r.kind === 'RESERVED' || r.kind === 'RELEASED') reserved -= amount;
    if (amount > 0) {
      const lot: Lot = { id: r.id, kind: r.kind, refKey: r.ref_key, left: amount, expiresAt: r.expires_at, seq };
      debt = take(lot, debt);
      lots.push(lot);
      continue;
    }
    let owed = -amount;
    if (r.kind === 'REVERSAL') {
      const member = memberOfOrder.get(r.ref_key.slice('rev:'.length));
      for (const lot of lots) if (lot.refKey === `pod:${r.ref_key.slice('rev:'.length)}`) owed = take(lot, owed); // Phase 4: a pod order's own grant
      if (member) for (const lot of lots) if (/^(drop|late):/.test(lot.refKey) && lot.refKey.endsWith(`:${member}`)) owed = take(lot, owed);
    } else if (r.kind === 'USED') {
      const rel = `rel:${r.ref_key.slice('used:'.length)}`; // used:<booking>:<user> -> rel:<booking>:<user>[:n]
      for (const lot of lots) if (lot.refKey === rel || lot.refKey.startsWith(`${rel}:`)) owed = take(lot, owed);
    }
    for (const lot of [...lots].sort(byExpiry)) if (owed > 0 && liveAt(lot, r.created_at)) owed = take(lot, owed);
    debt += owed;
  }
  return { rows, lots, debt, reserved };
}

/** Live lots (earliest expiry first) with coins left at `now`, after repaying any debt. */
export async function liveLots(db: Queryable, userId: string, now: string): Promise<{ coins: number; expiresAt: string | null }[]> {
  const { lots } = await replayLedger(db, userId);
  return lots.filter((l) => l.left > 0 && liveAt(l, now)).sort(byExpiry).map((l) => ({ coins: l.left, expiresAt: l.expiresAt }));
}

export async function computeWallet(db: Queryable, userId: string, now: string): Promise<Wallet> {
  const { rows, lots, debt, reserved } = await replayLedger(db, userId);
  const live = lots.filter((l) => liveAt(l, now));
  const soon = addDays(now, EXPIRING_SOON_DAYS);
  return {
    availableCoins: live.reduce((n, l) => n + l.left, 0) - debt,
    reservedCoins: Math.max(0, reserved),
    expiringSoonCoins: live.filter((l) => l.expiresAt !== null && l.expiresAt <= soon).reduce((n, l) => n + l.left, 0),
    entries: rows.map((r) => ({ id: r.id, amount: Number(r.amount), kind: r.kind, expiresAt: r.expires_at, createdAt: r.created_at })).reverse(),
    simulated: true,
  };
}
