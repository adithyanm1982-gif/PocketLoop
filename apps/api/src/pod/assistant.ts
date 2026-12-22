/**
 * AI Assistant x Essentials Pod helpers (Phase 9A). PURE + DETERMINISTIC + READ-ONLY. SIMULATED (pilot assumptions only).
 *
 * The LLM never searches stock, computes prices, pays, attaches, or touches Instamart order tools. Code does:
 *   parseEssentialsIntent -> buildEssentialsCartFromIntent -> (student confirms in the UI via the normal /pod routes).
 * Nothing here INSERTs/UPDATEs/DELETEs: no pod_order, no stock reservation, no payment, no attach.
 * SQL is portable (`?` placeholders, plain GROUP BY/HAVING) so it runs on SQLite and PostgreSQL. No files, timers or handles.
 */
import { FULFILMENT_MODEL } from './model';
import {
  AssistantIntentSchema, POD_COIN_MAX_PER_ORDER, POD_COIN_RATE_PAISE, POD_MIN_BASKET_PAISE, type AssistantIntent,
} from '@pocketloop/shared';
import type { Queryable } from '../db/client';
import { LOW_STOCK_MAX } from './service';

/* ------------------------------ guardrails ------------------------------ */

export const ASSISTANT_DISALLOWED_ACTIONS = [
  'pay_pod_order', 'attach_pod_order', 'place_food_order', 'book_table', 'instamart_place_order',
] as const;
export type AssistantDisallowedAction = (typeof ASSISTANT_DISALLOWED_ACTIONS)[number];

export class AssistantActionForbiddenError extends Error {
  constructor(public readonly action: string) {
    super(`Assistant action "${action}" is forbidden: the LLM may only suggest; the student confirms payment/attach/ordering in the app`);
    this.name = 'AssistantActionForbiddenError';
  }
}

/** Exact list above, plus a defensive pattern so aliases (e.g. instamart_create_order, pay_order, attach_to_pool) are also refused. */
const FORBIDDEN_PATTERN = /(^|_)(pay|attach|checkout)(_|$)|place_?order|create_?order|book_?table|instamart.*(order|cart|checkout)/;

export function assertAssistantActionAllowed(action: string): void {
  const a = String(action ?? '').trim().toLowerCase().replace(/[\s.\-:/]+/g, '_');
  if ((ASSISTANT_DISALLOWED_ACTIONS as readonly string[]).includes(a) || FORBIDDEN_PATTERN.test(a)) throw new AssistantActionForbiddenError(String(action));
}

/* ------------------------------ intent parsing ------------------------------ */

/** Cue word -> search keyword. A cue only ever yields a keyword that is matched against the REAL catalog; nothing is invented. */
const CUES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bchips?\b/, 'chips'], [/\bbiscuits?\b/, 'biscuits'], [/\bnoodles?\b/, 'noodles'], [/\bpoha\b/, 'poha'], [/\bchikki\b/, 'chikki'],
  [/\bnote\s?books?\b/, 'notebook'], [/\bpens?\b/, 'pen'], [/\bhighlighters?\b/, 'highlighter'], [/\b(desk\s)?lamps?\b/, 'lamp'],
  [/\btooth\s?paste\b/, 'toothpaste'], [/\bshampoo\b/, 'shampoo'], [/\bwater\b/, 'water'], [/\bcold\s?coffee\b/, 'cold coffee'],
  [/\benergy\s?drinks?\b/, 'energy drink'], [/\bstud(y|ying)\b/, 'study'], [/\bexams?\b/, 'exam'],
];
/** Generic category words -> exact pod_skus.category (as seeded). Only used when the student names the category. */
const CATEGORY_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bsnacks?\b/, 'Snacks'], [/\bstationery\b/, 'Stationery'], [/\b(beverages?|drinks?)\b/, 'Beverages'],
  [/\bpersonal\s?care\b/, 'Personal Care'], [/\binstant\s?food\b/, 'Instant Food'],
];
/** Words that signal "this is a shop/essentials request" even without a specific item. */
const ESSENTIALS_ONLY_CUE = /\b(essentials?|stationery|snacks?|groceries|supplies)\b/;

