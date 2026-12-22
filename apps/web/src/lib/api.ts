/**
 * Typed API client. Cookies carry the session (credentials: 'include'), so the API origin must be
 * the one allowed by the backend CORS config (WEB_URL).
 */
import { formatRupees } from '@pocketloop/shared';

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/+$/, '');

/** Base URL for EventSource / SSE connections (Phase 9). */
export const apiBaseUrl = (): string => API_URL;

export class ApiClientError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body: unknown = null, message?: string) {
    super(message ?? code);
    this.name = 'ApiClientError';
  }
  is(code: string): boolean { return this.code === code; }
}

export interface ApiInit extends Omit<RequestInit, 'body' | 'credentials'> {
  /** Plain objects are JSON-encoded. */
  body?: unknown;
  /** Pass `true` to generate a key, or your own string, for replay-safe POSTs. */
  idempotencyKey?: string | true;
  /** Do not bounce to /onboard on 401 (used by callers that handle it themselves). */
  skipAuthRedirect?: boolean;
}

export const newIdempotencyKey = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const REAUTH_CODES = new Set(['REAUTH_REQUIRED', 'AUTH_REQUIRED']);

function bounceToOnboard(): void {
  if (typeof window === 'undefined') return;
  if (window.location.pathname.startsWith('/onboard')) return; // already there: avoid a redirect loop
  window.location.assign('/onboard');
}

export async function apiFetch<T>(path: string, init: ApiInit = {}): Promise<T> {
  const { body, idempotencyKey, skipAuthRedirect, headers, ...rest } = init;
  const h = new Headers(headers);
  h.set('Accept', 'application/json');
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    h.set('Content-Type', 'application/json');
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  if (idempotencyKey) h.set('Idempotency-Key', idempotencyKey === true ? newIdempotencyKey() : idempotencyKey);

  let res: Response;
  let text: string;
  // No request may hang forever: a stuck call would leave its button spinning.
  const signal = rest.signal ?? AbortSignal.timeout(path.startsWith('/agent/') ? 45_000 : 20_000);
  try {
    res = await fetch(`${API_URL}${path.startsWith('/') ? path : `/${path}`}`, { ...rest, signal, headers: h, body: payload, credentials: 'include' });
    text = await res.text();
  } catch {
    const code = signal.aborted ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR';
    throw new ApiClientError(0, code, null, friendlyError(code));
  }

  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }

  if (!res.ok) {
    const code = data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string' ? (data as { error: string }).error : `HTTP_${res.status}`;
    if (res.status === 401 && REAUTH_CODES.has(code) && !skipAuthRedirect) bounceToOnboard();
    throw new ApiClientError(res.status, code, data, friendlyError(code));
  }
  return data as T;
}

/** Header the demo-admin guard expects unless the API runs in mock mode. */
export const ADMIN_DEMO_HEADERS = { 'x-admin-demo': 'true' } as const;

/** apiFetch for demo-admin routes: adds ADMIN_DEMO_HEADERS without replacing caller headers; 401 is handled inline unless skipAuthRedirect: false. */
export function adminFetch<T>(path: string, options: ApiInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  for (const [name, value] of Object.entries(ADMIN_DEMO_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return apiFetch<T>(path, { ...options, headers, skipAuthRedirect: options.skipAuthRedirect ?? true });
}

const FRIENDLY: Record<string, string> = {
  REAUTH_REQUIRED: 'Your Swiggy session expired. Please sign in again.',
  AUTH_REQUIRED: 'Please sign in with Swiggy first.',
  CONSENT_OR_VERIFICATION_REQUIRED: 'Verify your student account and turn on the matching consent in Onboarding first.',
  VALIDATION_ERROR: 'Some of the details look invalid. Please check and try again.',
  REQUEST_TIMEOUT: 'The server took too long. Check whether it went through before trying again.',
  RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
  NETWORK_ERROR: 'Cannot reach the PocketLoop server. Is the API running?',
  SOLO_CUTOFF_PASSED: 'This restaurant’s solo-fallback cutoff window has closed, so a pool cannot be started now.',
  ALREADY_IN_POOL: 'You are already in a pool. Open the Pool tab.',
  GATE_REQUIRED: 'Choose your campus gate in Onboarding first.',
  ITEM_OUT_OF_STOCK: 'That item just went out of stock.',
  RESTAURANT_CLOSED: 'The restaurant has closed.',
  CART_CAP_EXCEEDED: 'This order is above the ₹1,000 cart limit.',
  CART_MISMATCH: 'The cart changed while pricing. Please try again.',
  POOL_BUSY: 'The pool is busy. Please try again.',
  POOL_NOT_OPEN: 'This pool is no longer open, so you cannot leave it.',
  PAYMENT_WINDOW_CLOSED: 'The 3-minute payment window has closed.',
  NO_SOLO_OFFER: 'This solo offer is no longer available.',
  INVALID_PICKUP_CODE: 'That pickup code is not right. Check the 6 digits and try again.',
  NOT_COLLECTABLE: 'This order cannot be collected right now.',
  CREW_NOT_FOUND: 'No crew matches that code. Check the 6 characters and try again.',
  NOT_CREW_MEMBER: 'You are not a member of this crew.',
  INSUFFICIENT_COINS: 'Not enough available coins for that.',
  COINS_NOT_APPROVED: 'A member has not approved that many coins.',
  TABLE_CAP_EXCEEDED: 'A table can use at most 200 coins.',
  MIN_BILL_NOT_MET: 'A minimum ₹1,000 Dineout bill is required to redeem reserved coins. They stay reserved.',
  BOOKING_NOT_SETTLEABLE: 'This booking cannot be settled now.',
  BOOKING_NOT_CANCELLABLE: 'This booking can no longer be cancelled.',
  BOOKING_ALREADY_SETTLED: 'This bill was already settled.',
  NOT_A_MEMBER: 'You do not have an order in this drop.',
};
export const friendlyError = (code: string): string => FRIENDLY[code] ?? `Something went wrong (${code}).`;
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong.');

/* ---------- money & time ---------- */

/** Integer paise -> "₹1,000" / "₹125.50". */
export const formatInr = (paise: number): string => formatRupees(Math.round(paise));

/** Rupee text ("1,200", "₹800", "799.50") -> integer paise, or null when not a valid amount. */
export function rupeesToPaise(input: string): number | null {
  const clean = input.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [r = '0', p = ''] = clean.split('.');
  return Number(r) * 100 + Number(p.padEnd(2, '0'));
}

const istTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
/** UTC ISO -> "3:30 pm IST". */
export const formatIstTime = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${istTime.format(d)} IST`;
};
