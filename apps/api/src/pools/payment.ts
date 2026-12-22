/** Simulated payment and solo confirmation, both gated by a fresh stock/price re-check. No money moves. */
import { randomUUID } from 'node:crypto';
import { MIN_ORDERS, nowIso } from '@pocketloop/shared';
import type { Db, Queryable } from '../db/client';
import { pooledPaise, priceCart, type LlmGateway, type PricedCart } from './cart';
import { simNow } from './clock';
import { PoolError } from './errors';
import { publishPool } from './events';
import { countMembers, forUpdate, getMember, getPool, memberRestaurantId, soloPaise, type MemberRow, type PoolRow } from './repo';
import { lockPool } from './state-machine';

export interface ConfirmParams {
  userId: string;
  memberId: string;
  acceptPriceChange?: boolean;
  /** Optional: the new price the student agreed to. A further change asks again. */
  expectedPaise?: number;
  now?: Date;
}

const UNORDERABLE = new Set(['ITEM_OUT_OF_STOCK', 'RESTAURANT_CLOSED']);

async function ownMember(db: Db, p: ConfirmParams): Promise<{ member: MemberRow; pool: PoolRow }> {
  const member = await getMember(db, p.memberId);
  if (!member) throw new PoolError('MEMBER_NOT_FOUND', 404);
  if (member.user_id !== p.userId) throw new PoolError('NOT_YOUR_MEMBERSHIP', 403);
  return { member, pool: (await getPool(db, member.pool_id))! };
}

interface Price { solo: number; charge: number }

/** Locks a PAYING pool once nobody is left to pay and enough have. Caller holds the transaction. */
async function lockIfSettled(tx: Queryable, pool: PoolRow, now: string): Promise<boolean> {
  if (pool.state !== 'PAYING' || (await countMembers(tx, pool.id, 'AWAITING_PAYMENT')) > 0) return false;
  if ((await countMembers(tx, pool.id, 'PAID')) < MIN_ORDERS) return false;
  return lockPool(tx, pool, now);
}

/** Verifies the cart against the un-discounted total and returns what to charge. Cancels the member if the order can no longer be made. */
async function recheck(db: Db, gateway: LlmGateway, p: ConfirmParams, member: MemberRow, pool: PoolRow, expectedState: 'AWAITING_PAYMENT' | 'SOLO_OFFERED'): Promise<Price> {
  let priced: PricedCart;
  try {
    priced = await priceCart(gateway, p.userId, memberRestaurantId(member, pool), JSON.parse(member.items_json));
  } catch (e) {
    if (e instanceof PoolError && UNORDERABLE.has(e.code)) {
      await db.transaction(async (tx) => {
        const current = (await getPool(tx, pool.id, forUpdate(db)))!;
        await tx.run("UPDATE members SET state = 'CANCELLED' WHERE id = ? AND state = ?", [member.id, expectedState]);
        // If this was the last unpaid member, lock now instead of waiting out the window.
        await lockIfSettled(tx, current, nowIso(p.now ?? simNow()));
      });
      publishPool(pool.id);
    }
    throw e;
  }
  const toPay = priced.toPayPaise;
  const pooled = expectedState === 'AWAITING_PAYMENT';
  const charge = pooled ? pooledPaise(toPay, priced.freeDelivery) : toPay;
  const quoted = pooled ? Number(member.quoted_paise) : soloPaise(member);
  const unseen = p.expectedPaise !== undefined && p.expectedPaise !== charge;
  // Stored prices are only rewritten once accepted, so a retry without the flag cannot slip through.
  // The charge can move without to_pay moving (delivery became free or stopped being free).
  if ((toPay !== soloPaise(member) || charge !== quoted) && (p.acceptPriceChange !== true || unseen)) {
    throw new PoolError('PRICE_CHANGED', 409, { oldPaise: quoted, newPaise: charge });
  }
  return { solo: toPay, charge };
}

export interface PayResult { memberId: string; poolId: string; memberState: 'PAID'; poolState: string; paidPaise: number; simulated: true }

