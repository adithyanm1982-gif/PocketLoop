/**
 * OPEN -> PAYING -> LOCKED, or OPEN|PAYING -> UNFILLED.
 * Every transition re-reads the pool under lock, so repeating it (or running two ticks) is harmless.
 */
import { randomUUID } from 'node:crypto';
import { MIN_ORDERS, NOTICE_AT_MIN, PAY_WINDOW_MIN, addMinutesIso, nowIso as toIso } from '@pocketloop/shared';
import type { Db, Queryable } from '../db/client';
import { priceCart, type LlmGateway } from './cart';
import { notifyPodOrdersOfUnfilledPool } from '../pod/service';
import { publishPool } from './events';
import { assignPickupCode } from './pickup';
import { countMembers, forUpdate, getPool, memberRestaurantId, poolMembers, soloPaise, type PoolRow } from './repo';

/** OPEN -> PAYING. Caller holds the transaction and publishes after commit. */
export async function startPaying(tx: Queryable, pool: PoolRow, now: string): Promise<boolean> {
  const r = await tx.run("UPDATE pools SET state = 'PAYING', pay_deadline = ? WHERE id = ? AND state = 'OPEN'", [addMinutesIso(now, PAY_WINDOW_MIN), pool.id]);
  if (!r.changes) return false;
  await tx.run("UPDATE members SET state = 'AWAITING_PAYMENT' WHERE pool_id = ? AND state = 'JOINED'", [pool.id]);
  return true;
}

/** PAYING -> LOCKED: one order and one pickup code per PAID member. Caller holds the transaction. */
export async function lockPool(tx: Queryable, pool: PoolRow, now: string): Promise<boolean> {
  const r = await tx.run("UPDATE pools SET state = 'LOCKED' WHERE id = ? AND state = 'PAYING'", [pool.id]);
  if (!r.changes) return false;
  for (const m of await poolMembers(tx, pool.id)) {
    if (m.state !== 'PAID') continue;
    await tx.run(
      "INSERT INTO orders (id, user_id, member_id, total_paise, mode, state, created_at) VALUES (?, ?, ?, ?, 'POOL', 'CONFIRMED', ?)",
      [randomUUID(), m.user_id, m.id, Number(m.quoted_paise), now],
    );
    await assignPickupCode(tx, m.id);
  }
  return true;
}

/**
 * -> UNFILLED. SOLO members get an offer (never charged without /solo); CANCEL members are cancelled.
 * Fresh solo prices are fetched first, outside the transaction, and applied together with the state change.
 */
export async function unfillPool(db: Db, gateway: LlmGateway, pool: PoolRow, now: string): Promise<void> {
  const fresh = new Map<string, number>();
  for (const m of await poolMembers(db, pool.id)) {
    const eligible = m.state === 'JOINED' || m.state === 'PAID';
    if (!eligible || m.fallback !== 'SOLO') continue;
    try {
      const priced = await priceCart(gateway, m.user_id, memberRestaurantId(m, pool), JSON.parse(m.items_json));
      fresh.set(m.id, priced.toPayPaise);
    } catch {
      // Keep the old quote: /members/:id/solo re-checks price and stock before confirming.
    }
  }

  const changed = await db.transaction(async (tx) => {
    const p = await getPool(tx, pool.id, forUpdate(db));
    if (!p) return false;
    const due = (p.state === 'OPEN' && p.deadline <= now) || (p.state === 'PAYING' && !!p.pay_deadline && p.pay_deadline <= now);
    if (!due) return false;
    // A join or payment may have landed while we were pricing: decide again from current rows.
    if (p.state === 'OPEN' && (await countMembers(tx, p.id, 'JOINED')) >= MIN_ORDERS) return false;
    if (p.state === 'PAYING' && (await countMembers(tx, p.id, 'PAID')) >= MIN_ORDERS) return false;
    await tx.run("UPDATE pools SET state = 'UNFILLED' WHERE id = ?", [p.id]);
    for (const m of await poolMembers(tx, p.id)) {
      await tx.run("UPDATE orders SET state = 'REFUNDED' WHERE member_id = ? AND mode = 'POOL'", [m.id]);
      if (m.state === 'AWAITING_PAYMENT') {
        await tx.run("UPDATE members SET state = 'CANCELLED' WHERE id = ?", [m.id]);
      } else if (m.state === 'JOINED' || m.state === 'PAID') {
        const state = m.fallback === 'SOLO' ? 'SOLO_OFFERED' : 'CANCELLED';
        const solo = fresh.get(m.id) ?? soloPaise(m); // solo orders never get the pooled discount
        await tx.run('UPDATE members SET state = ?, quoted_paise = ?, solo_paise = ? WHERE id = ?', [state, solo, solo, m.id]);
      }
    }
    return true;
  });
  if (changed) {
    publishPool(pool.id);
    await notifyPodOrdersOfUnfilledPool(db, pool.id); // pod orders attached to this pool now await the student's standalone / free-cancel choice
  }
}

