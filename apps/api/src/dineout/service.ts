/** Dineout discovery, quiet-hour suggestions and the explicit, gated booking confirm. */
import { randomUUID } from 'node:crypto';
import { TABLE_CAP } from '@pocketloop/shared';
import { z } from 'zod';
import { computeWallet } from '../coins/ledger';
import type { Db, Queryable } from '../db/client';
import type { ManagedSwiggyGateway } from '../mcp/gateway';
import { SwiggyError } from '../mcp/types';
import { simNow } from '../pools/clock';
import { PoolError } from '../pools/errors';
import { assertVerifiedCrewUser, bookingView, crewIdentities, redemptionView, requireMember } from './crews';
import { releaseBooking, reserveCoins } from './redemptions';

export type DineoutGateway = Pick<ManagedSwiggyGateway, 'call' | 'callAsLlm'>;
type J = Record<string, any>;
export const ATTRIBUTION = { text: 'Powered by Dineout', provider: 'dineout' } as const;

export async function searchDineout(gateway: DineoutGateway, userId: string, p: { latitude: number; longitude: number; query?: string }) {
  const res = (await gateway.callAsLlm(userId, 'dineout', 'search_restaurants_dineout', { latitude: p.latitude, longitude: p.longitude, query: p.query ?? '' })) as J;
  const restaurants: J[] = Array.isArray(res?.restaurants) ? res.restaurants : [];
  const top = await Promise.all(restaurants.slice(0, 3).map(async (r) => {
    try { return { ...r, details: await gateway.callAsLlm(userId, 'dineout', 'get_restaurant_details', { restaurantId: r.restaurantId }) }; }
    catch { return r; } // enrichment is best-effort
  }));
  return { restaurants: [...top, ...restaurants.slice(3)], count: restaurants.length, attribution: ATTRIBUTION };
}

const minutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0); };
/** Off-peak: 14:30-18:30 or 21:30 onwards, or flagged `quietHour` by Dineout. */
export function quietRationale(slot: J): string | null {
  const t = typeof slot.time === 'string' && /^\d{1,2}:\d{2}$/.test(slot.time) ? minutes(slot.time) : null;
  if (t !== null && t >= 870 && t <= 1110) return 'Off-peak afternoon: tables are easy to get and a small crew goes further.';
  if (t !== null && t >= 1290) return 'Late-evening lull: quieter room and better odds the table is accepted.';
  if (slot.quietHour === true) return 'Dineout marks this as a quiet hour: easier acceptance and better value for a crew.';
  return null;
}

export async function getDineoutSlots(gateway: DineoutGateway, userId: string, p: { restaurantId: string; date: string; latitude: number; longitude: number; guestCount?: number }) {
  const args: J = { restaurantId: p.restaurantId, date: p.date, latitude: p.latitude, longitude: p.longitude };
  if (p.guestCount) args.guestCount = p.guestCount;
  const res = (await gateway.callAsLlm(userId, 'dineout', 'get_available_slots', args)) as J;
  const slots = (Array.isArray(res?.slots) ? res.slots : []).map((s: J) => {
    const why = quietRationale(s);
    return { ...s, recommendedQuietHour: why !== null, ...(why ? { quietHourRationale: why } : {}) };
  });
  const weekend = [0, 6].includes(new Date(`${p.date}T12:00:00Z`).getUTCDay());
  return { ...res, slots, weekend, empty: slots.length === 0, attribution: ATTRIBUTION };
}

export const BookSchema = z.object({
  crewId: z.string().min(1).max(64),
  restaurantId: z.string().min(1).max(64),
  restaurantName: z.string().trim().min(1).max(100),
  slotId: z.string().min(1).max(64),
  itemId: z.string().min(1).max(64).optional(),
  reservationTime: z.string().datetime({ offset: true }),
  guestCount: z.number().int().min(1).max(20),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  coinAllocations: z.array(z.object({ userId: z.string().min(1).max(64), coins: z.number().int().min(1) })).max(20).optional(),
}).refine((b) => !b.coinAllocations || new Set(b.coinAllocations.map((a) => a.userId)).size === b.coinAllocations.length, { message: 'duplicate member in coinAllocations' });
export type BookParams = z.input<typeof BookSchema>;

/** Explicit allocations are validated strictly; with none given, approved pledges fill the table up to the cap. */
async function resolveAllocations(tx: Queryable, crewId: string, explicit: { userId: string; coins: number }[] | undefined, now: string) {
  const members = await tx.query<{ user_id: string; approved_coins: number | string }>(
    'SELECT user_id, approved_coins FROM crew_members WHERE crew_id = ? ORDER BY approved_at ASC, user_id ASC', [crewId]);
  const approved = new Map(members.map((m) => [m.user_id, Number(m.approved_coins)]));
  if (explicit) {
    const total = explicit.reduce((n, a) => n + a.coins, 0);
    if (total > TABLE_CAP) throw new PoolError('TABLE_CAP_EXCEEDED', 400, { tableCap: TABLE_CAP, requested: total });
    for (const a of explicit) {
      if (!approved.has(a.userId)) throw new PoolError('NOT_CREW_MEMBER', 403);
      if (a.coins > approved.get(a.userId)!) throw new PoolError('COINS_NOT_APPROVED', 400, {});
      const { availableCoins } = await computeWallet(tx, a.userId, now); // live: catches balances driven negative by a refund
      if (availableCoins < a.coins) throw new PoolError('INSUFFICIENT_COINS', 400, { availableCoins: Math.max(0, availableCoins) });
    }
    return explicit;
  }
  const out: { userId: string; coins: number }[] = [];
  let left = TABLE_CAP;
  for (const m of members) {
    if (left <= 0) break;
    const { availableCoins } = await computeWallet(tx, m.user_id, now);
    const coins = Math.min(Number(m.approved_coins), Math.max(0, availableCoins), left);
    if (coins > 0) { out.push({ userId: m.user_id, coins }); left -= coins; }
  }
  return out;
}

