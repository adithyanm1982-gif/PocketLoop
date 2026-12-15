/**
 * Strict redaction for the Tool Inspector and logs.
 * Allow-list: only SAFE_KEYS with primitive values survive (after value scrubbing).
 * Everything else becomes "[REDACTED]". Payloads are never kept, only summarised.
 */
export const REDACTED = '[REDACTED]';

export const SAFE_KEYS: ReadonlySet<string> = new Set([
  'query', 'restaurantId', 'date', 'guestCount', 'veg', 'maxPrice', 'minPrice',
  'page', 'pageSize', 'couponCode', 'quantity', 'cuisine', 'slotTime',
]);

const SENSITIVE_KEY = /token|authorization|bearer|secret|password|address|addr|lat|lng|lon|phone|mobile|email|otp|pin|code_hash|payload|cookie/i;
const PHONE = /\+?\d(?:[\s-]?\d){9,}/g;
const BEARER = /bearer\s+[a-z0-9._~+/=-]+/gi;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const COORD = /-?\d{1,3}\.\d{4,}/g;

/** Mask phone numbers, bearer tokens, long opaque strings, emails and coordinates in free text. */
export function scrubString(s: string): string {
  return s
    .replace(BEARER, REDACTED)
    .replace(EMAIL, REDACTED)
    .replace(PHONE, REDACTED)
    .replace(COORD, REDACTED)
    .replace(LONG_TOKEN, REDACTED)
    .slice(0, 120);
}

/** Redact tool arguments for logging/inspection. */
export function redactArgs(args: Record<string, unknown> | undefined | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!args || typeof args !== 'object') return out;
  for (const [k, v] of Object.entries(args)) {
    if (SENSITIVE_KEY.test(k) || !SAFE_KEYS.has(k)) {
      out[k] = REDACTED;
    } else if (typeof v === 'string') {
      out[k] = scrubString(v);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    } else {
      out[k] = REDACTED;
    }
  }
  return out;
}

/** Summarise a full payload without keeping any of it. */
export function redactPayload(_payload: unknown): string {
  return REDACTED;
}
