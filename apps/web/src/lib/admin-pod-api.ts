/** Phase 11B typed wrappers for the demo-admin pod endpoints (apps/api/src/pod/admin-routes.ts + metrics.ts). Money is integer paise. All data is simulated. */
import { ApiClientError, adminFetch } from '@/lib/api';
import type { PodOrderState } from '@pocketloop/shared';

/* adminFetch adds the demo-admin header; 401/403 are shown inline, never redirected. */
const enc = encodeURIComponent;

export interface SeedPodsResponse { seeded: { pods: number; skus: number; moves: number }; simulated: true }
export interface AdminPodOrder { id: string; pod_id: string; pool_id: string | null; total_paise: number; state: PodOrderState; created_at: string; picking_at: string | null; packed_at: string | null; delivered_at: string | null }
export interface HandoffResponse { order: AdminPodOrder; replayed: boolean; simulated: true }
export interface DeliverResponse { order: AdminPodOrder; coins: { granted: number; refKey?: string }; replayed: boolean; simulated: true }
export interface RefundResponse { order_id: string; reversal: { reversed: number; replayed: boolean; refKey: string }; simulated: true }
export interface InjectVarianceResponse { pod_id: string; sku_id: string; injected_delta: number; on_hand: number; replayed: boolean; simulated: true }
export interface ExpiryNudgeResponse { created: number; considered: number; simulated: true }

export type MetricLabel = 'Simulated' | 'Assumption';
export interface RatioMetric { value: number; numerator: number; denominator: number; label: 'Simulated' }
export interface PodMetricsResponse {
  simulated: true; generatedAt: string;
  scope: { pod_id: string | null; pods: number; observedDays: number; coinsScope: 'ALL_PODS' };
  assumptions: { benchmarkPaise: number; riderSharePaise: number; pickFeePaise: number; shelfFeeMonthPaise: number; shrinkAllowancePct: number; label: 'Assumption' };
  attachRate: RatioMetric;
  coinsBySource: { pool: number; essentials: number; label: 'Simulated' };
  redemptionRate: RatioMetric;
  expiryRate: RatioMetric;
  podOrdersPerDay: { total: number; totalOrders: number; observedDays: number; perPod: { pod_id: string; orders: number; ordersPerDay: number }[]; label: 'Simulated' };
  avgPickTimeSec: { value: number | null; sampleSize: number; label: 'Simulated' };
  /** Phase 14B: live ratio = INSUFFICIENT_STOCK rejections / (non-cancelled orders + rejections). value is a 0-1 fraction (0 when denominator is 0). */
  stockoutRate: { value: number; numerator: number; denominator: number; label: 'Simulated' };
  shrinkagePct: { value: number; shrinkLossPaise: number; receivedValuePaise: number; label: 'Simulated' };
  podCostPerOrderPaise: {
    total: number; benchmarkPaise: number; deltaVsBenchmarkPaise: number; label: 'Assumption';
    breakdown: { pickFeePaise: number; shelfFeePerOrderPaise: number; riderSharePaise: number; shrinkLossPerOrderPaise: number };
  };
  shopPayoutDisplay: {
    label: 'Assumption';
    perPod: { pod_id: string; deliveredOrders: number; pickFeePaise: number; pickFeeTotalPaise: number; shelfFeeMonthPaise: number; shrinkagePct: number; shrinkPenaltyAboveAllowancePaise: number; payoutPaise: number }[];
  };
}
export interface PodMetricsParams { pod_id?: string; benchmark_paise?: number; rider_share_paise?: number }

export const seedPodsAdmin = () => adminFetch<SeedPodsResponse>('/admin/pods/seed', { method: 'POST' });
export const handoffPodOrder = (orderId: string) => adminFetch<HandoffResponse>(`/admin/pod-orders/${enc(orderId)}/handoff`, { method: 'POST' });
export const deliverPodOrder = (orderId: string) => adminFetch<DeliverResponse>(`/admin/pod-orders/${enc(orderId)}/deliver`, { method: 'POST' });
export const refundPodOrder = (orderId: string) => adminFetch<RefundResponse>(`/admin/pod-orders/${enc(orderId)}/refund`, { method: 'POST' });
/** `key` makes a repeat of the same call a no-op (replayed: true); omit it for a fresh injection each time. */
export const injectPodVariance = (podId: string, payload: { sku_id?: string; drop_qty: number; key?: string }) =>
  adminFetch<InjectVarianceResponse>(`/admin/pods/${enc(podId)}/inject-variance`, { method: 'POST', body: payload });
export interface UnpausePodResponse { pod: { id: string; name: string; gate: string; shop_name: string; status: 'ACTIVE' | 'PAUSED' }; replayed: boolean; simulated: true }
export const unpausePodAdmin = (podId: string) => adminFetch<UnpausePodResponse>(`/admin/pods/${enc(podId)}/unpause`, { method: 'POST' });
export const runExpiryNudgeNow = () => adminFetch<ExpiryNudgeResponse>('/admin/clock/expiry-nudge', { method: 'POST' });
export function fetchPodMetrics(params: PodMetricsParams = {}) {
  const q = new URLSearchParams();
  if (params.pod_id) q.set('pod_id', params.pod_id);
  if (params.benchmark_paise !== undefined) q.set('benchmark_paise', String(params.benchmark_paise));
  if (params.rider_share_paise !== undefined) q.set('rider_share_paise', String(params.rider_share_paise));
  const qs = q.toString();
  return adminFetch<PodMetricsResponse>(`/admin/pods/metrics${qs ? `?${qs}` : ''}`);
}

/** 401/403: not signed in as the demo admin. The UI shows a calm access message with Retry. */
export const isAdminAccessError = (e: unknown): boolean => e instanceof ApiClientError && (e.status === 401 || e.status === 403);

const NEEDS: Record<string, string> = { handoff: 'PACKED', deliver: 'HANDED_TO_RIDER', refund: 'DELIVERED' };
/** Crisp inline text for admin pod error codes. `action` sharpens INVALID_STATE. */
export function adminPodErrorMessage(e: unknown, action?: 'handoff' | 'deliver' | 'refund'): string {
  if (!(e instanceof ApiClientError)) return e instanceof Error ? e.message : 'Something went wrong.';
  const b = (e.body ?? {}) as { state?: unknown; skuIds?: unknown };
  switch (e.code) {
    case 'INVALID_STATE': {
      const s = typeof b.state === 'string' ? b.state : 'in another state';
      return action ? `Order is ${s}; ${action} needs ${NEEDS[action]}.` : `Order is ${s} now, so that step is not allowed.`;
    }
    case 'POD_ORDER_NOT_FOUND': return 'No pod order with that ID. Check the ID and try again.';
    case 'POD_NOT_FOUND': return 'That pod is not available. Seed pods or pick another.';
    case 'UNKNOWN_SKU': return `Unknown SKU${Array.isArray(b.skuIds) && b.skuIds.length ? `: ${b.skuIds.join(', ')}` : ''}. Leave the SKU blank to use the first one in stock.`;
    case 'NO_STOCK': return 'This pod has no stock to remove. Seed pods or receive stock in /shop first.';
    case 'VALIDATION_ERROR': return 'Those values look invalid. Check the numbers and try again.';
    case 'ADMIN_ONLY': return 'Pod admin controls are only open to the demo admin.';
    case 'AUTH_REQUIRED': case 'REAUTH_REQUIRED': case 'HTTP_401': return 'Sign in as the demo admin to use these controls.';
    case 'HTTP_403': return 'Pod admin controls are only open to the demo admin.';
    default: return e.message;
  }
}
