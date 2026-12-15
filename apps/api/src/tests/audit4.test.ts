import assert from 'node:assert/strict';
import { test } from 'node:test';
import { world, rows, addUser, type J } from './helpers';
import { addDays, computeWallet, grantCoins } from '../coins/ledger';
import { bookDineoutTable } from '../dineout/service';
import { markBookingCancelled, settleBookingBill } from '../dineout/redemptions';
import { requireAdminDemo } from '../pools/admin';

const T0 = '2026-01-01T00:00:00.000Z';
const at = (days: number) => addDays(T0, days);
const grant = (w: any, userId: string, amount: number, kind: any, refKey: string, createdAt: string, expiresAt: string | null) =>
  grantCoins(w.db, { userId, amount, kind, refKey, expiresAt, createdAt });
const crewUser = (w: any, id: string) => w.db.run('UPDATE users SET crew_consent = 1 WHERE id = ?', [id]);

test('FIFO consumes the earliest-EXPIRING grant first, not the earliest-created one', async () => {
  const w = await world(1);
  await grant(w, 'u1', 10, 'DROP', 'drop:p1:m1', at(0), at(30));
  await grant(w, 'u1', 5, 'RELEASED', 'rel:bkX:u1', at(1), at(10)); // created later, expires sooner
  await grant(w, 'u1', -5, 'USED', 'used:bkY:u1', at(2), null);
  const wal = await computeWallet(w.db, 'u1', at(2));
  assert.equal(wal.availableCoins, 10);
  assert.equal(wal.expiringSoonCoins, 0, 'the sooner-expiring lot was the one consumed');
  assert.equal((await computeWallet(w.db, 'u1', at(12))).availableCoins, 10, 'the 30-day lot is still intact after the 10-day expiry');
  await w.close();
});

test('expired grants never count; negative balance after reversal blocks nothing but is reported', async () => {
  const w = await world(1);
  await grant(w, 'u1', 5, 'DROP', 'drop:p1:m1', at(0), at(30));
  assert.equal((await computeWallet(w.db, 'u1', at(30))).availableCoins, 0);
  await grant(w, 'u1', -8, 'USED', 'used:bkZ:u1', at(1), null);
  assert.equal((await computeWallet(w.db, 'u1', at(2))).availableCoins, -3);
  await w.close();
});

test('append-only: no code path updates or deletes coin_entries amounts', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && !p.includes('tests') && !p.includes('selftest') && !p.includes('seed-demo') ? [p] : [];
  });
  for (const f of walk(join(import.meta.dirname, '..'))) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /UPDATE\s+coin_entries|DELETE\s+FROM\s+coin_entries/i, f);
  }
});

test('settlement after a reserved lot expired does not charge a second set of coins', async () => {
  const w = await world(1);
  await crewUser(w, 'u1');
  await grant(w, 'u1', 20, 'DROP', 'drop:p1:m1', at(0), at(5));   // will lapse
  await grant(w, 'u1', 7, 'DROP', 'drop:p2:m2', at(1), at(30));   // unrelated, must stay intact
  await w.db.run("INSERT INTO crews (id, name, invite_code) VALUES ('c1','Crew','ABCDEF')");
  await w.db.run("INSERT INTO crew_members (crew_id, user_id, approved_coins) VALUES ('c1','u1',20)");
  const bk = await bookDineoutTable(w.db, w.gw as any, 'u1', {
    crewId: 'c1', restaurantId: 'dn_cafe_quietude', restaurantName: 'Cafe', slotId: 's1',
    reservationTime: '2026-01-10T13:00:00+05:30', guestCount: 2, latitude: 12.9, longitude: 80.2,
    coinAllocations: [{ userId: 'u1', coins: 20 }],
  }, at(2));
  assert.equal((await computeWallet(w.db, 'u1', at(2))).availableCoins, 7);
  await settleBookingBill(w.db, 'u1', bk.booking.id, 150000, at(8)); // lot expired at day 5
  assert.equal((await computeWallet(w.db, 'u1', at(8))).availableCoins, 7, 'unrelated coins untouched');
  await w.close();
});

