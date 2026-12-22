/**
 * Phase 11A - read-only Swiggy-view pod metrics. SIMULATED: every figure is derived from this prototype's own tables
 * (no Swiggy/Instamart call, no schema change, nothing written). Each figure carries label "Simulated" (computed from
 * simulated data) or "Assumption" (depends on a tunable constant / query default).
 * SQL stays portable (SQLite + PostgreSQL): ? placeholders only, SUMs/COUNTs wrapped in Number(), time maths done in JS.
 */
import { FULFILMENT_MODEL } from './model';
import { deriveWalletSource, POD_PICK_FEE_PAISE, POD_SHELF_FEE_MONTH_PAISE, SHRINK_ALLOWANCE_PCT } from '@pocketloop/shared';
import { replayLedger } from '../coins/ledger';
import type { Queryable } from '../db/client';
import { simNow } from '../pools/clock';

export const DEFAULT_BENCHMARK_PAISE = 5000; // Assumption: cost of a solo rider delivery
export const DEFAULT_RIDER_SHARE_PAISE = 1500; // Assumption: rider cost carried by one pod order
const DAYS_PER_MONTH = 30; // Assumption: shelf fee is spread over 30 days of orders
const DAY_MS = 86_400_000;
/** Coin kinds that ISSUE coins (positive grants). RELEASED is a returned reservation, not an issue. */
const GRANT_KINDS = ['DROP', 'LATE', 'pod_purchase'] as const;
const GRANT_IN = GRANT_KINDS.map((k) => `'${k}'`).join(', '); // constants only, never user input

export interface MetricsOptions { podId?: string | undefined; benchmarkPaise?: number | undefined; riderSharePaise?: number | undefined }
export class PodMetricsNotFoundError extends Error { constructor() { super('POD_NOT_FOUND'); } }

const SIM = 'Simulated' as const;
const ASSUME = 'Assumption' as const;
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const round = (v: number, dp = 4): number => { const f = 10 ** dp; return Math.round(v * f) / f; };
const ratio = (numerator: number, denominator: number) => ({
  value: denominator > 0 ? round(numerator / denominator) : 0, numerator, denominator, label: SIM,
});
const dayStart = (iso: string): number => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

type OrderAgg = { pod_id: string; n: number | string; attached: number | string | null; delivered: number | string | null; first_at: string; last_at: string };
type MoveAgg = { pod_id: string; kind: string; value: number | string | null };

