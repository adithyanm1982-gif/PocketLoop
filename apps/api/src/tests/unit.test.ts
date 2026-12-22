import { world, addUser, rows } from './helpers';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COIN_EXPIRY_DAYS, MIN_BILL_PAISE, PoolStateSchema, TABLE_CAP, nowIso } from '@pocketloop/shared';
import { addDays, computeWallet, grantCoins, onPoolClosed } from '../coins/ledger';
import { approveCrewCoins, createCrew, joinCrewByCode } from '../dineout/crews';
import { settleBookingBill } from '../dineout/redemptions';
import { bookDineoutTable } from '../dineout/service';
import type { Db } from '../db/client';

const NOW = '2026-12-14T10:00:00.000Z';

async function closedPool(db: Db, id: string, delivered: number, lateMin: number) {
  const arrived = new Date(Date.parse(NOW) + lateMin * 60_000).toISOString();
  await db.run("INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline, promised_at, arrived_at) VALUES (?, 'k', 'r', 'CLOSED', ?, ?, ?, ?)", [id, NOW, NOW, NOW, arrived]);
  for (let i = 0; i < delivered; i++) {
    await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, ?, ?, '[]', 1, 'SOLO', 'DELIVERED')", [`${id}m${i}`, id, `${id}u${i}`]);
  }
  await onPoolClosed(db, id, NOW);
  return (await computeWallet(db, `${id}u0`, NOW)).availableCoins;
}

test('coin tiers for 2 to 6 delivered orders', async () => {
  const w = await world();
  for (const [n, coins] of [[2, 0], [3, 5], [4, 5], [5, 10], [6, 10]] as const) assert.equal(await closedPool(w.db, `p${n}`, n, 0), coins, `${n} orders`);
  await w.close();
});

test('late bonus starts after minute 15', async () => {
  const w = await world();
  assert.equal(await closedPool(w.db, 'on', 3, 15), 5);
  assert.equal(await closedPool(w.db, 'late', 3, 16), 10);
  await w.close();
});

test('coins live for 30 days', async () => {
  const w = await world(1);
  assert.equal(COIN_EXPIRY_DAYS, 30);
  await grantCoins(w.db, { userId: 'u1', amount: 5, kind: 'DROP', refKey: 'x', expiresAt: addDays(NOW, COIN_EXPIRY_DAYS), createdAt: NOW });
  assert.equal((await computeWallet(w.db, 'u1', addDays(NOW, 29))).availableCoins, 5);
  assert.equal((await computeWallet(w.db, 'u1', addDays(NOW, 30))).availableCoins, 0);
  await w.close();
});

test('200-coin table cap and Rs 1,000 minimum bill', async () => {
  const w = await world();
  assert.equal(TABLE_CAP, 200);
  assert.equal(MIN_BILL_PAISE, 100_000);
  for (const id of ['a', 'b']) {
    await addUser(w.db, id);
    await grantCoins(w.db, { userId: id, amount: 150, kind: 'DROP', refKey: id, expiresAt: null, createdAt: nowIso() });
  }
  const { crew } = await createCrew(w.db, 'a', 'Cap');
  await joinCrewByCode(w.db, 'b', crew.inviteCode);
  for (const id of ['a', 'b']) await approveCrewCoins(w.db, id, crew.id, 150);
  const body = { crewId: crew.id, restaurantId: 'dn_terrace_kitchen', restaurantName: 'T', slotId: 's', reservationTime: '2026-12-19T13:30:00+05:30', guestCount: 2, latitude: 13, longitude: 80 };
  await assert.rejects(bookDineoutTable(w.db, w.gw, 'a', { ...body, coinAllocations: [{ userId: 'a', coins: 150 }, { userId: 'b', coins: 51 }] }), { code: 'TABLE_CAP_EXCEEDED' });
  const booked = await bookDineoutTable(w.db, w.gw, 'a', body);
  assert.equal(booked.totalCoins, 200);
  await assert.rejects(settleBookingBill(w.db, 'a', booked.booking.id, 99_999), { code: 'MIN_BILL_NOT_MET' });
  assert.ok((await rows(w.db, 'SELECT state FROM redemptions')).every((r) => r.state === 'RESERVED'));
  assert.equal((await settleBookingBill(w.db, 'a', booked.booking.id, 100_000)).booking.status, 'COMPLETED');
  await w.close();
});

test('pool states match Section 6.2', () => {
  assert.deepEqual(PoolStateSchema.options, ['OPEN', 'PAYING', 'LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED', 'CLOSED', 'UNFILLED']);
});