test('cancel restores original expiry (expired lots stay expired)', async () => {
  const w = await world(1);
  await crewUser(w, 'u1');
  await grant(w, 'u1', 20, 'DROP', 'drop:p1:m1', at(0), at(5));
  await w.db.run("INSERT INTO crews (id, name, invite_code) VALUES ('c1','Crew','ABCDEF')");
  await w.db.run("INSERT INTO crew_members (crew_id, user_id, approved_coins) VALUES ('c1','u1',20)");
  const bk = await bookDineoutTable(w.db, w.gw as any, 'u1', {
    crewId: 'c1', restaurantId: 'r', restaurantName: 'Cafe', slotId: 's1', reservationTime: '2026-01-10T13:00:00+05:30',
    guestCount: 2, latitude: 12.9, longitude: 80.2, coinAllocations: [{ userId: 'u1', coins: 20 }],
  }, at(1));
  await markBookingCancelled(w.db, 'u1', bk.booking.id, at(2));
  assert.equal((await computeWallet(w.db, 'u1', at(3))).availableCoins, 20);
  assert.equal((await computeWallet(w.db, 'u1', at(6))).availableCoins, 0);
  await w.close();
});

test('slots response flags weekend dates', async () => {
  const w = await world(1);
  const sat = await w.http('GET', '/dineout/slots?restaurantId=dn_cafe_quietude&date=2026-12-19&latitude=12.9&longitude=80.2', 'u1');
  const mon = await w.http('GET', '/dineout/slots?restaurantId=dn_cafe_quietude&date=2026-12-21&latitude=12.9&longitude=80.2', 'u1');
  assert.equal(sat.body.weekend, true);
  assert.equal(mon.body.weekend, false);
  await w.close();
});

test('requireAdminDemo: mock ok, production always blocked, live needs ALLOW_DEMO_ADMIN + header', async () => {
  const env = { ...process.env };
  const call = async (headers: Record<string, string>) => {
    let code = 0;
    const reply: any = { code(c: number) { code = c; return { send: () => 'sent' }; } };
    const r = await requireAdminDemo({ headers } as any, reply);
    return r === undefined ? 200 : code;
  };
  try {
    process.env.SWIGGY_MODE = 'mock'; process.env.NODE_ENV = 'test';
    assert.equal(await call({}), 200);
    process.env.NODE_ENV = 'production';
    assert.equal(await call({ 'x-admin-demo': 'true' }), 403);
    process.env.NODE_ENV = 'test'; process.env.SWIGGY_MODE = 'staging';
    delete process.env.ALLOW_DEMO_ADMIN;
    assert.equal(await call({ 'x-admin-demo': 'true' }), 403);
    process.env.ALLOW_DEMO_ADMIN = 'true';
    assert.equal(await call({}), 403);
    assert.equal(await call({ 'x-admin-demo': 'true' }), 200);
  } finally {
    for (const k of ['SWIGGY_MODE', 'NODE_ENV', 'ALLOW_DEMO_ADMIN']) env[k] === undefined ? delete process.env[k] : (process.env[k] = env[k]);
  }
});