async function shortfallNotice(db: Db, id: string, now: string): Promise<void> {
  const sent = await db.transaction(async (tx) => {
    const p = await getPool(tx, id, forUpdate(db));
    if (!p || p.state !== 'OPEN' || Number(p.notice_sent) !== 0 || p.deadline <= now) return false;
    if ((await countMembers(tx, id, 'JOINED')) >= MIN_ORDERS) return false;
    await tx.run('UPDATE pools SET notice_sent = 1 WHERE id = ?', [id]);
    return true;
  });
  if (sent) publishPool(id); // the snapshot carries "N more needed"
}

export async function openDeadline(db: Db, gateway: LlmGateway, pool: PoolRow, now: string): Promise<void> {
  const outcome = await db.transaction(async (tx) => {
    const p = await getPool(tx, pool.id, forUpdate(db));
    if (!p || p.state !== 'OPEN' || p.deadline > now) return 'skip';
    if ((await countMembers(tx, p.id, 'JOINED')) < MIN_ORDERS) return 'unfill';
    await startPaying(tx, p, now);
    return 'paying';
  });
  if (outcome === 'paying') publishPool(pool.id);
  if (outcome === 'unfill') await unfillPool(db, gateway, pool, now);
}

async function payDeadline(db: Db, gateway: LlmGateway, pool: PoolRow, now: string): Promise<void> {
  const outcome = await db.transaction(async (tx) => {
    const p = await getPool(tx, pool.id, forUpdate(db));
    if (!p || p.state !== 'PAYING' || !p.pay_deadline || p.pay_deadline > now) return 'skip';
    await tx.run("UPDATE members SET state = 'CANCELLED' WHERE pool_id = ? AND state = 'AWAITING_PAYMENT'", [p.id]);
    if ((await countMembers(tx, p.id, 'PAID')) < MIN_ORDERS) return 'unfill';
    await lockPool(tx, p, now);
    return 'locked';
  });
  if (outcome === 'locked') publishPool(pool.id);
  if (outcome === 'unfill') await unfillPool(db, gateway, pool, now);
}

/** One scheduler step. `now` is injectable so tests can drive a fake clock. */
export async function tick(db: Db, gateway: LlmGateway, nowIso: string = toIso(), onError: (e: unknown) => void = console.error): Promise<void> {
  const now = toIso(new Date(nowIso)); // normalised so string comparison is safe
  const noticeCutoff = addMinutesIso(now, -NOTICE_AT_MIN);
  const each = async (sql: string, params: string[], fn: (p: PoolRow) => Promise<void>) => {
    for (const p of await db.query<PoolRow>(sql, params)) {
      try { await fn(p); } catch (e) { onError(e); } // one bad pool must not stall the rest
    }
  };
  await each("SELECT * FROM pools WHERE state = 'OPEN' AND notice_sent = 0 AND opened_at <= ? AND deadline > ?", [noticeCutoff, now], (p) => shortfallNotice(db, p.id, now));
  await each("SELECT * FROM pools WHERE state = 'OPEN' AND deadline <= ?", [now], (p) => openDeadline(db, gateway, p, now));
  await each("SELECT * FROM pools WHERE state = 'PAYING' AND pay_deadline <= ?", [now], (p) => payDeadline(db, gateway, p, now));
}
