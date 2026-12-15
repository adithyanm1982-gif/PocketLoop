/** Drop Crews (opt-in). Privacy (F7): summaries never expose any member's food orders, items or spend. */
import { randomBytes, randomUUID } from 'node:crypto';
import { TABLE_CAP } from '@pocketloop/shared';
import { loadUser } from '../auth/middleware';
import { computeWallet } from '../coins/ledger';
import type { Db, Queryable } from '../db/client';
import { simNow } from '../pools/clock';
import { PoolError } from '../pools/errors';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const makeCode = () => Array.from(randomBytes(6), (b) => ALPHABET[b % ALPHABET.length]).join('');

export type CrewRow = { id: string; name: string; invite_code: string };
export const crewView = (c: CrewRow) => ({ id: c.id, name: c.name, inviteCode: c.invite_code });

/** Defence in depth: routes use requireVerifiedCrewUser, services re-check. */
export async function assertVerifiedCrewUser(db: Queryable, userId: string): Promise<void> {
  const u = await loadUser(db as Db, userId);
  if (!u || !u.verified_at || Number(u.crew_consent) !== 1) throw new PoolError('CONSENT_OR_VERIFICATION_REQUIRED', 403);
}

export async function requireCrew(db: Queryable, crewId: string): Promise<CrewRow> {
  const c = (await db.query<CrewRow>('SELECT id, name, invite_code FROM crews WHERE id = ?', [crewId]))[0];
  if (!c) throw new PoolError('CREW_NOT_FOUND', 404);
  return c;
}

export async function requireMember(db: Queryable, crewId: string, userId: string) {
  const crew = await requireCrew(db, crewId);
  const m = (await db.query<{ approved_coins: number | string }>(
    'SELECT approved_coins FROM crew_members WHERE crew_id = ? AND user_id = ?', [crewId, userId],
  ))[0];
  if (!m) throw new PoolError('NOT_CREW_MEMBER', 403);
  return { crew, approvedCoins: Number(m.approved_coins) };
}

export async function createCrew(db: Db, userId: string, name: string) {
  await assertVerifiedCrewUser(db, userId);
  const clean = name.trim();
  if (!clean || clean.length > 50) throw new PoolError('INVALID_CREW_NAME', 400);
  return db.transaction(async (tx) => {
    const id = randomUUID();
    for (let i = 0; i < 10; i++) {
      const code = makeCode();
      const r = await tx.run('INSERT INTO crews (id, name, invite_code) VALUES (?, ?, ?) ON CONFLICT (invite_code) DO NOTHING', [id, clean, code]);
      if (r.changes === 0) continue;
      await tx.run('INSERT INTO crew_members (crew_id, user_id, approved_coins) VALUES (?, ?, 0)', [id, userId]);
      return { crew: crewView({ id, name: clean, invite_code: code }) };
    }
    throw new PoolError('INVITE_CODE_UNAVAILABLE', 503);
  });
}

export async function joinCrewByCode(db: Db, userId: string, inviteCode: string) {
  await assertVerifiedCrewUser(db, userId);
  const crew = (await db.query<CrewRow>('SELECT id, name, invite_code FROM crews WHERE invite_code = ?', [inviteCode.trim().toUpperCase()]))[0];
  if (!crew) throw new PoolError('CREW_NOT_FOUND', 404);
  await db.run('INSERT INTO crew_members (crew_id, user_id, approved_coins) VALUES (?, ?, 0) ON CONFLICT DO NOTHING', [crew.id, userId]);
  return { crew: crewView(crew) };
}

/** The caller pledges `coins` of their OWN balance. Only the owner can set their number. */
export async function approveCrewCoins(db: Db, userId: string, crewId: string, coins: number, now = simNow().toISOString()) {
  await assertVerifiedCrewUser(db, userId);
  if (!Number.isInteger(coins) || coins < 0) throw new PoolError('INVALID_COINS', 400);
  return db.transaction(async (tx) => {
    await requireMember(tx, crewId, userId);
    if (coins > 0) {
      const { availableCoins } = await computeWallet(tx, userId, now);
      if (availableCoins <= 0 || coins > availableCoins) throw new PoolError('INSUFFICIENT_COINS', 400, { availableCoins: Math.max(0, availableCoins) });
    } // coins = 0 withdraws the pledge and is always allowed
    await tx.run('UPDATE crew_members SET approved_coins = ?, approved_at = ? WHERE crew_id = ? AND user_id = ?', [coins, now, crewId, userId]);
    return { crewId, approvedCoins: coins, approvedAt: now };
  });
}

