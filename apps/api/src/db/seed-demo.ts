/** `npm run seed:demo`: deterministic, repeatable demo data. Mock mode only. */
import '../config'; // loads apps/api/.env and the root .env
import { pathToFileURL } from 'node:url';
import { COIN_EXPIRY_DAYS } from '@pocketloop/shared';
import { putBudget } from '../auth/budget';
import { isMock } from '../auth/config';
import { hashSwiggyRef } from '../auth/oauth';
import { addDays, grantCoins } from '../coins/ledger';
import { createDb, type Db } from './client';
import { migrate } from './schema';
import { seedPods } from '../pod/seed';

export const DEMO_INVITE = 'WKND26';
const STUDENT = 'student_1'; // matches the "Student 1" mock login button
const PEERS = ['sim_peer_1', 'sim_peer_2'];
const MATE = 'sim_crew_mate';
const CREW = 'sim_crew_weekend';

/** Removes demo users, admin-seeded students and the demo crew, then recreates them. */
export async function seedDemo(db: Db, now = new Date().toISOString()) {
  if (!isMock()) throw new Error('seed:demo only runs with SWIGGY_MODE=mock');
  const ref = (id: string) => (id === STUDENT ? hashSwiggyRef(`mock:${STUDENT}`) : `sim:${id}`);
  await db.transaction(async (tx) => {
    const users = (await tx.query<{ id: string }>(
      "SELECT id FROM users WHERE id IN (?, ?, ?, ?) OR swiggy_ref_hash = ? OR swiggy_ref_hash LIKE 'sim:%'",
      [STUDENT, ...PEERS, MATE, ref(STUDENT)],
    )).map((u) => u.id);
    for (const c of await tx.query<{ id: string }>('SELECT id FROM crews WHERE id = ? OR invite_code = ?', [CREW, DEMO_INVITE])) {
      for (const b of await tx.query<{ id: string }>('SELECT id FROM bookings WHERE crew_id = ?', [c.id])) {
        await tx.run('DELETE FROM redemptions WHERE booking_id = ?', [b.id]);
        for (const kind of ['res', 'rel', 'used']) await tx.run('DELETE FROM coin_entries WHERE ref_key LIKE ?', [`${kind}:${b.id}:%`]);
      }
      for (const t of ['bookings', 'crew_members']) await tx.run(`DELETE FROM ${t} WHERE crew_id = ?`, [c.id]);
      await tx.run('DELETE FROM crews WHERE id = ?', [c.id]);
    }
    for (const u of users) {
      // Pools that include a demo user are demo pools.
      for (const p of await tx.query<{ pool_id: string }>('SELECT DISTINCT pool_id FROM members WHERE user_id = ?', [u])) {
        await tx.run('DELETE FROM orders WHERE member_id IN (SELECT id FROM members WHERE pool_id = ?)', [p.pool_id]);
        await tx.run('DELETE FROM members WHERE pool_id = ?', [p.pool_id]);
        await tx.run('DELETE FROM pools WHERE id = ?', [p.pool_id]);
      }
      for (const t of ['tokens', 'budgets', 'redemptions', 'coin_entries', 'orders', 'crew_members']) await tx.run(`DELETE FROM ${t} WHERE user_id = ?`, [u]);
      await tx.run('DELETE FROM users WHERE id = ?', [u]);
    }
    for (const id of [STUDENT, ...PEERS, MATE]) {
      await tx.run('INSERT INTO users (id, swiggy_ref_hash, verified_at, hostel_block, gate, pool_consent, crew_consent) VALUES (?, ?, ?, ?, ?, 1, ?)',
        [id, ref(id), now, id === STUDENT ? 'Main Hostels' : 'Main Hostels (Simulated)', 'Main Gate', id === STUDENT || id === MATE ? 1 : 0]);
    }
    await tx.run('INSERT INTO crews (id, name, invite_code) VALUES (?, ?, ?)', [CREW, 'Weekend Crew (Simulated)', DEMO_INVITE]);
    await tx.run('INSERT INTO crew_members (crew_id, user_id, approved_coins) VALUES (?, ?, 0)', [CREW, STUDENT]);
    await tx.run('INSERT INTO crew_members (crew_id, user_id, approved_coins, approved_at) VALUES (?, ?, 40, ?)', [CREW, MATE, now]);
    await grantCoins(tx, { userId: MATE, amount: 40, kind: 'DROP', refKey: `demo:${MATE}`, expiresAt: addDays(now, COIN_EXPIRY_DAYS), createdAt: now });
  });
  await putBudget(db, STUDENT, 100_000);
  await seedPods(db, now); // idempotent Essentials catalog, so the demo matches the UI wording
  return { student: STUDENT, peers: PEERS, crewMate: MATE, inviteCode: DEMO_INVITE };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = await createDb();
  await migrate(db);
  const r = await seedDemo(db);
  await db.close();
  console.log([
    'Demo data ready (Simulated: payments, delivery, coins and bookings).',
    `  Sign in: "Student 1" on /onboard (${r.student}), verified + consented, Main Gate, budget Rs 1,000/week`,
    `  Crew invite: ${r.inviteCode} (Weekend Crew (Simulated)); ${r.crewMate} (Simulated) has pledged 40 coins`,
    `  Simulated peers: ${r.peers.join(', ')} (spare verified accounts, labelled Simulated)`,
    '',
    '  Path A, filled pool (README steps 1-10): join as Student 1, /admin seed 2 students (auto-pay ON), +15 min, pay, Dispatch, Arrive Late (+20m), collect the gate code, Deliver All -> 10 coins -> /crew pledge -> Dineout 19 Dec 2026 slot.',
    '  Path B, unfilled pool (about 1 minute): join as Student 1 with fallback SOLO (or CANCEL), /admin seed 1 student (auto-pay OFF), +15 min -> pool is UNFILLED -> use the SOLO / CANCEL fallback on /pool.',
    '',
    'Restart the API to reset the simulated clock.',
  ].join('\n'));
}
