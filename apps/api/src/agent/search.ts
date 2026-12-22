import { randomUUID } from 'node:crypto';
import { COINS_TIER_LARGE, COINS_TIER_SMALL, DELIVERY_DISCOUNT_PAISE, FOOD_CART_MAX_PAISE, nowIso } from '@pocketloop/shared';
import { getDerivedBudget } from '../auth/budget';
import type { Queryable } from '../db/client';
import type { ManagedSwiggyGateway } from '../mcp/gateway';
import { SwiggyError } from '../mcp/types';
import { simNow } from '../pools/clock';
import { poolKey } from '../pools/key';
import {
  CLARIFY_QUESTION, sanitizeRanking, toMinimalCandidate,
  type Diet, type MealAssistantLLM, type ParsedMealIntent,
} from './llm';

type Obj = Record<string, any>;

export const ATTRIBUTION = { text: 'Powered by Swiggy', provider: 'swiggy' } as const;
export const MAX_CANDIDATES = 8;
const MAX_MENU_PAGES = 6;
const MENU_PAGE_SIZE = 20;
/** Cart errors that just mean "this candidate can't be priced"; anything else (auth, blocked tool, network) propagates. */
const SKIPPABLE = new Set([
  'CART_CAP_EXCEEDED', 'ITEM_OUT_OF_STOCK', 'ITEM_NOT_FOUND', 'RESTAURANT_CLOSED', 'RESTAURANT_NOT_FOUND',
  'INVALID_QUANTITY', 'CART_RESTAURANT_MISMATCH',
]);

export interface AgentSearchRequest {
  prompt: string;
  maxPricePaise?: number;
  diet?: Diet;
  deliverBy?: string;
}

export interface OpenPoolInfo { id: string; memberCount: number; deadline: string }

export interface AgentOption {
  optionId: string;
  restaurantId: string;
  restaurantName: string;
  menuItemId: string;
  name: string;
  veg: boolean;
  soloTotalPaise: number;
  pooledTotalPaise: number;
  /** True when the cart already has a free delivery fee (e.g. a membership): pooling saves nothing on delivery. */
  freeDeliveryMember: boolean;
  /** COINS_ONLY for free-delivery members (no Rs 10 delivery discount); otherwise discount + coins. */
  rewardTier: 'DISCOUNT_AND_COINS' | 'COINS_ONLY';
  pricing: Record<string, number>;
  coinTierSmall: number;
  coinTierLarge: number;
  simulated: true;
  openPool: OpenPoolInfo | null;
}
export type OverBudgetOption = AgentOption & { overByPaise: number };

export type AgentSearchStatus = 'OK' | 'OVER_BUDGET' | 'NO_MATCH' | 'CLARIFICATION_NEEDED';

export interface AgentSearchResponse {
  status: AgentSearchStatus;
  clarificationQuestion?: string;
  parsedIntent: ParsedMealIntent;
  effectiveCapPaise: number | null;
  options: AgentOption[];
  nearestOverBudgetOption: OverBudgetOption | null;
  attribution: typeof ATTRIBUTION;
}

export interface SearchDeps {
  db: Queryable;
  gateway: Pick<ManagedSwiggyGateway, 'callAsLlm'>;
  llm: MealAssistantLLM;
  now?: () => Date;
}

interface Candidate {
  restaurantId: string;
  restaurantName: string;
  cuisines: string;
  item: Obj;
  score: number;
  main: boolean;
}

const isSolo = (name: string) => !/\b(party|platter|bucket|family)\b|serves\s*(?:[2-9]|\d{2,})/i.test(name);
const isMain = (category: string) => !/beverage|dessert|side/i.test(category);