export async function getPodMetrics(db: Queryable, opts: MetricsOptions = {}) {
  const benchmarkPaise = opts.benchmarkPaise ?? DEFAULT_BENCHMARK_PAISE;
  const riderSharePaise = opts.riderSharePaise ?? DEFAULT_RIDER_SHARE_PAISE;
  const podFilter = opts.podId !== undefined;
  const podArgs = podFilter ? [opts.podId!] : [];

  const pods = (await db.query<{ id: string }>(`SELECT id FROM pods${podFilter ? ' WHERE id = ?' : ''} ORDER BY id`, podArgs)).map((p) => p.id);
  if (podFilter && pods.length === 0) throw new PodMetricsNotFoundError();

  // Orders: non-cancelled only (QUOTED/PAID/PICKING/PACKED/HANDED_TO_RIDER/DELIVERED).
  const orderAgg = await db.query<OrderAgg>(
    `SELECT pod_id, COUNT(*) AS n,
            SUM(CASE WHEN pool_id IS NOT NULL THEN 1 ELSE 0 END) AS attached,
            SUM(CASE WHEN state = 'DELIVERED' THEN 1 ELSE 0 END) AS delivered,
            MIN(created_at) AS first_at, MAX(created_at) AS last_at
       FROM pod_orders WHERE state <> 'CANCELLED'${podFilter ? ' AND pod_id = ?' : ''} GROUP BY pod_id`, podArgs);
  const byPod = new Map(orderAgg.map((r) => [r.pod_id, { n: num(r.n), attached: num(r.attached), delivered: num(r.delivered) }]));
  const totalOrders = [...byPod.values()].reduce((s, o) => s + o.n, 0);
  const attachedOrders = [...byPod.values()].reduce((s, o) => s + o.attached, 0);

  const stockoutRejections = num((await db.query<{ c: number | string | null }>(
    `SELECT COUNT(*) AS c FROM pod_quote_rejections WHERE reason = 'INSUFFICIENT_STOCK'${podFilter ? ' AND pod_id = ?' : ''}`, podArgs))[0]?.c);

  // Observed days = inclusive calendar-day span (UTC) from the first to the last non-cancelled order, min 1.
  let observedDays = 1;
  if (orderAgg.length) {
    const first = Math.min(...orderAgg.map((r) => dayStart(r.first_at)));
    const last = Math.max(...orderAgg.map((r) => dayStart(r.last_at)));
    observedDays = Math.max(1, Math.round((last - first) / DAY_MS) + 1);
  }

  // Pick time: only orders with BOTH timestamps and packed_at >= picking_at.
  const stamps = await db.query<{ picking_at: string; packed_at: string }>(
    `SELECT picking_at, packed_at FROM pod_orders WHERE state <> 'CANCELLED' AND picking_at IS NOT NULL AND packed_at IS NOT NULL${podFilter ? ' AND pod_id = ?' : ''}`, podArgs);
  const secs = stamps.map((s) => (Date.parse(s.packed_at) - Date.parse(s.picking_at)) / 1000).filter((v) => Number.isFinite(v) && v >= 0);
  const avgPick = secs.length ? round(secs.reduce((a, b) => a + b, 0) / secs.length, 2) : null;

  // Coins are not pod-scoped in the schema (coin_entries has no pod_id), so these four are always platform-wide.
  const nowIso = simNow().toISOString();
  const grants = await db.query<{ kind: string; total: number | string | null }>(
    `SELECT kind, SUM(amount) AS total FROM coin_entries WHERE amount > 0 AND kind IN (${GRANT_IN}) GROUP BY kind`);
  const coinsBySource = { pool: 0, essentials: 0 };
  for (const g of grants) {
    if (deriveWalletSource(g.kind as never) === 'ESSENTIALS') coinsBySource.essentials += num(g.total);
    else coinsBySource.pool += num(g.total);
  }
  const issued = coinsBySource.pool + coinsBySource.essentials;
  const used = num((await db.query<{ t: number | string | null }>("SELECT SUM(ABS(amount)) AS t FROM coin_entries WHERE kind = 'USED'"))[0]?.t);
  // Expired = coins that LAPSED UNSPENT: replay each affected user's ledger and sum what is still left in lots whose expiry has passed
  // (spent or reversed coins are not "expired"; summing raw expired grants would overstate expiryRate and could push redemption + expiry above 100%).
  const expUsers = (await db.query<{ user_id: string }>(
    `SELECT DISTINCT user_id FROM coin_entries WHERE amount > 0 AND kind IN (${GRANT_IN}) AND expires_at IS NOT NULL AND expires_at < ?`, [nowIso])).map((r) => r.user_id);
  let expired = 0;
  for (const uid of expUsers) {
    for (const lot of (await replayLedger(db, uid)).lots) {
      if (lot.left > 0 && (GRANT_KINDS as readonly string[]).includes(lot.kind) && lot.expiresAt !== null && lot.expiresAt < nowIso) expired += lot.left;
    }
  }

  // Stock value (paise) per pod: RECEIVE units x price, and net AUDIT_ADJUST units x price.
  const moveAgg = await db.query<MoveAgg>(
    `SELECT m.pod_id AS pod_id, m.kind AS kind, SUM(m.qty * s.price_paise) AS value
       FROM pod_stock_moves m JOIN pod_skus s ON s.id = m.sku_id
      WHERE m.kind IN ('RECEIVE', 'AUDIT_ADJUST')${podFilter ? ' AND m.pod_id = ?' : ''} GROUP BY m.pod_id, m.kind`, podArgs);
  const stock = new Map<string, { received: number; audit: number }>();
  for (const m of moveAgg) {
    const cur = stock.get(m.pod_id) ?? { received: 0, audit: 0 };
    if (m.kind === 'RECEIVE') cur.received += num(m.value); else cur.audit += num(m.value);
    stock.set(m.pod_id, cur);
  }
  const shrinkOf = (podId: string) => {
    const s = stock.get(podId) ?? { received: 0, audit: 0 };
    const loss = Math.abs(s.audit);
    return { receivedValuePaise: s.received, shrinkLossPaise: loss, shrinkagePct: s.received > 0 ? round((loss / s.received) * 100, 2) : 0 };
  };
  const receivedTotal = pods.reduce((s, p) => s + shrinkOf(p).receivedValuePaise, 0);
  const lossTotal = pods.reduce((s, p) => s + shrinkOf(p).shrinkLossPaise, 0);

  // Per-pod orders per day, plus the shop payout display.
  const allowanceFrac = SHRINK_ALLOWANCE_PCT / 100;
  const perPod = pods.map((id) => {
    const o = byPod.get(id) ?? { n: 0, attached: 0, delivered: 0 };
    return { pod_id: id, orders: o.n, ordersPerDay: round(o.n / observedDays, 2) };
  });
  const payoutPerPod = pods.map((id) => {
    const o = byPod.get(id) ?? { n: 0, attached: 0, delivered: 0 };
    const sh = shrinkOf(id);
    const penalty = Math.max(0, Math.round(sh.shrinkLossPaise - allowanceFrac * sh.receivedValuePaise));
    const pickFeeTotalPaise = POD_PICK_FEE_PAISE * o.delivered;
    return {
      pod_id: id, deliveredOrders: o.delivered, pickFeePaise: POD_PICK_FEE_PAISE, pickFeeTotalPaise,
      shelfFeeMonthPaise: POD_SHELF_FEE_MONTH_PAISE, shrinkagePct: sh.shrinkagePct, shrinkPenaltyAboveAllowancePaise: penalty,
      payoutPaise: pickFeeTotalPaise + POD_SHELF_FEE_MONTH_PAISE - penalty,
    };
  });

  // Cost per order: shelf fee spread over a 30-day month of orders for the pods in scope; zero orders -> 0 for per-order parts.
  const monthlyOrders = (totalOrders / observedDays) * DAYS_PER_MONTH;
  const shelfFeePerOrderPaise = monthlyOrders > 0 ? Math.round((POD_SHELF_FEE_MONTH_PAISE * pods.length) / monthlyOrders) : 0;
  const shrinkLossPerOrderPaise = totalOrders > 0 ? Math.round(lossTotal / totalOrders) : 0;
  const pickFeePaise = totalOrders > 0 ? POD_PICK_FEE_PAISE : 0;
  const riderShare = totalOrders > 0 ? riderSharePaise : 0;
  const totalCost = pickFeePaise + shelfFeePerOrderPaise + riderShare + shrinkLossPerOrderPaise;

  return {
    simulated: true as const,
    fulfilment: FULFILMENT_MODEL,
    generatedAt: nowIso,
    scope: { pod_id: opts.podId ?? null, pods: pods.length, observedDays, coinsScope: 'ALL_PODS' as const },
    assumptions: { benchmarkPaise, riderSharePaise, pickFeePaise: POD_PICK_FEE_PAISE, shelfFeeMonthPaise: POD_SHELF_FEE_MONTH_PAISE, shrinkAllowancePct: SHRINK_ALLOWANCE_PCT, label: ASSUME },
    attachRate: ratio(attachedOrders, totalOrders),
    coinsBySource: { ...coinsBySource, label: SIM },
    redemptionRate: ratio(used, issued),
    expiryRate: ratio(expired, issued),
    podOrdersPerDay: { total: round(totalOrders / observedDays, 2), totalOrders, observedDays, perPod, label: SIM },
    avgPickTimeSec: { value: avgPick, sampleSize: secs.length, label: SIM },
    stockoutRate: ratio(stockoutRejections, totalOrders + stockoutRejections), // rejections / (non-cancelled orders + rejections)
    shrinkagePct: { value: receivedTotal > 0 ? round((lossTotal / receivedTotal) * 100, 2) : 0, shrinkLossPaise: lossTotal, receivedValuePaise: receivedTotal, label: SIM },
    podCostPerOrderPaise: {
      total: totalCost,
      breakdown: { pickFeePaise, shelfFeePerOrderPaise, riderSharePaise: riderShare, shrinkLossPerOrderPaise },
      benchmarkPaise, deltaVsBenchmarkPaise: totalCost - benchmarkPaise, label: ASSUME,
    },
    shopPayoutDisplay: { perPod: payoutPerPod, label: ASSUME },
  };
}