export async function payMember(db: Db, gateway: LlmGateway, p: ConfirmParams): Promise<PayResult> {
  const { member, pool } = await ownMember(db, p);
  const result = (poolState: string, paidPaise: number): PayResult =>
    ({ memberId: member.id, poolId: pool.id, memberState: 'PAID', poolState, paidPaise, simulated: true });
  if (member.state === 'PAID' && (pool.state === 'PAYING' || pool.state === 'LOCKED')) return result(pool.state, Number(member.quoted_paise));

  const open = (pl: PoolRow) => pl.state === 'PAYING' && !!pl.pay_deadline && nowIso(p.now ?? simNow()) < pl.pay_deadline;
  if (member.state !== 'AWAITING_PAYMENT' || !open(pool)) throw new PoolError('PAYMENT_WINDOW_CLOSED');
  const price = await recheck(db, gateway, p, member, pool, 'AWAITING_PAYMENT');

  const poolState = await db.transaction(async (tx) => {
    const current = (await getPool(tx, pool.id, forUpdate(db)))!;
    if (!open(current)) throw new PoolError('PAYMENT_WINDOW_CLOSED'); // closed while we were re-checking
    const r = await tx.run("UPDATE members SET state = 'PAID', quoted_paise = ?, solo_paise = ? WHERE id = ? AND state = 'AWAITING_PAYMENT'", [price.charge, price.solo, member.id]);
    if (!r.changes) {
      if ((await getMember(tx, member.id))?.state === 'PAID') return current.state;
      throw new PoolError('PAYMENT_WINDOW_CLOSED');
    }
    return (await lockIfSettled(tx, current, nowIso(p.now ?? simNow()))) ? 'LOCKED' : current.state;
  });
  publishPool(pool.id);
  return result(poolState, price.charge);
}

export interface SoloResult { memberId: string; orderId: string; memberState: 'PAID'; totalPaise: number; mode: 'SOLO'; simulated: true }

export async function confirmSolo(db: Db, gateway: LlmGateway, p: ConfirmParams): Promise<SoloResult> {
  const { member, pool } = await ownMember(db, p);
  const existing = async () =>
    (await db.query<{ id: string; total_paise: number | string }>("SELECT id, total_paise FROM orders WHERE member_id = ? AND mode = 'SOLO'", [member.id]))[0];
  const result = (orderId: string, totalPaise: number): SoloResult =>
    ({ memberId: member.id, orderId, memberState: 'PAID', totalPaise, mode: 'SOLO', simulated: true });
  const done = await existing();
  if (done) return result(done.id, Number(done.total_paise));
  if (member.state !== 'SOLO_OFFERED') throw new PoolError('NO_SOLO_OFFER');

  // Rebuilds the single-user cart. place_food_order is deliberately never called.
  const price = await recheck(db, gateway, p, member, pool, 'SOLO_OFFERED');
  const orderId = randomUUID();
  const raced = await db.transaction(async (tx) => {
    const r = await tx.run("UPDATE members SET state = 'PAID', quoted_paise = ?, solo_paise = ? WHERE id = ? AND state = 'SOLO_OFFERED'", [price.charge, price.solo, member.id]);
    if (!r.changes) {
      // A parallel confirm may have won: return its order rather than an error.
      const won = (await tx.query<{ id: string; total_paise: number | string }>("SELECT id, total_paise FROM orders WHERE member_id = ? AND mode = 'SOLO'", [member.id]))[0];
      if (won) return won;
      throw new PoolError('NO_SOLO_OFFER');
    }
    await tx.run(
      "INSERT INTO orders (id, user_id, member_id, total_paise, mode, state, created_at) VALUES (?, ?, ?, ?, 'SOLO', 'CONFIRMED', ?)",
      [orderId, p.userId, member.id, price.charge, nowIso(p.now ?? simNow())],
    );
    return null;
  });
  if (raced) return result(raced.id, Number(raced.total_paise));
  publishPool(pool.id);
  return result(orderId, price.charge);
}