const NUM = '(\\d{1,6}(?:\\.\\d{1,2})?)';
const CUR = '(?:rs\\.?|inr|₹|rupees?)';
const BUDGET_PATTERNS: RegExp[] = [
  new RegExp(`(?:under|below|within|upto|up\\s+to|less\\s+than|at\\s+most|max(?:imum)?|budget(?:\\s+of)?|<=?)\\s*${CUR}?\\s*${NUM}`, 'g'),
  new RegExp(`${CUR}\\s*${NUM}`, 'g'),
  new RegExp(`${NUM}\\s*${CUR}`, 'g'),
];
const MAX_BUDGET_RUPEES = 100_000;

export interface EssentialsIntentDefaults extends Partial<Pick<AssistantIntent, 'maxPrice' | 'diet' | 'deliverBy'>> { gate?: string }

/** Extracts a rupee cap as integer paise from text (first match wins; the tightest pattern first). Returns null if none. */
export function extractMaxPricePaise(text: string): number | null {
  const t = text.toLowerCase().replace(/,/g, '');
  for (const re of BUDGET_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(t);
    const rupees = m ? Number(m[1]) : NaN;
    if (Number.isFinite(rupees) && rupees > 0 && rupees <= MAX_BUDGET_RUPEES) return Math.round(rupees * 100);
  }
  return null;
}

/**
 * Deterministic intent parser. kind='ESSENTIALS' when any cue/category/essentials word is present, else 'MEAL'.
 * Output is validated by AssistantIntentSchema (strict). Never invents items or prices: items = only cue words seen in the text.
 */
export function parseEssentialsIntent(text: string, defaults: EssentialsIntentDefaults = {}): AssistantIntent {
  const raw = String(text ?? '').slice(0, 500);
  const t = raw.toLowerCase();
  const items: string[] = [];
  for (const [re, kw] of CUES) if (re.test(t) && !items.includes(kw)) items.push(kw);
  const category = CATEGORY_WORDS.find(([re]) => re.test(t))?.[1];
  const isEssentials = items.length > 0 || !!category || ESSENTIALS_ONLY_CUE.test(t);

  const maxPrice = extractMaxPricePaise(t) ?? defaults.maxPrice ?? null;
  let cleaned = raw;
  for (const re of BUDGET_PATTERNS) cleaned = cleaned.replace(re, ' ');
  const craving: string | null = cleaned.replace(/\s+/g, ' ').trim().slice(0, 160) || null;

  const diet = /\bnon[\s-]?veg\b/.test(t) ? 'NON_VEG' : /\bveg(etarian)?\b/.test(t) ? 'VEG' : (defaults.diet ?? null);
  return AssistantIntentSchema.parse({
    kind: isEssentials ? 'ESSENTIALS' : 'MEAL',
    maxPrice,
    diet,
    craving,
    deliverBy: defaults.deliverBy ?? null,
    ...(isEssentials && items.length ? { items } : {}),
    ...(isEssentials && category ? { category } : {}),
  });
}

/* ------------------------------ cart builder ------------------------------ */

export type AssistantCartReason = 'NO_ACTIVE_POD' | 'NO_MATCH' | 'OVER_BUDGET';
export interface AssistantCartLine {
  sku_id: string; name: string; category: string; qty: number; price_paise: number; line_paise: number; earn_coins: boolean; on_hand: number;
}
export interface AssistantCart {
  pod: { id: string; name: string; gate: string; shop_name: string } | null;
  items: AssistantCartLine[];
  totalPaise: number;
  eligiblePaise: number;
  coinPreview: number;
  meetsMinBasket: boolean;
  maxPaise: number | null;
  reason: AssistantCartReason | null;
  simulated: true;
}

