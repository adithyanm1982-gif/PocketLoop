import { getDb, type Db } from './client';

/**
 * Transactionally delete all personal rows for a user (single transaction; other users' rows are untouched).
 * Returns rows deleted per table.
 *
 * Crews the user belonged to are removed only if the user was their last member (an empty crew holds no
 * one's data but its name/invite code); their bookings go with them unless a redemption still references one.
 * tool_log is intentionally not touched: it has no user column and stores no personal data.
 */
export async function deleteUserAccount(userId: string, dbOverride?: Db): Promise<Record<string, number>> {
  const db = dbOverride ?? (await getDb());
  const tables = ['tokens', 'budgets', 'pending_agent_actions', 'redemptions', 'coin_entries', 'orders', 'members', 'crew_members'] as const;
  return db.transaction(async (tx) => {
    const counts: Record<string, number> = {};
    const crewIds = (await tx.query<{ crew_id: string }>('SELECT crew_id FROM crew_members WHERE user_id = ?', [userId])).map((r) => r.crew_id);
    for (const t of tables) {
      counts[t] = (await tx.run(`DELETE FROM ${t} WHERE user_id = ?`, [userId])).changes;
    }
    counts.crews = 0;
    counts.bookings = 0;
    for (const crewId of crewIds) {
      const left = await tx.query('SELECT 1 AS x FROM crew_members WHERE crew_id = ? LIMIT 1', [crewId]);
      if (left.length > 0) continue; // other members remain: leave the crew intact
      counts.bookings += (await tx.run(
        'DELETE FROM bookings WHERE crew_id = ? AND id NOT IN (SELECT booking_id FROM redemptions)', [crewId],
      )).changes;
      counts.crews += (await tx.run(
        'DELETE FROM crews WHERE id = ? AND NOT EXISTS (SELECT 1 FROM bookings WHERE crew_id = ?)', [crewId, crewId],
      )).changes;
    }
    counts.users = (await tx.run('DELETE FROM users WHERE id = ?', [userId])).changes;
    return counts;
  });
}