export async function agentSearch(deps: SearchDeps, userId: string, req: AgentSearchRequest): Promise<AgentSearchResponse> {
  const { db, gateway, llm } = deps;
  const now = deps.now?.() ?? simNow();
  const corr = randomUUID();
  const call = async (tool: string, args: Record<string, unknown>): Promise<Obj> => {
    const r = await gateway.callAsLlm(userId, 'food', tool, args, corr);
    return r && typeof r === 'object' && !Array.isArray(r) ? (r as Obj) : {}; // never let an odd payload crash the search
  };

  // 1. profile + derived budget
  const gateRow = (await db.query<{ gate: string | null }>('SELECT gate FROM users WHERE id = ?', [userId]))[0];
  const gate = gateRow?.gate ?? null;
  const budget = await getDerivedBudget(db, userId, undefined, now);

  // 2. intent (the LLM only ever sees the typed prompt + a boolean)
  const parsed = await llm.parseIntent(req.prompt, { hasBudget: budget.hasBudget });
  const intent: ParsedMealIntent = { ...parsed };
  if (req.diet) intent.diet = req.diet;
  if (req.deliverBy) intent.deliverBy = req.deliverBy;
  if (req.maxPricePaise !== undefined) intent.maxPricePaise = req.maxPricePaise;

  const base = { parsedIntent: intent, attribution: ATTRIBUTION };
  if (parsed.needsClarification && req.maxPricePaise === undefined) {
    return {
      status: 'CLARIFICATION_NEEDED',
      clarificationQuestion: parsed.clarificationQuestion || CLARIFY_QUESTION,
      effectiveCapPaise: null, options: [], nearestOverBudgetOption: null, ...base,
      parsedIntent: { ...intent, needsClarification: true },
    };
  }
  intent.needsClarification = false;
  delete intent.clarificationQuestion;

  // 3. effective cap
  const effectiveCapPaise: number | undefined =
    // A saved budget that is used up caps at 0 (everything is over budget) rather than silently lifting the cap.
    req.maxPricePaise ?? parsed.maxPricePaise ?? (budget.hasBudget ? (budget.remainingPaise > 0 ? budget.suggestedMealCapPaise : 0) : undefined);
  const diet: Diet = intent.diet ?? 'ANY';
  const empty = (status: AgentSearchStatus): AgentSearchResponse => ({
    status, effectiveCapPaise: effectiveCapPaise ?? null, options: [], nearestOverBudgetOption: null, ...base,
  });

  // 4. campus gate address + OPEN restaurants only
  const addrData = await call('get_addresses', {});
  const addresses: Obj[] = Array.isArray(addrData.addresses) ? addrData.addresses : [];
  const g = gate?.trim().toLowerCase();
  const address =
    (g ? addresses.find((a) => String(a.gate ?? a.label ?? '').trim().toLowerCase() === g) : undefined) ??
    addresses.find((a) => a.isDefault) ?? addresses[0];
  const rData = await call('search_restaurants', address ? { addressId: address.address_id } : {});
  const restaurants: Obj[] = (Array.isArray(rData.restaurants) ? rData.restaurants : []).filter((r: Obj) => r.availabilityStatus === 'OPEN');

  // 5. menus -> strict in-code filters
  const toks = (intent.craving ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const candidates: Candidate[] = [];
  for (const r of restaurants) {
    for (let page = 1; page <= MAX_MENU_PAGES; page++) {
      const menu = await call('get_restaurant_menu', {
        restaurantId: r.restaurantId, page, pageSize: MENU_PAGE_SIZE, ...(diet === 'VEG' ? { veg: true } : {}),
      });
      if (menu.availabilityStatus !== undefined && menu.availabilityStatus !== 'OPEN') break;
      for (const item of (Array.isArray(menu.items) ? menu.items : []) as Obj[]) {
        if (item.inStock !== true) continue;
        if (diet === 'VEG' && item.veg !== true) continue;
        if (diet === 'NON_VEG' && item.veg !== false) continue;
        if (typeof item.menu_item_id !== 'string' || !Number.isInteger(item.pricePaise)) continue;
        const name = String(item.name ?? '');
        if (!isSolo(name)) continue;
        const cuisines = Array.isArray(r.cuisines) ? r.cuisines.join(' ') : '';
        const hay = `${name} ${item.category ?? ''} ${r.name ?? ''} ${cuisines}`.toLowerCase();
        candidates.push({
          restaurantId: String(r.restaurantId), restaurantName: String(r.name ?? ''), cuisines, item,
          score: toks.filter((w) => hay.includes(w)).length,
          main: isMain(String(item.category ?? '')),
        });
      }
      if (menu.hasMore !== true) break;
    }
  }
  // Pricing order. Items whose menu price fits the cap come first (craving, then mains, then cheapest); the rest are
  // ordered purely by price so the over-budget fallback still finds the genuinely nearest option within MAX_CANDIDATES.
  const fits = (c: Candidate) => effectiveCapPaise === undefined || c.item.pricePaise <= effectiveCapPaise;
  candidates.sort((a, b) => {
    const fa = fits(a), fb = fits(b);
    if (fa !== fb) return fa ? -1 : 1;
    if (fa) return b.score - a.score || Number(b.main) - Number(a.main) || a.item.pricePaise - b.item.pricePaise || a.item.menu_item_id.localeCompare(b.item.menu_item_id);
    return a.item.pricePaise - b.item.pricePaise || a.item.menu_item_id.localeCompare(b.item.menu_item_id);
  });

  // 6. authoritative pricing through the real cart (sequential: one cart per user)
  const priced: AgentOption[] = [];
  let lastRestaurant: string | undefined;
  try {
    for (const c of candidates.slice(0, MAX_CANDIDATES)) {
      try {
        lastRestaurant = c.restaurantId;
        await call('update_food_cart', {
          restaurantId: c.restaurantId, clearExisting: true, items: [{ menu_item_id: c.item.menu_item_id, quantity: 1 }],
        });
        const cart = await call('get_food_cart', {});
        const toPay = cart?.pricing?.to_pay;
        const line = Array.isArray(cart.items) ? cart.items[0] : undefined;
        // Section 7: a member whose cart already has no delivery fee must not get the Rs 10 delivery discount again.
        const pr = (cart.pricing ?? {}) as Obj;
        const deliveryFee: unknown = pr.delivery_fee ?? pr.delivery_paise ?? pr.deliveryFee;
        const freeDeliveryMember = Number.isInteger(deliveryFee) && deliveryFee === 0;
        if (!Number.isInteger(toPay) || toPay <= 0 || toPay > FOOD_CART_MAX_PAISE) continue;
        if (cart.restaurantId !== c.restaurantId || line?.menu_item_id !== c.item.menu_item_id) continue; // stale/mismatched cart
        priced.push({
          optionId: `${c.restaurantId}:${c.item.menu_item_id}`,
          restaurantId: c.restaurantId,
          restaurantName: c.restaurantName,
          menuItemId: c.item.menu_item_id,
          name: String(c.item.name),
          veg: c.item.veg === true,
          soloTotalPaise: toPay,
          pooledTotalPaise: freeDeliveryMember ? toPay : Math.max(0, toPay - DELIVERY_DISCOUNT_PAISE),
          freeDeliveryMember,
          rewardTier: freeDeliveryMember ? 'COINS_ONLY' : 'DISCOUNT_AND_COINS',
          pricing: Object.fromEntries(Object.entries(cart.pricing as Obj).filter(([, v]) => Number.isInteger(v))) as Record<string, number>,
          coinTierSmall: COINS_TIER_SMALL,
          coinTierLarge: COINS_TIER_LARGE,
          simulated: true,
          openPool: null,
        });
      } catch (e) {
        if (!(e instanceof SwiggyError) || !SKIPPABLE.has(e.code)) throw e;
      }
    }
  } finally {
    if (lastRestaurant) {
      // leave the user's real cart clean; best-effort
      try { await call('update_food_cart', { restaurantId: lastRestaurant, clearExisting: true, items: [] }); } catch { /* ignore */ }
    }
  }
  if (priced.length === 0) return empty('NO_MATCH');

  // 7. open pools for (gate, restaurant)
  if (gate) {
    const cache = new Map<string, OpenPoolInfo | null>();
    for (const o of priced) {
      if (!cache.has(o.restaurantId)) {
        const rows = await db.query<{ id: string; deadline: string; member_count: number | string }>(
          `SELECT p.id, p.deadline, (SELECT COUNT(*) FROM members m WHERE m.pool_id = p.id AND m.state <> 'CANCELLED') AS member_count
           FROM pools p WHERE p.key = ? AND p.restaurant_id = ? AND p.state = 'OPEN' AND p.deadline > ? LIMIT 1`,
          [poolKey(gate, o.restaurantId), o.restaurantId, nowIso(now)],
        );
        const p = rows[0];
        cache.set(o.restaurantId, p ? { id: p.id, memberCount: Number(p.member_count), deadline: p.deadline } : null);
      }
      o.openPool = cache.get(o.restaurantId) ?? null;
    }
  }

  // 8. budget enforcement
  const within = effectiveCapPaise === undefined ? priced : priced.filter((o) => o.soloTotalPaise <= effectiveCapPaise);
  if (within.length > 0) {
    let order: string[];
    try {
      order = sanitizeRanking(await llm.rankOptions(intent, within.map(toMinimalCandidate)), within);
    } catch {
      order = within.map((o) => o.optionId);
    }
    const byId = new Map(within.map((o) => [o.optionId, o]));
    const options = order.map((id) => byId.get(id)!).filter(Boolean);
    return { status: 'OK', effectiveCapPaise: effectiveCapPaise ?? null, options, nearestOverBudgetOption: null, ...base };
  }
  const nearest = [...priced].sort((a, b) => a.soloTotalPaise - b.soloTotalPaise || a.optionId.localeCompare(b.optionId))[0]!;
  return {
    status: 'OVER_BUDGET', effectiveCapPaise: effectiveCapPaise ?? null, options: [],
    nearestOverBudgetOption: { ...nearest, overByPaise: nearest.soloTotalPaise - (effectiveCapPaise ?? 0) }, ...base,
  };
}
