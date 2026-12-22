/** Typed wrappers for the Phase 7A shop endpoints (apps/api/src/pod/shop-routes.ts). Money is integer paise. All data is simulated. */
import type { Fulfilment } from '@/components/FulfilmentBadge';
import { ApiClientError, adminFetch } from '@/lib/api';
import type { PodOrderState } from '@pocketloop/shared';

export interface ShopOrderLine { sku_id: string; name: string; qty: number; price_paise: number; scanned: number }
export interface ShopOrder {
  id: string; pod_id: string; pool_id: string | null; total_paise: number; state: PodOrderState;
  created_at: string; picking_at: string | null; packed_at: string | null;
  items: ShopOrderLine[]; scanned_units: number; total_units: number; simulated: true;
}
export interface ShopOrdersResponse { orders: ShopOrder[]; simulated: true }
export interface ShopScanResponse { scan: { sku_id: string; scanned: number; qty: number }; order: ShopOrder; simulated: true }
export interface ShopPackedResponse { order: ShopOrder; replayed: boolean; simulated: true }

/* ---------- Phase 15C: optional staff token (sessionStorage only, never a NEXT_PUBLIC_ env var) ---------- */
const STAFF_TOKEN_KEY = 'pocketloop.shopStaffToken';
export function getShopStaffToken(): string {
  if (typeof window === 'undefined') return '';
  try { return window.sessionStorage.getItem(STAFF_TOKEN_KEY) ?? ''; } catch { return ''; }
}
export function setShopStaffToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    const t = token.trim();
    if (t) window.sessionStorage.setItem(STAFF_TOKEN_KEY, t); else window.sessionStorage.removeItem(STAFF_TOKEN_KEY);
  } catch { /* storage blocked: the token simply is not kept */ }
}
export const clearShopStaffToken = () => setShopStaffToken('');
/** Extra headers for /shop/* calls: x-shop-staff-token when a token was entered (adminFetch adds the demo-admin header). */
function shopHeaders(): Record<string, string> {
  const t = getShopStaffToken();
  return t ? { 'x-shop-staff-token': t } : {};
}

export interface StockAlertsResponse {
  pods: Array<{ pod_id: string; alerts: Array<{ sku_id: string; name: string; on_hand: number; level: 'OUT' | 'LOW'; suggested_receive_qty: number }> }>;
  fulfilment?: Fulfilment;
}
export const fetchStockAlerts = (podId: string) =>
  adminFetch<StockAlertsResponse>(`/shop/stock/alerts?pod_id=${encodeURIComponent(podId)}`, { headers: shopHeaders() });

/** GET /shop/orders?pod_id=&state= (state: single value or comma list; server default is PAID,PICKING,PACKED). */
export function fetchShopOrders(podId?: string, state?: string) {
  const q = new URLSearchParams();
  if (podId) q.set('pod_id', podId);
  if (state) q.set('state', state);
  const qs = q.toString();
  return adminFetch<ShopOrdersResponse>(`/shop/orders${qs ? `?${qs}` : ''}`, { headers: shopHeaders() });
}

/** POST /shop/orders/:id/scan. Body is exactly one of { sku_id } or { code } (ShopScanBodySchema, strict). One valid scan = one unit. */
export function scanShopOrderItem(orderId: string, skuIdOrCode: string, idempotencyKey: string, field: 'sku_id' | 'code' = 'sku_id') {
  return adminFetch<ShopScanResponse>(`/shop/orders/${encodeURIComponent(orderId)}/scan`, {
    method: 'POST', body: { [field]: skuIdOrCode.trim() }, idempotencyKey, headers: shopHeaders(),
  });
}

/** POST /shop/orders/:id/packed (409 ITEMS_REMAINING unless fully scanned; already PACKED replays). */
export const markShopOrderPacked = (orderId: string) =>
  adminFetch<ShopPackedResponse>(`/shop/orders/${encodeURIComponent(orderId)}/packed`, { method: 'POST', headers: shopHeaders() });

/* ---------- Phase 8B: receive stock + audit ---------- */
export interface StockLine { sku_id: string; qty: number }
export interface ReceiveStockResponse {
  pod_id: string;
  items: { sku: { id: string; pod_id: string; name: string; on_hand: number; low_stock: boolean }; added: number; max_allowed: number; replayed: boolean }[];
  simulated: true;
}
export interface AuditLine { sku_id: string; expected: number; counted: number; variance: number; variance_pct: number; flagged: boolean }
export interface AuditResponse { audit_id: string; pod_id: string; audits: AuditLine[]; flagged: boolean; pod_paused: boolean; simulated: true }
export interface CoverOverLine { sku_id: string; on_hand: number; requested: number; max_allowed: number; room: number }

export interface ShopAuditRecord { id: string; pod_id: string; variance_pct: number; flagged: boolean; counted: Record<string, number>; expected: Record<string, number>; created_at: string }
export interface ShopAuditsResponse { audits: ShopAuditRecord[]; simulated: true }

/** GET /shop/audits?pod_id=&limit= (newest first; limit 1-100, server default 20). variance_pct is the MAX per-SKU percent (pct x 100). */
export function fetchShopAudits(podId?: string, limit?: number) {
  const q = new URLSearchParams();
  if (podId) q.set('pod_id', podId);
  if (limit !== undefined) q.set('limit', String(Math.min(100, Math.max(1, Math.floor(limit)))));
  const qs = q.toString();
  return adminFetch<ShopAuditsResponse>(`/shop/audits${qs ? `?${qs}` : ''}`, { headers: shopHeaders() });
}