type PodHead = { id: string; name: string; gate: string; shop_name: string };
type StockRow = {
  id: string; name: string; category: string; price_paise: number | string; earn_coins: number | string;
  student_tag: string | null; avg_daily_demand: number | string; on_hand: number | string;
};

export const ASSISTANT_MAX_LINES = 6;
export const ASSISTANT_FALLBACK_LINES = 3;
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'at', 'with', 'from', 'my', 'me', 'i', 'we', 'is', 'it', 'any', 'some',
  'need', 'want', 'get', 'buy', 'order', 'add', 'give', 'show', 'find', 'please', 'pls', 'can', 'you', 'under', 'below', 'within', 'upto',
  'up', 'less', 'than', 'max', 'maximum', 'budget', 'rs', 'inr', 'rupees', 'rupee', 'essential', 'essentials', 'stuff', 'things', 'items',
  'pack', 'tonight', 'today', 'now', 'night', 'late', 'hostel', 'gate', 'pod', 'something', 'few', 'bit', 'few',
]);

const gateKey = (g: string) => String(g ?? '').trim().toLowerCase();
const norm = (s: string) => s.toLowerCase();
const wordHit = (hay: string, kw: string) => new RegExp(`(^|[^a-z0-9])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(hay);

/** Keywords = intent.items, then craving tokens that survive the stopword filter (so "dumbbell" is a real, unmatched request, not a free pass to popular items). */
function requestedKeywords(intent: AssistantIntent): string[] {
  const out: string[] = [];
  for (const i of intent.items ?? []) { const k = norm(i).trim(); if (k && !out.includes(k)) out.push(k); }
  if (!out.length && intent.craving) {
    for (const tok of norm(intent.craving).split(/[^a-z0-9]+/)) {
      if (tok.length >= 3 && !STOPWORDS.has(tok) && !/^\d+$/.test(tok) && !out.includes(tok)) out.push(tok);
    }
  }
  return out;
}

const emptyCart = (pod: PodHead | null, maxPaise: number | null, reason: AssistantCartReason): AssistantCart => ({
  pod, items: [], totalPaise: 0, eligiblePaise: 0, coinPreview: 0, meetsMinBasket: false, maxPaise, reason, simulated: true,
});

async function activePodsAtGate(db: Queryable, gate: string): Promise<PodHead[]> {
  const g = gateKey(gate);
  if (!g) return [];
  return db.query<PodHead>(
    `SELECT id, name, gate, shop_name FROM pods WHERE status = 'ACTIVE' AND LOWER(TRIM(gate)) = ? ORDER BY name, id`, [g]);
}

async function inStockSkus(db: Queryable, podId: string): Promise<StockRow[]> {
  return db.query<StockRow>(
    `SELECT s.id, s.name, s.category, s.price_paise, s.earn_coins, s.student_tag, s.avg_daily_demand, SUM(m.qty) AS on_hand
       FROM pod_skus s JOIN pod_stock_moves m ON m.sku_id = s.id AND m.pod_id = ?
      GROUP BY s.id, s.name, s.category, s.price_paise, s.earn_coins, s.student_tag, s.avg_daily_demand
     HAVING SUM(m.qty) > 0
      ORDER BY s.id`, [podId]);
}

/**
 * Read-only suggested basket from the first ACTIVE pod at `gate` (ordered by name, id).
 * Filter: on_hand > 0; category (exact, case-insensitive) when given; keyword match on name/category/student_tag when keywords exist.
 * Rank: keyword order (earliest requested first), then avg_daily_demand desc, then sku id. Fallback "popular" ONLY when no category and no keyword was requested.
 * Pack: qty 1 per SKU (never above on_hand), skip any SKU that would exceed maxPrice, stop at ASSISTANT_MAX_LINES (3 for popular fallback).
 */
export async function buildEssentialsCartFromIntent(db: Queryable, args: { gate: string; intent: AssistantIntent }): Promise<AssistantCart> {
  const intent = AssistantIntentSchema.parse(args.intent);
  const maxPaise = intent.maxPrice ?? null;
  const pod = (await activePodsAtGate(db, args.gate))[0] ?? null;
  if (!pod) return emptyCart(null, maxPaise, 'NO_ACTIVE_POD');

  const stock = (await inStockSkus(db, pod.id)).map((r) => ({
    id: r.id, name: r.name, category: r.category, price: Number(r.price_paise), earn: Number(r.earn_coins) === 1,
    tag: r.student_tag ?? '', demand: Number(r.avg_daily_demand), onHand: Number(r.on_hand),
  }));

  const keywords = requestedKeywords(intent);
  const cat = intent.category ? norm(intent.category).trim() : null;
  const specific = keywords.length > 0 || cat !== null;

  const ranked = stock
    .filter((s) => !cat || norm(s.category) === cat)
    .map((s) => {
      const hay = norm(`${s.name} ${s.category} ${s.tag}`);
      const idx = keywords.findIndex((k) => wordHit(hay, k));
      return { s, rank: keywords.length ? idx : 0 };
    })
    .filter((x) => !keywords.length || x.rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.s.demand - a.s.demand || (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0));

  const lineLimit = specific ? ASSISTANT_MAX_LINES : ASSISTANT_FALLBACK_LINES;
  const items: AssistantCartLine[] = [];
  let total = 0;
  for (const { s } of ranked) {
    if (items.length >= lineLimit) break;
    const qty = Math.min(1, s.onHand);
    const line = s.price * qty;
    if (qty < 1 || (maxPaise !== null && total + line > maxPaise)) continue;
    items.push({ sku_id: s.id, name: s.name, category: s.category, qty, price_paise: s.price, line_paise: line, earn_coins: s.earn, on_hand: s.onHand });
    total += line;
  }

  const eligiblePaise = items.reduce((a, l) => a + (l.earn_coins ? l.line_paise : 0), 0);
  const reason: AssistantCartReason | null = items.length ? null : ranked.length ? 'OVER_BUDGET' : 'NO_MATCH';
  return {
    pod, items, totalPaise: total, eligiblePaise,
    coinPreview: Math.min(Math.floor(eligiblePaise / POD_COIN_RATE_PAISE), POD_COIN_MAX_PER_ORDER),
    meetsMinBasket: total >= POD_MIN_BASKET_PAISE, maxPaise, reason, simulated: true,
  };
}

/* ------------------------------ post-join offer ------------------------------ */

export const POST_JOIN_POD_OFFER_MESSAGE = 'Add essentials from your gate pod to this drop';
export type PostJoinPodOffer =
  | { offer: true; podId: string; podName: string; gate: string; message: typeof POST_JOIN_POD_OFFER_MESSAGE; inStockCount: number; lowStockCount: number; fulfilment: typeof FULFILMENT_MODEL; simulated: true }
  | { offer: false };

/** After a student joins a pool: offer the gate's first ACTIVE pod that has >=1 SKU on_hand > 0. Read-only; never attaches or reserves. */
export async function getPostJoinPodOffer(db: Queryable, args: { gate: string }): Promise<PostJoinPodOffer> {
  for (const pod of await activePodsAtGate(db, args.gate)) {
    const stock = await inStockSkus(db, pod.id);
    if (!stock.length) continue;
    const lowStockCount = stock.filter((s) => Number(s.on_hand) <= LOW_STOCK_MAX).length;
    return {
      offer: true, podId: pod.id, podName: pod.name, gate: pod.gate, message: POST_JOIN_POD_OFFER_MESSAGE,
      inStockCount: stock.length, lowStockCount, fulfilment: FULFILMENT_MODEL, simulated: true,
    };
  }
  return { offer: false };
}

/* ------------------------------ route-facing glue (Phase 9B) ------------------------------ */

const rupees = (paise: number) => `₹${paise % 100 === 0 ? paise / 100 : (paise / 100).toFixed(2)}`;

/** Deterministic, code-written summary for an Essentials cart. The LLM never writes this text. */
export function summarizeEssentialsCart(cart: AssistantCart, opts: { hasGate: boolean } = { hasGate: true }): string {
  if (cart.reason === 'NO_ACTIVE_POD') {
    return opts.hasGate ? 'No active essentials pod is available at your gate right now.' : 'Add your gate in your profile so I can check your gate pod for essentials.';
  }
  if (cart.reason === 'NO_MATCH') return 'Your gate pod does not have that in stock right now.';
  if (cart.reason === 'OVER_BUDGET') {
    return cart.maxPaise !== null ? `Nothing in stock at your gate pod fits within ${rupees(cart.maxPaise)}.` : 'Nothing in stock at your gate pod fits that budget.';
  }
  const names = cart.items.map((i) => (i.qty > 1 ? `${i.qty} x ${i.name}` : i.name)).join(', ');
  const parts = [`Suggested from ${cart.pod?.name ?? 'your gate pod'}: ${names} (${rupees(cart.totalPaise)}).`];
  if (cart.coinPreview > 0) parts.push(`You will earn ${cart.coinPreview} coin${cart.coinPreview === 1 ? '' : 's'} after delivery.`);
  if (!cart.meetsMinBasket) parts.push(`Minimum basket is ${rupees(POD_MIN_BASKET_PAISE)}: add ${rupees(POD_MIN_BASKET_PAISE - cart.totalPaise)} more to order.`);
  parts.push('Simulated suggestion: nothing has been ordered or paid.');
  return parts.join(' ');
}

/** The student's gate comes ONLY from their profile (users.gate); never from LLM output or the request body. */
export async function resolveStudentGate(db: Queryable, userId: string): Promise<string | null> {
  const row = (await db.query<{ gate: string | null }>('SELECT gate FROM users WHERE id = ?', [userId]))[0];
  return row?.gate?.trim() ? row.gate : null;
}

export interface EssentialsSearchResponse {
  kind: 'ESSENTIALS';
  status: 'ESSENTIALS_SUGGESTED' | 'ESSENTIALS_UNAVAILABLE';
  intent: AssistantIntent;
  essentialsCart: Pick<AssistantCart, 'items' | 'totalPaise' | 'eligiblePaise' | 'coinPreview' | 'meetsMinBasket' | 'reason' | 'pod' | 'maxPaise'>;
  message: string;
  simulated: true;
}

/** Read-only ESSENTIALS answer for POST /agent/search. Never creates an order, reserves stock, pays or attaches. */
export async function essentialsSearch(db: Queryable, userId: string, intent: AssistantIntent): Promise<EssentialsSearchResponse> {
  const gate = await resolveStudentGate(db, userId);
  const cart = await buildEssentialsCartFromIntent(db, { gate: gate ?? '', intent });
  const { items, totalPaise, eligiblePaise, coinPreview, meetsMinBasket, reason, pod, maxPaise } = cart;
  return {
    kind: 'ESSENTIALS',
    status: items.length ? 'ESSENTIALS_SUGGESTED' : 'ESSENTIALS_UNAVAILABLE',
    intent,
    essentialsCart: { items, totalPaise, eligiblePaise, coinPreview, meetsMinBasket, reason, pod, maxPaise },
    message: summarizeEssentialsCart(cart, { hasGate: gate !== null }),
    simulated: true,
  };
}

/** Post-join offer for a student: gate from their profile; any failure degrades to { offer: false } so a join never breaks. */
export async function podOfferForUser(db: Queryable, userId: string): Promise<PostJoinPodOffer> {
  try {
    const gate = await resolveStudentGate(db, userId);
    return gate ? await getPostJoinPodOffer(db, { gate }) : { offer: false };
  } catch {
    return { offer: false };
  }
}
