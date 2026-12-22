import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COIN_WEEKLY_CAP_TOTAL, deriveWalletSource, EXPIRY_NUDGE_DAYS } from '@pocketloop/shared';
import { requireAuth } from '../auth/middleware';
import { isWeekendOutingTime } from '../pod/expiry';
import { simNow } from '../pools/clock';
import { getGrantedCoinsThisWeek } from './cap';
import { addDays, computeWallet, replayLedger } from './ledger';
import type { Queryable } from '../db/client';

const Id = z.object({ id: z.string().min(1).max(64) });

/** Phase 4 additions to GET /wallet. Every pre-existing field is returned unchanged. */
export async function walletExtras(db: Queryable, userId: string, now: string) {
  const { lots } = await replayLedger(db, userId);
  const live = lots.filter((l) => l.left > 0 && (l.expiresAt === null || l.expiresAt > now));
  // sourceSplit = coins still unspent in unexpired grants, bucketed by deriveWalletSource(kind): pod_purchase -> ESSENTIALS, everything else -> POOL.
  // (Computed before any debt, so POOL + ESSENTIALS can exceed availableCoins when the ledger carries debt.)
  const sourceSplit = { POOL: 0, ESSENTIALS: 0 };
  for (const l of live) sourceSplit[deriveWalletSource(l.kind as never)] += l.left;
  const [wide, tight] = [Math.max(...EXPIRY_NUDGE_DAYS), Math.min(...EXPIRY_NUDGE_DAYS)];
  const in7 = addDays(now, wide), in2 = addDays(now, tight);
  const soon = live.filter((l) => l.expiresAt !== null && l.expiresAt <= in7).sort((a, b) => (a.expiresAt! < b.expiresAt! ? -1 : 1));
  const used = await getGrantedCoinsThisWeek(db, userId, now);
  const notices = await db.query<{ id: string; coin_entry_id: string; window_days: number | string; coins_expiring: number | string; expires_at: string; notice_text: string; created_at: string }>(
    'SELECT id, coin_entry_id, window_days, coins_expiring, expires_at, notice_text, created_at FROM coin_expiry_notices WHERE user_id = ? AND dismissed = 0 AND expires_at > ? ORDER BY expires_at ASC, window_days ASC',
    [userId, now]);
  return {
    sourceSplit,
    // within7Days is cumulative (it includes within2Days); total === within7Days.
    expiringSoon: {
      total: soon.reduce((n, l) => n + l.left, 0),
      within7Days: soon.reduce((n, l) => n + l.left, 0),
      within2Days: soon.filter((l) => l.expiresAt! <= in2).reduce((n, l) => n + l.left, 0),
      entries: soon.map((l) => ({ coinEntryId: l.id, coins: l.left, expiresAt: l.expiresAt!, source: deriveWalletSource(l.kind as never), windowDays: l.expiresAt! <= in2 ? tight : wide })),
    },
    weeklyCap: { used, cap: COIN_WEEKLY_CAP_TOTAL, remaining: Math.max(0, COIN_WEEKLY_CAP_TOTAL - used), label: 'Assumption' as const },
    expiryNotices: notices.map((n) => ({ id: n.id, coinEntryId: n.coin_entry_id, windowDays: Number(n.window_days), coinsExpiring: Number(n.coins_expiring), expiresAt: n.expires_at, text: n.notice_text, createdAt: n.created_at })),
    showWeekendOutingCta: isWeekendOutingTime(now),
  };
}

export function registerWalletRoutes(app: FastifyInstance): void {
  app.get('/wallet', { preHandler: requireAuth }, async (req) => {
    const now = simNow().toISOString();
    return { ...(await computeWallet(app.db, req.userId!, now)), ...(await walletExtras(app.db, req.userId!, now)) };
  });

  /** Owner-only; another user's (or unknown) notice is a 404. Dismissing twice is a no-op. */
  app.post('/wallet/notices/:id/dismiss', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const r = await app.db.run('UPDATE coin_expiry_notices SET dismissed = 1 WHERE id = ? AND user_id = ?', [id, req.userId!]);
    const exists = r.changes > 0 || (await app.db.query('SELECT 1 FROM coin_expiry_notices WHERE id = ? AND user_id = ?', [id, req.userId!])).length > 0;
    return exists ? { id, dismissed: true } : reply.code(404).send({ error: 'NOTICE_NOT_FOUND' });
  });
}
