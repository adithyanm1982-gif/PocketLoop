/** Typed wrappers for the Phase 3 Essentials Pod endpoints. Money is integer paise. All data is simulated. */
import type { Fulfilment } from '@/components/FulfilmentBadge';
import { ApiClientError, apiFetch } from '@/lib/api';
import type { PodOrderState, PoolState } from '@pocketloop/shared';

export interface PodDto { id: string; name: string; gate: string; shop_name: string; status: 'ACTIVE' | 'PAUSED'; shelf_fee_paise: number; pick_fee_paise: number; simulated: true }
export interface PodListResponse { pods: PodDto[]; simulated: true }
export interface PodCatalogItem {
  sku_id: string; name: string; category: string; price_paise: number; earn_coins: boolean;
  student_tag: string | null; on_hand: number; low_stock: boolean; in_stock: boolean;
}
export interface PodCatalogResponse { pod: { id: string; name: string; gate: string; shop_name: string }; items: PodCatalogItem[]; fulfilment?: Fulfilment; simulated: true }

export interface PodOrderLine { sku_id: string; name: string; qty: number; price_paise: number; earn_coins: boolean }
export interface PodCoinPreview { coins: number; eligiblePaise: number; message: string }
export interface PodOrderView {
  order: { id: string; pod_id: string; pool_id: string | null; total_paise: number; state: PodOrderState; created_at: string };
  items: PodOrderLine[]; state: PodOrderState; pool_id: string | null; poolState: PoolState | null;
  awaitingStudentChoice: boolean; coinPreview: PodCoinPreview; pickupCodeAvailable: boolean; simulated: true;
}
/** `pickupCode` is plaintext ONLY on the call that performed QUOTED -> PAID; it is null on replays. */
export type PodPayResult = PodOrderView & { pickupCode: string | null; replayed: boolean };
export type PodAttachResult = PodOrderView & { replayed?: boolean };
export interface PodOrderCreatePayload { pod_id: string; items: { sku_id: string; qty: number }[] }

export type PodErrorCode = 'BELOW_MIN_BASKET' | 'INSUFFICIENT_STOCK' | 'POOL_NOT_ATTACHABLE' | 'GATE_MISMATCH' | 'POD_NOT_FOUND' | 'POD_PAUSED';

const POD_ERRORS: Record<PodErrorCode, string> = {
  BELOW_MIN_BASKET: 'Add a little more: Essentials orders start at ₹99.',
  INSUFFICIENT_STOCK: 'Some items just ran low. Adjust the quantities and try again.',
  POOL_NOT_ATTACHABLE: 'Your drop has already locked, so this order can’t join it.',
  GATE_MISMATCH: 'Your drop is at a different gate than this pod.',
  POD_NOT_FOUND: 'This pod isn’t available right now.',
  POD_PAUSED: 'This pod is paused for a stock check. Please try again later.',
};

/** Friendly inline text for a pod error code; falls back to the generic client message. */
export function podErrorMessage(e: unknown): string {
  if (e instanceof ApiClientError && e.code in POD_ERRORS) return POD_ERRORS[e.code as PodErrorCode];
  return e instanceof Error ? e.message : 'Something went wrong.';
}
export const podErrorCode = (e: unknown): string | null => (e instanceof ApiClientError ? e.code : null);

/** Per-SKU shortfall from an INSUFFICIENT_STOCK error body. */
export function stockDeficits(e: unknown): { skuId: string; requested: number; available: number }[] {
  if (!(e instanceof ApiClientError) || e.code !== 'INSUFFICIENT_STOCK') return [];
  const d = (e.body as { deficits?: unknown } | null)?.deficits;
  return Array.isArray(d) ? (d as { skuId: string; requested: number; available: number }[]) : [];
}

export const fetchPods = (gate?: string) =>
  apiFetch<PodListResponse>(`/pods${gate ? `?gate=${encodeURIComponent(gate)}` : ''}`, { skipAuthRedirect: true });
export const fetchPodCatalog = (podId: string) => apiFetch<PodCatalogResponse>(`/pods/${encodeURIComponent(podId)}/catalog`, { skipAuthRedirect: true });
export const createPodOrder = (payload: PodOrderCreatePayload) => apiFetch<PodOrderView>('/pod-orders', { method: 'POST', body: payload });
export const payPodOrder = (orderId: string, idempotencyKey: string) =>
  apiFetch<PodPayResult>(`/pod-orders/${encodeURIComponent(orderId)}/pay`, { method: 'POST', idempotencyKey });
export const attachPodOrderToPool = (orderId: string, poolId: string, idempotencyKey: string) =>
  apiFetch<PodAttachResult>(`/pod-orders/${encodeURIComponent(orderId)}/attach-pool`, { method: 'POST', body: { pool_id: poolId }, idempotencyKey });
export const cancelPodOrder = (orderId: string) => apiFetch<PodOrderView>(`/pod-orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });

export const getPodOrder = (orderId: string) => apiFetch<PodOrderView>(`/pod-orders/${encodeURIComponent(orderId)}`, { skipAuthRedirect: true });
export interface PodOrderListResponse { orders: PodOrderView[]; simulated: true }
/** GET /pod-orders: the signed-in student's own orders, newest first (API default limit 20, max 50). */
export const listMyPodOrders = (params: { state?: string; pool_id?: string } = {}) => {
  const q = new URLSearchParams();
  if (params.state) q.set('state', params.state);
  if (params.pool_id) q.set('pool_id', params.pool_id);
  const qs = q.toString();
  return apiFetch<PodOrderListResponse>(`/pod-orders${qs ? `?${qs}` : ''}`, { skipAuthRedirect: true });
};
export const standalonePodOrder = (orderId: string) => apiFetch<PodOrderView & { replayed?: boolean }>(`/pod-orders/${encodeURIComponent(orderId)}/standalone`, { method: 'POST' });

/* Tiny local fallback list (no list endpoint exists): recently paid order ids, newest first, so Drop can re-fetch them. */
const ORDERS_KEY = 'pocketloop_last_pod_orders';
const ORDERS_MAX = 6;
export function recallPodOrderIds(): string[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(ORDERS_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, ORDERS_MAX) : [];
  } catch { return []; }
}
export function rememberPodOrderId(id: string): void {
  try { window.localStorage.setItem(ORDERS_KEY, JSON.stringify([id, ...recallPodOrderIds().filter((x) => x !== id)].slice(0, ORDERS_MAX))); } catch { /* storage unavailable */ }
}
export function forgetPodOrderId(id: string): void {
  try { window.localStorage.setItem(ORDERS_KEY, JSON.stringify(recallPodOrderIds().filter((x) => x !== id))); } catch { /* storage unavailable */ }
}
