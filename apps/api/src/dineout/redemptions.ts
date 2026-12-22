/**
 * Coin redemption lifecycle on top of the Phase 6 FIFO ledger:
 *   reserve (RESERVED, -coins) -> settle (RELEASED +coins at original expiry, then USED -coins)  or  cancel (RELEASED +coins).
 * Entries are append-only; ref_keys make every step idempotent.
 */
import { randomUUID } from 'node:crypto';
import { MIN_BILL_PAISE } from '@pocketloop/shared';
import { grantCoins, liveLots } from '../coins/ledger';
import type { Db, Queryable } from '../db/client';
import { simNow } from '../pools/clock';
import { PoolError } from '../pools/errors';
import { assertVerifiedCrewUser, bookingView, crewIdentities, redemptionView, requireMember } from './crews';

export interface Lot { coins: number; expiresAt: string | null }

/** Which grants (and expiries) would `coins` consume right now, oldest first. */
export async function planLots(db: Queryable, userId: string, coins: number, now: string): Promise<Lot[]> {
  const out: Lot[] = [];
  let need = coins;
  for (const lot of await liveLots(db, userId, now)) {
    if (need <= 0) break;
    const c = Math.min(lot.coins, need);
    out.push({ coins: c, expiresAt: lot.expiresAt });
    need -= c;
  }
  if (need > 0) throw new PoolError('INSUFFICIENT_COINS', 400, {});
  return out;
}

/** RESERVED redemption row + negative RESERVED ledger entry. Caller runs this inside a transaction. */
export async function reserveCoins(tx: Queryable, bookingId: string, userId: string, coins: number, now: string): Promise<void> {
  const lots = await planLots(tx, userId, coins, now);
  await tx.run('INSERT INTO redemptions (id, booking_id, user_id, coins, state, lots_json) VALUES (?, ?, ?, ?, ?, ?)',
    [randomUUID(), bookingId, userId, coins, 'RESERVED', JSON.stringify(lots)]);
  await grantCoins(tx, { userId, amount: -coins, kind: 'RESERVED', refKey: `res:${bookingId}:${userId}`, expiresAt: null, createdAt: now });
}

type Reserved = { id: string; user_id: string; coins: number | string; lots_json: string | null };

/** Positive RELEASED entries restoring each consumed lot's ORIGINAL expires_at (first keeps the plain ref_key). */
async function releaseEntries(tx: Queryable, bookingId: string, r: Reserved, now: string): Promise<void> {
  const coins = Number(r.coins);
  const lots: Lot[] = r.lots_json ? JSON.parse(r.lots_json) : [{ coins, expiresAt: null }];
  for (const [i, lot] of lots.entries()) {
    await grantCoins(tx, {
      userId: r.user_id, amount: lot.coins, kind: 'RELEASED', expiresAt: lot.expiresAt, createdAt: now,
      refKey: i === 0 ? `rel:${bookingId}:${r.user_id}` : `rel:${bookingId}:${r.user_id}:${i + 1}`,
    });
  }
}

const reservedFor = (tx: Queryable, bookingId: string) =>
  tx.query<Reserved>("SELECT id, user_id, coins, lots_json FROM redemptions WHERE booking_id = ? AND state = 'RESERVED' ORDER BY user_id", [bookingId]);

/** Used when a real booking attempt fails outright: hand the coins back and mark the booking FAILED. */
export async function releaseBooking(tx: Queryable, bookingId: string, status: 'CANCELLED' | 'FAILED', now: string): Promise<void> {
  for (const r of await reservedFor(tx, bookingId)) {
    await releaseEntries(tx, bookingId, r, now);
    await tx.run("UPDATE redemptions SET state = 'RELEASED' WHERE id = ?", [r.id]);
  }
  await tx.run('UPDATE bookings SET status = ? WHERE id = ?', [status, bookingId]);
}

type BookingRow = { id: string; crew_id: string; slot_json: string; status: string; swiggy_order_id: string | null; simulated: number | string };
async function loadBooking(tx: Queryable, userId: string, bookingId: string): Promise<BookingRow> {
  const b = (await tx.query<BookingRow>('SELECT id, crew_id, slot_json, status, swiggy_order_id, simulated FROM bookings WHERE id = ?', [bookingId]))[0];
  if (!b) throw new PoolError('BOOKING_NOT_FOUND', 404);
  await requireMember(tx, b.crew_id, userId);
  return b;
}
const redemptionList = async (tx: Queryable, bookingId: string, crewId: string, selfId: string) => {
  const ids = await crewIdentities(tx, crewId, selfId);
  return (await tx.query<{ user_id: string; coins: number | string; state: string }>('SELECT user_id, coins, state FROM redemptions WHERE booking_id = ? ORDER BY user_id', [bookingId]))
    .map((r) => redemptionView(r, ids));
};

/** Bill entry (simulator/admin). Under Rs 1,000 nothing changes and the coins stay RESERVED. */
export async function settleBookingBill(db: Db, userId: string, bookingId: string, billPaise: number, now = simNow().toISOString()) {
  await assertVerifiedCrewUser(db, userId);
  if (!Number.isInteger(billPaise) || billPaise < 0) throw new PoolError('INVALID_BILL', 400);
  return db.transaction(async (tx) => {
    const b = await loadBooking(tx, userId, bookingId);
    if (b.status === 'COMPLETED') throw new PoolError('BOOKING_ALREADY_SETTLED', 409);
    if (b.status !== 'CONFIRMED' && b.status !== 'UNCONFIRMED') throw new PoolError('BOOKING_NOT_SETTLEABLE', 409, { status: b.status });
    if (billPaise < MIN_BILL_PAISE) throw new PoolError('MIN_BILL_NOT_MET', 400, { minBillPaise: MIN_BILL_PAISE, billPaise });
    for (const r of await reservedFor(tx, bookingId)) {
      // RELEASED hands the reservation back at the original expiry; USED then debits it once. Net effect = one deduction.
      await releaseEntries(tx, bookingId, r, now);
      await grantCoins(tx, { userId: r.user_id, amount: -Number(r.coins), kind: 'USED', refKey: `used:${bookingId}:${r.user_id}`, expiresAt: null, createdAt: now });
      await tx.run("UPDATE redemptions SET state = 'USED' WHERE id = ?", [r.id]);
    }
    const slot = { ...JSON.parse(b.slot_json), billPaise };
    await tx.run("UPDATE bookings SET status = 'COMPLETED', slot_json = ? WHERE id = ?", [JSON.stringify(slot), bookingId]);
    return { booking: bookingView({ ...b, status: 'COMPLETED', slot_json: JSON.stringify(slot) }), redemptions: await redemptionList(tx, bookingId, b.crew_id, userId) };
  });
}

/** "Mark cancelled": coins return with their original expiry. Repeating it is a no-op. */
export async function markBookingCancelled(db: Db, userId: string, bookingId: string, now = simNow().toISOString()) {
  await assertVerifiedCrewUser(db, userId);
  return db.transaction(async (tx) => {
    const b = await loadBooking(tx, userId, bookingId);
    if (b.status === 'COMPLETED' || b.status === 'FAILED') throw new PoolError('BOOKING_NOT_CANCELLABLE', 409, { status: b.status });
    if (b.status !== 'CANCELLED') await releaseBooking(tx, bookingId, 'CANCELLED', now);
    return { booking: bookingView({ ...b, status: 'CANCELLED' }), redemptions: await redemptionList(tx, bookingId, b.crew_id, userId) };
  });
}