export const bookingView = (b: { id: string; crew_id: string; slot_json: string; status: string; swiggy_order_id: string | null; simulated: number | string }) => ({
  id: b.id, crewId: b.crew_id, status: b.status, simulated: Number(b.simulated) === 1, swiggyOrderId: b.swiggy_order_id,
  slot: JSON.parse(b.slot_json) as Record<string, unknown>,
});

/** Privacy: peers' internal user ids never leave the server. Self is "You"; peers are "Member 2", "Member 3", ... (stable order). */
export type CrewIdentity = { handle: string; isSelf: boolean };
export async function crewIdentities(db: Queryable, crewId: string, selfId: string): Promise<Map<string, CrewIdentity>> {
  const rows = await db.query<{ user_id: string }>('SELECT user_id FROM crew_members WHERE crew_id = ? ORDER BY user_id', [crewId]);
  const out = new Map<string, CrewIdentity>();
  let n = 2;
  for (const r of rows) out.set(r.user_id, r.user_id === selfId ? { handle: 'You', isSelf: true } : { handle: `Member ${n++}`, isSelf: false });
  return out;
}
export type RedemptionRow = { user_id: string; coins: number | string; state: string };
/** `userId` is present ONLY for the caller's own row; it is omitted (undefined) for peers. */
export const redemptionView = (r: RedemptionRow, ids: Map<string, CrewIdentity>, extra: { bookingId?: string } = {}) => {
  const who = ids.get(r.user_id) ?? { handle: 'Member', isSelf: false };
  return { ...extra, ...(who.isSelf ? { userId: r.user_id } : {}), isSelf: who.isSelf, handle: who.handle, coins: Number(r.coins), state: r.state };
};

/** Members see anonymized handles + their own pledges only. No orders, items or spend are ever read here. */
export async function getCrewSummary(db: Queryable, userId: string, crewId: string) {
  await assertVerifiedCrewUser(db, userId);
  const { crew } = await requireMember(db, crewId, userId);
  const members = await db.query<{ user_id: string; approved_coins: number | string; approved_at: string | null }>(
    'SELECT user_id, approved_coins, approved_at FROM crew_members WHERE crew_id = ? ORDER BY user_id', [crewId],
  );
  const ids = await crewIdentities(db, crewId, userId);
  const total = members.reduce((n, m) => n + Number(m.approved_coins), 0);
  const bookings = await db.query<Parameters<typeof bookingView>[0]>(
    'SELECT id, crew_id, slot_json, status, swiggy_order_id, simulated FROM bookings WHERE crew_id = ? ORDER BY id', [crewId],
  );
  const redemptions = bookings.length
    ? await db.query<{ booking_id: string; user_id: string; coins: number | string; state: string }>(
        `SELECT booking_id, user_id, coins, state FROM redemptions WHERE booking_id IN (${bookings.map(() => '?').join(',')}) ORDER BY booking_id, user_id`,
        bookings.map((b) => b.id),
      )
    : [];
  return {
    crew: crewView(crew),
    members: members.map((m) => ({
      ...(m.user_id === userId ? { userId: m.user_id } : {}),
      handle: ids.get(m.user_id)!.handle,
      isSelf: m.user_id === userId,
      approvedCoins: Number(m.approved_coins),
      approvedAt: m.approved_at,
    })),
    totalApprovedCoins: total,
    usableCoinsForTable: Math.min(total, TABLE_CAP),
    tableCap: TABLE_CAP,
    bookings: bookings.map(bookingView),
    redemptions: redemptions.map((r) => redemptionView(r, ids, { bookingId: r.booking_id })),
  };
}

export async function listUserCrews(db: Queryable, userId: string) {
  await assertVerifiedCrewUser(db, userId);
  const ids = await db.query<{ crew_id: string }>('SELECT crew_id FROM crew_members WHERE user_id = ? ORDER BY crew_id', [userId]);
  const crews = [];
  for (const { crew_id } of ids) crews.push(await getCrewSummary(db, userId, crew_id));
  return { crews };
}