const realBookingsOn = () => process.env.ALLOW_REAL_BOOKINGS === 'true' && (process.env.SWIGGY_MODE ?? 'mock') !== 'mock';
const istDate = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** The ONLY caller of book_table (never reachable by the LLM). Simulated unless real bookings are explicitly enabled. */
export async function bookDineoutTable(db: Db, gateway: DineoutGateway, userId: string, raw: unknown, now = simNow().toISOString()) {
  const p = BookSchema.parse(raw);
  await assertVerifiedCrewUser(db, userId);
  const real = realBookingsOn();
  const bookingId = randomUUID();
  const slot = {
    restaurantId: p.restaurantId, restaurantName: p.restaurantName, slotId: p.slotId, itemId: p.itemId ?? null,
    reservationTime: p.reservationTime, guestCount: p.guestCount, latitude: p.latitude, longitude: p.longitude,
  };

  // Step 1 (one transaction): validate, create the booking and RESERVE coins. Nothing is spent yet.
  const simId = `sim_bk_${randomUUID()}`;
  const reserved = await db.transaction(async (tx) => {
    await requireMember(tx, p.crewId, userId);
    const allocs = await resolveAllocations(tx, p.crewId, p.coinAllocations, now);
    await tx.run('INSERT INTO bookings (id, crew_id, slot_json, status, swiggy_order_id, simulated) VALUES (?, ?, ?, ?, ?, ?)',
      [bookingId, p.crewId, JSON.stringify(slot), real ? 'PENDING' : 'CONFIRMED', real ? null : simId, real ? 0 : 1]);
    for (const a of allocs) if (a.coins > 0) await reserveCoins(tx, bookingId, a.userId, a.coins, now);
    return allocs;
  });
  const totalCoins = reserved.reduce((n, a) => n + a.coins, 0);
  const finish = async (status: string, orderId: string | null, message?: string) => {
    const row = (await db.query<any>('SELECT id, crew_id, slot_json, status, swiggy_order_id, simulated FROM bookings WHERE id = ?', [bookingId]))[0];
    const reds = await db.query<{ user_id: string; coins: number | string; state: string }>('SELECT user_id, coins, state FROM redemptions WHERE booking_id = ? ORDER BY user_id', [bookingId]);
    const ids = await crewIdentities(db, p.crewId, userId);
    return {
      booking: bookingView({ ...row, status, swiggy_order_id: orderId }), totalCoins,
      redemptions: reds.map((r) => redemptionView(r, ids)),
      attribution: ATTRIBUTION, ...(message ? { message } : {}),
    };
  };
  if (!real) return finish('CONFIRMED', simId);

  // Step 2 (real only): ONE book_table attempt. No blind retry: a timeout may still have produced a booking.
  try {
    const out = (await gateway.call(userId, 'dineout', 'book_table', {
      restaurantId: p.restaurantId, slotId: p.slotId, itemId: p.itemId, date: istDate(p.reservationTime),
      reservationTime: p.reservationTime, guestCount: p.guestCount, latitude: p.latitude, longitude: p.longitude,
    })) as J;
    const orderId = String(out?.orderId ?? out?.order_id ?? out?.booking_id ?? out?.bookingId ?? '') || null;
    if (!orderId) {
      await db.run("UPDATE bookings SET status = 'UNCONFIRMED' WHERE id = ?", [bookingId]);
      return finish('UNCONFIRMED', null, 'We did not get a booking confirmation back. Please check the Swiggy app before trying again; your coins stay reserved until you confirm or cancel.');
    }
    await db.run("UPDATE bookings SET status = 'CONFIRMED', swiggy_order_id = ? WHERE id = ?", [orderId, bookingId]);
    return finish('CONFIRMED', orderId);
  } catch (e) {
    const unsure = e instanceof SwiggyError && /TIMEOUT|TIMED_OUT/i.test(`${e.code} ${e.message}`);
    if (unsure) {
      await db.run("UPDATE bookings SET status = 'UNCONFIRMED' WHERE id = ?", [bookingId]);
      return finish('UNCONFIRMED', null, 'The booking request timed out. Please check the Swiggy app to see whether the table was booked; do not book again until you have.');
    }
    await db.transaction((tx) => releaseBooking(tx, bookingId, 'FAILED', now)); // definite failure: coins go back
    throw e;
  }
}