test('crew API never leaks peer userIds: userId only for self, anonymized sequential handles', async () => {
  const w = await world();
  const ids = ['zz_user_a_1111', 'zz_user_b_2222', 'zz_user_c_3333']; // sorted order == member order
  for (const id of ids) {
    await addUser(w.db, id);
    await grant(w, id, 100, 'DROP', `drop:${id}`, T0, null);
  }
  const created = await w.http('POST', '/crews', ids[0]!, { name: 'Privacy' });
  const crew = created.body.crew;
  for (const id of ids.slice(1)) assert.equal((await w.http('POST', '/crews/join', id, { inviteCode: crew.inviteCode })).status, 200);
  for (const id of ids) assert.equal((await w.http('POST', `/crews/${crew.id}/coins`, id, { coins: 60 })).status, 200);

  const booked = await w.http('POST', '/dineout/book', ids[0]!, {
    crewId: crew.id, restaurantId: 'dn_terrace_kitchen', restaurantName: 'T', slotId: 's1',
    reservationTime: '2026-12-19T13:30:00+05:30', guestCount: 3, latitude: 13, longitude: 80,
  });
  assert.equal(booked.status, 200, booked.raw);
  assert.equal(booked.body.totalCoins, 180, 'server-side auto-allocation is unchanged');

  const noPeerIds = (raw: string, self: string) => {
    for (const id of ids) if (id !== self) assert.ok(!raw.includes(id), `peer id ${id} leaked to ${self}`);
  };
  const checkRedemptions = (list: J[], self: string) => {
    assert.equal(list.length, 3);
    assert.equal(list.filter((r) => r.isSelf).length, 1);
    for (const r of list) {
      if (r.isSelf) { assert.equal(r.userId, self); assert.equal(r.handle, 'You'); }
      else { assert.equal(r.userId, undefined); assert.ok('isSelf' in r && /^Member [23]$/.test(r.handle)); }
      assert.equal(r.coins, 60);
    }
  };

  for (const self of ids) {
    const peers = ids.filter((id) => id !== self);
    const list = await w.http('GET', '/crews', self);
    const one = await w.http('GET', `/crews/${crew.id}`, self);
    assert.equal(list.status, 200); assert.equal(one.status, 200);
    for (const res of [list, one]) {
      noPeerIds(res.raw, self);
      const summary = res === list ? res.body.crews[0] : res.body;
      assert.equal(summary.members.length, 3);
      assert.deepEqual(summary.members.filter((m: J) => 'userId' in m).map((m: J) => m.userId), [self], 'userId only for self');
      assert.deepEqual(summary.members.map((m: J) => m.isSelf), ids.map((id) => id === self));
      const mine = summary.members.find((m: J) => m.isSelf);
      assert.equal(mine.handle, 'You');
      assert.deepEqual(summary.members.filter((m: J) => !m.isSelf).map((m: J) => m.handle), ['Member 2', 'Member 3']);
      assert.equal(peers.length, 2);
      for (const m of summary.members) assert.equal(m.approvedCoins, 60);
      checkRedemptions(summary.redemptions, self);
    }
  }
  // Booking-time responses are network responses too.
  noPeerIds(booked.raw, ids[0]!);
  checkRedemptions(booked.body.redemptions, ids[0]!);

  // Settle and cancel (second booking) as a peer: same rules.
  const settled = await w.http('POST', `/dineout/bookings/${booked.body.booking.id}/settle`, ids[1]!, { billPaise: 120_000 });
  assert.equal(settled.status, 200, settled.raw);
  noPeerIds(settled.raw, ids[1]!);
  checkRedemptions(settled.body.redemptions, ids[1]!);
  const second = await w.http('POST', '/dineout/book', ids[2]!, {
    crewId: crew.id, restaurantId: 'dn_terrace_kitchen', restaurantName: 'T', slotId: 's2',
    reservationTime: '2026-12-20T13:30:00+05:30', guestCount: 3, latitude: 13, longitude: 80,
  });
  assert.equal(second.status, 200, second.raw);
  const cancelled = await w.http('POST', `/dineout/bookings/${second.body.booking.id}/cancel`, ids[2]!, {});
  assert.equal(cancelled.status, 200, cancelled.raw);
  noPeerIds(cancelled.raw, ids[2]!);
  for (const r of cancelled.body.redemptions) assert.ok(r.isSelf ? r.userId === ids[2] : r.userId === undefined);

  // Error bodies do not echo peers either.
  const bad = await w.http('POST', '/dineout/book', ids[0]!, {
    crewId: crew.id, restaurantId: 'r', restaurantName: 'T', slotId: 's3', reservationTime: '2026-12-21T13:30:00+05:30',
    guestCount: 3, latitude: 13, longitude: 80, coinAllocations: [{ userId: ids[1]!, coins: 90 }],
  });
  assert.equal(bad.status, 400);
  assert.ok(!bad.raw.includes(ids[1]!));
  await w.close();
});