/** POST /shop/stock/receive. Body { pod_id, items:[{sku_id, qty>0}] }. All-or-nothing; same Idempotency-Key replays with added: 0. */
export const receiveShopStock = (podId: string, items: StockLine[], idempotencyKey?: string) =>
  adminFetch<ReceiveStockResponse>('/shop/stock/receive', { method: 'POST', body: { pod_id: podId, items }, idempotencyKey, headers: shopHeaders() });

/** POST /shop/audit. Body { pod_id, counted:[{sku_id, qty>=0}] }; each SKU at most once. Appends AUDIT_ADJUST moves server-side. */
export const submitShopAudit = (podId: string, counted: StockLine[], idempotencyKey?: string) =>
  adminFetch<AuditResponse>('/shop/audit', { method: 'POST', body: { pod_id: podId, counted }, idempotencyKey, headers: shopHeaders() });

/** Per-SKU overruns from a STOCK_COVER_EXCEEDED body (items[] with the first line also spread on the body), with room left = max_allowed - on_hand. */
export function coverExceeded(e: unknown): CoverOverLine[] {
  if (!(e instanceof ApiClientError) || e.code !== 'STOCK_COVER_EXCEEDED') return [];
  const b = (e.body ?? {}) as { items?: unknown } & Partial<CoverOverLine>;
  const raw = Array.isArray(b.items) ? (b.items as Partial<CoverOverLine>[]) : [b];
  return raw.filter((r) => typeof r.sku_id === 'string').map((r) => ({
    sku_id: r.sku_id!, on_hand: Number(r.on_hand ?? 0), requested: Number(r.requested ?? 0), max_allowed: Number(r.max_allowed ?? 0),
    room: Math.max(0, Number(r.max_allowed ?? 0) - Number(r.on_hand ?? 0)),
  }));
}

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Crisp inline text for shop error codes; falls back to the generic client message. */
export function shopErrorMessage(e: unknown): string {
  if (!(e instanceof ApiClientError)) return e instanceof Error ? e.message : 'Something went wrong.';
  const b = (e.body ?? {}) as { sku_id?: unknown; remaining?: unknown; state?: unknown; qty?: unknown };
  switch (e.code) {
    case 'UNKNOWN_ITEM': return `${typeof b.sku_id === 'string' ? `“${b.sku_id}”` : 'That code'} isn’t on this order. Nothing was scanned.`;
    case 'ALREADY_SCANNED': return `All ${num(b.qty) ?? ''} ${num(b.qty) === 1 ? 'unit' : 'units'} of this item are already scanned.`.replace('  ', ' ');
    case 'ITEMS_REMAINING': {
      const left = Array.isArray(b.remaining) ? (b.remaining as { remaining: number }[]).reduce((a, r) => a + r.remaining, 0) : null;
      return left ? `${left} ${left === 1 ? 'unit is' : 'units are'} still to scan before packing.` : 'Some items are still to scan before packing.';
    }
    case 'INVALID_STATE': return `This order is ${typeof b.state === 'string' ? b.state.toLowerCase() : 'not in a scannable state'} now, so it can’t be changed.`;
    case 'POD_ORDER_NOT_FOUND': return 'This order no longer exists. Refresh the queue.';
    case 'STOCK_COVER_EXCEEDED': {
      const over = coverExceeded(e);
      const f = over[0];
      if (!f) return `That would go over the ${3}-day stock cover. Lower the quantities.`;
      const one = `${f.sku_id}: ${f.on_hand} on hand + ${f.requested} requested is over the 3-day cap of ${f.max_allowed}. Room left: ${f.room}.`;
      return over.length > 1 ? `${one} ${over.length - 1} more ${over.length === 2 ? 'item is' : 'items are'} over the cap too.` : one;
    }
    case 'UNKNOWN_SKU': {
      const ids = Array.isArray((e.body as { skuIds?: unknown } | null)?.skuIds) ? ((e.body as { skuIds: string[] }).skuIds) : [];
      return ids.length ? `Unknown SKU: ${ids.join(', ')}. Refresh the list and try again.` : 'One of those SKUs isn’t stocked in this pod.';
    }
    case 'DUPLICATE_SKU': return 'Each SKU can only be counted once per audit.';
    case 'POD_NOT_FOUND': return 'This pod isn’t available right now. Pick another pod.';
    case 'ADMIN_ONLY': return 'The shop console is only open to the demo admin or staff. Enter a staff token above.';
    case 'AUTH_REQUIRED': case 'REAUTH_REQUIRED': return 'Sign in as the demo admin to use the shop console.';
    default: return e.message;
  }
}

/** True for the 401/403 "not signed in as demo admin" case, so the UI can show a calm access message. */
export const isShopAccessError = (e: unknown): boolean => e instanceof ApiClientError && (e.status === 401 || e.status === 403);
/** Rejected scans (shake + red inline message, state unchanged). */
export const isScanRejection = (e: unknown): boolean => e instanceof ApiClientError && e.status === 400 && (e.code === 'UNKNOWN_ITEM' || e.code === 'ALREADY_SCANNED');
