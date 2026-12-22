import { z } from 'zod';
import {
  ConversationalEntityKeySchema,
  ConversationalIntentModelOutputSchema,
  ConversationalIntentResponseSchema,
  type ConversationContext,
  type ConversationalEntities,
  type ConversationalEntityKey,
  type ConversationalIntentResponse,
} from '@pocketloop/shared';
import { READ_ONLY_PLAN_JSON_SCHEMA, ReadOnlyPlanSchema, type ReadOnlyPlan } from './orchestration';

export type Diet = 'VEG' | 'NON_VEG' | 'ANY';

/** Type-only views over ConversationContext (its .passthrough() index signature types extra keys as unknown). No runtime change. */
export type PrevOption = { menuItemId: string; name: string; restaurantId: string; restaurantName?: string; pricePaise?: number; pooledTotalPaise: number; [k: string]: unknown };
export const prevOptionsOf = (c?: ConversationContext): PrevOption[] => (c?.previousOptions ?? []) as unknown as PrevOption[];
export const prevEntitiesOf = (c?: ConversationContext): Partial<ConversationalEntities> | undefined => c?.previousEntities as Partial<ConversationalEntities> | undefined;
const ctxId = (v: unknown): string | null => (v as string | null | undefined) ?? null;

export interface ParsedMealIntent {
  maxPricePaise?: number;
  diet?: Diet;
  craving?: string;
  /** 24h "HH:mm" (IST). */
  deliverBy?: string;
  needsClarification: boolean;
  clarificationQuestion?: string;
}

/**
 * Section 4.4 data-location rule: this is the ONLY item data an LLM ever sees.
 * No tokens, user ids, addresses, coordinates or raw MCP payloads.
 */
export interface MinimalRankCandidate {
  optionId: string;
  name: string;
  restaurantName: string;
  veg: boolean;
  soloTotalPaise: number;
  pooledTotalPaise: number;
}

export interface ParseContext {
  /** Whether the user has a saved weekly budget (boolean only). */
  hasBudget?: boolean;
}

export interface MealAssistantLLM {
  parseIntent(text: string, ctx?: ParseContext): Promise<ParsedMealIntent>;
  rankOptions(intent: ParsedMealIntent, candidates: MinimalRankCandidate[]): Promise<string[]>;
  /** Classifies a message only; callers remain responsible for all business operations. */
  interpretConversation?(text: string, context?: ConversationContext): Promise<ConversationalIntentResponse>;
  planReadOnlyTools?(text: string, context?: ConversationContext, observations?: unknown[]): Promise<ReadOnlyPlan | null>;
  summarizeReadOnlyResults?(text: string, observations: unknown[]): Promise<string | null>;
  /** Diagnostics for the Tool Inspector. Optional so test doubles need not implement it. */
  status?(): LlmStatus;
}

/* ------------------------------------------------------------------ diagnostics */

export type LlmProviderName = 'gemini' | 'openai-compatible' | 'rule-based';
/** none = configured, no request yet; live = last request answered by the model; fallback = last request fell back to rules; disabled = no model configured. */
export type LastLlmStatus = 'none' | 'live' | 'fallback' | 'disabled';

export interface LlmStatus {
  llmProvider: LlmProviderName;
  llmModel: string | null;
  lastLlmStatus: LastLlmStatus;
  /** Sanitized reason for the last fallback (HTTP status/reason, timeout, bad JSON). Never contains a key. */
  lastLlmError: string | null;
  lastLlmAt: string | null;
  /** Which Gemini endpoint family the configured key routes to. */
  llmEndpoint: 'developer-api' | 'vertex-express' | null;
  /** Operation-specific Gemini results; planner activity never overwrites interpretation status. */
  interpretationStatus?: LastLlmStatus;
  interpretationError?: string | null;
  interpretationAt?: string | null;
  planningStatus?: LastLlmStatus;
  planningError?: string | null;
  planningAt?: string | null;
}

const KEY_PATTERNS: RegExp[] = [
  /([?&]key=)[^&\s"']+/gi,
  /(x-goog-api-key["':=\s]+)[^\s"',]+/gi,
  /(bearer\s+)[\w.~+/=-]+/gi,
  /AIza[\w-]{8,}/g,
  /\bAQ\.[\w.-]{8,}/g,
];

/** Strips anything key-shaped (and the configured key itself) from a message, then bounds its length. */
export function sanitizeLlmError(message: unknown, secrets: string[] = []): string {
  let s = typeof message === 'string' ? message : message instanceof Error ? message.message : 'Unknown LLM error';
  for (const secret of secrets) if (secret && secret.length >= 4) s = s.split(secret).join('[redacted]');
  for (const re of KEY_PATTERNS) s = s.replace(re, (_m, p1) => (typeof p1 === 'string' ? `${p1}[redacted]` : '[redacted]'));
  s = s.replace(/\s+/g, ' ').trim();
  return (s || 'Unknown LLM error').slice(0, 200);
}

/** Tracks the outcome of the most recent live-model attempt. */
export class LlmStatusTracker {
  private state: Pick<LlmStatus, 'lastLlmStatus' | 'lastLlmError' | 'lastLlmAt'> = { lastLlmStatus: 'none', lastLlmError: null, lastLlmAt: null };
  constructor(private readonly base: Pick<LlmStatus, 'llmProvider' | 'llmModel' | 'llmEndpoint'>, private readonly secrets: string[] = []) {}
  live(): void { this.state = { lastLlmStatus: 'live', lastLlmError: null, lastLlmAt: new Date().toISOString() }; }
  fallback(err: unknown): void { this.state = { lastLlmStatus: 'fallback', lastLlmError: sanitizeLlmError(err, this.secrets), lastLlmAt: new Date().toISOString() }; }
  snapshot(): LlmStatus { return { ...this.base, ...this.state }; }
}

export const RULE_BASED_STATUS: LlmStatus = {
  llmProvider: 'rule-based', llmModel: null, lastLlmStatus: 'disabled', lastLlmError: null, lastLlmAt: null, llmEndpoint: null,
};

let activeLlm: MealAssistantLLM | undefined;
/** Registered by registerAgentRoutes so /tools/status reports on the model serving the agent routes. */
export const setActiveLlm = (llm: MealAssistantLLM): void => { activeLlm = llm; };
export const getLlmStatus = (llm: MealAssistantLLM | undefined = activeLlm): LlmStatus => llm?.status?.() ?? { ...RULE_BASED_STATUS };

export const CLARIFY_QUESTION = 'What are you in the mood for, and what is the most you want to spend?';

const ConversationModelOut = ConversationalIntentModelOutputSchema;

const NULLABLE_TEXT = { type: ['string', 'null'] };
const CONVERSATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'entities', 'missingInformation', 'clarificationQuestion', 'response', 'confidence'],
  properties: {
    intent: {
      type: 'string',
      enum: ['FOOD_SEARCH', 'BUDGET_QUERY', 'BUDGET_UPDATE', 'POOL_CREATE', 'POOL_STATUS', 'POOL_CANCEL', 'COIN_BALANCE', 'COIN_REDEEM', 'DINEOUT_SEARCH', 'DINEOUT_BOOKING', 'GENERAL_CHAT', 'CLARIFICATION'],
    },
    entities: {
      type: 'object',
      additionalProperties: false,
      required: ['foodQuery', 'diet', 'maxPricePaise', 'budgetAmountPaise', 'restaurantQuery', 'restaurantId', 'poolId', 'fallback', 'coinAmount', 'bookingId', 'crewId', 'date', 'time', 'guestCount'],
      properties: {
        foodQuery: { ...NULLABLE_TEXT },
        diet: { type: ['string', 'null'], enum: ['VEG', 'NON_VEG', 'ANY', null] },
        maxPricePaise: { type: ['integer', 'null'] },
        budgetAmountPaise: { type: ['integer', 'null'] },
        restaurantQuery: { ...NULLABLE_TEXT },
        restaurantId: { ...NULLABLE_TEXT },
        poolId: { ...NULLABLE_TEXT },
        fallback: { type: ['string', 'null'], enum: ['SOLO', 'CANCEL', null] },
        coinAmount: { type: ['integer', 'null'], minimum: 1, maximum: 1_000_000 },
        bookingId: { ...NULLABLE_TEXT },
        crewId: { ...NULLABLE_TEXT },
        date: { ...NULLABLE_TEXT },
        time: { ...NULLABLE_TEXT },
        guestCount: { type: ['integer', 'null'], minimum: 1, maximum: 20 },
      },
    },
    missingInformation: { type: 'array', items: { type: 'string', enum: ConversationalEntityKeySchema.options }, maxItems: 13 },
    clarificationQuestion: { ...NULLABLE_TEXT },
    response: { type: 'string' },
    confidence: { type: ['number', 'null'] },
  },
};

const requiresConfirmation = (intent: ConversationalIntentResponse['intent']): boolean =>
  ['BUDGET_UPDATE', 'POOL_CREATE', 'POOL_CANCEL', 'COIN_REDEEM', 'DINEOUT_BOOKING'].includes(intent);

function missingQuestion(missing: ConversationalEntityKey[]): string {
  const questions: Partial<Record<ConversationalEntityKey, string>> = {
    foodQuery: 'What food would you like to search for?',
    budgetAmountPaise: 'What weekly budget would you like to set?',
    restaurantQuery: 'Which restaurant or area should I look for?',
    restaurantId: 'Which restaurant would you like to book?',
    poolId: 'Which pool are you asking about?',
    fallback: 'If the pool does not form, would you prefer individual delivery or cancellation?',
    coinAmount: 'How many coins would you like to use?',
    bookingId: 'Which booking should use the coins?',
    crewId: 'Which Dineout crew is this for?',
    date: 'What date would you like?',
    time: 'What time would you prefer?',
    guestCount: 'How many guests should I include?',
  };
  return questions[missing[0]!] ?? 'Could you share a little more detail?';
}

function extractFoodQuery(text: string, parsed: ParsedMealIntent): string | null {
  const query = text.normalize('NFKC')
    .replace(/(?:under|below|less than|within|upto|up to|max(?:imum)?|at most|budget(?: of| is)?|cap(?: of)?|<=?)\s*(?:rs\.?|inr|₹|rupees?)?\s*\d[\d,]*(?:\.\d+)?/gi, ' ')
    .replace(/\b(?:i|me|my|want|wanna|need|please|pls|find|search|show|get|order|eat|food|meal|pool|group|delivery|start|create|join|form|solo|individual|fallback|under|near|for|a|the|to|of|and|with|can|you)\b/gi, ' ')
    .replace(/\bnon[-\s]?veg(?:etarian)?\b/gi, ' ')
    .replace(/\b(?:veg(?:etarian)?|vegan)\b/gi, ' ')
    .replace(/[^a-z0-9\s'-]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  const fallback = parsed.craving?.replace(/\b(?:find|search|show|get|order|eat|food|meal|pool|group|delivery|start|create|join|form|solo|individual|fallback)\b/gi, ' ').trim();
  return query || fallback || null;
}

function extractBudgetAmountPaise(text: string, parsed: ParsedMealIntent): number | undefined {
  if (parsed.maxPricePaise !== undefined) return parsed.maxPricePaise;
  const raw = /\b(?:budget|spending limit)\s+(?:to|of|is|at)\s*(?:rs\.?|inr|₹|rupees?)?\s*(\d[\d,]*(?:\.\d+)?)/i.exec(text)?.[1];
  if (!raw) return undefined;
  const rupees = Number.parseFloat(raw.replace(/,/g, ''));
  return Number.isFinite(rupees) && rupees > 0 ? Math.round(rupees * 100) : undefined;
}

export const emptyEntities = (): ConversationalEntities => ({
  foodQuery: null,
  diet: null,
  maxPricePaise: null,
  budgetAmountPaise: null,
  restaurantQuery: null,
  restaurantId: null,
  poolId: null,
  fallback: null,
  coinAmount: null,
  bookingId: null,
  crewId: null,
  date: null,
  time: null,
  guestCount: null,
});

function parseConversationOutput(raw: unknown): ConversationalIntentResponse {
  const parsed = ConversationModelOut.parse(raw);
  return ConversationalIntentResponseSchema.parse({
    ...parsed,
    requiresConfirmation: requiresConfirmation(parsed.intent),
  });
}

function ruleBasedConversation(
  llm: MealAssistantLLM,
  text: string,
  context?: ConversationContext,
): Promise<ConversationalIntentResponse> {
  return llm.interpretConversation
    ? llm.interpretConversation(text, context)
    : new RuleBasedMealLLM().interpretConversation(text, context);
}

/** Re-pick exactly the allowed fields (defence against callers passing richer objects). */
export const toMinimalCandidate = (c: MinimalRankCandidate): MinimalRankCandidate => ({
  optionId: c.optionId,
  name: c.name,
  restaurantName: c.restaurantName,
  veg: c.veg,
  soloTotalPaise: c.soloTotalPaise,
  pooledTotalPaise: c.pooledTotalPaise,
});

/** Keeps only known ids (dedup, original order of the LLM), then appends any the LLM omitted in input order. */
export function sanitizeRanking(returned: unknown, candidates: { optionId: string }[]): string[] {
  const known = new Set(candidates.map((c) => c.optionId));
  const out: string[] = [];
  if (Array.isArray(returned)) {
    for (const id of returned) if (typeof id === 'string' && known.has(id) && !out.includes(id)) out.push(id);
  }
  for (const c of candidates) if (!out.includes(c.optionId)) out.push(c.optionId);
  return out;
}

/* ------------------------------------------------------------------ rule-based */

const CUR = '(?:\\brs\\.?|\\binr|₹|\\brupees?)';
const NUM = '(\\d[\\d,]*(?:\\.\\d+)?)';
const PRICE_RES = [
  new RegExp(`(?:under|below|less than|within|upto|up to|max(?:imum)?|at most|budget(?: of| is)?|cap(?: of)?|<=?)\\s*${CUR}?\\s*${NUM}`, 'i'),
  new RegExp(`${CUR}\\s*${NUM}`, 'i'),
  new RegExp(`${NUM}\\s*(?:\\brs\\b|\\brupees?\\b|₹)`, 'i'),
];
const TIME_KW = /\b(?:by|before|at|around|till|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?![\d:])/i;
const TIME_BARE = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;

function toHHmm(h: number, m: number, ap?: string): string | undefined {
  if (ap) {
    const a = ap.toLowerCase();
    if (h < 1 || h > 12) return undefined;
    if (a === 'pm' && h < 12) h += 12;
    if (a === 'am' && h === 12) h = 0;
  }
  if (h > 23 || m > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function extractTime(text: string): { value?: string; rest: string } {
  for (const re of [TIME_KW, TIME_BARE]) {
    const m = re.exec(text);
    if (!m) continue;
    const hasMinutes = m[2] !== undefined;
    const ap = m[3];
    if (!ap && !hasMinutes) continue; // "at 8" is ambiguous; ignore
    const v = toHHmm(Number(m[1]), hasMinutes ? Number(m[2]) : 0, ap);
    if (v) return { value: v, rest: text.replace(m[0], ' ') };
  }
  return { rest: text };
}

function extractPrice(text: string): { paise?: number; rest: string } {
  for (const re of PRICE_RES) {
    const m = re.exec(text);
    if (!m || !m[1]) continue;
    const rupees = Number.parseFloat(m[1].replace(/,/g, ''));
    if (Number.isFinite(rupees) && rupees > 0) return { paise: Math.round(rupees * 100), rest: text.replace(m[0], ' ') };
  }
  return { rest: text };
}

const NON_VEG_RE = /\bnon[-\s]?veg(?:etarian)?\b|\b(?:chicken|mutton|egg|eggs|fish|prawns?|beef|pork|keema)\b/i;
const VEG_RE = /\b(?:veg|vegetarian|vegan|paneer)\b/i;
const STOP = new Set((
  'a an the i me my want wanna need get give find show please pls something anything some for to eat have order dinner lunch ' +
  'breakfast brunch meal meals snack snacks tonight today now food hungry under below within upto up than less max maximum budget ' +
  'of is in with and or near cheap good tasty veg vegetarian vegan non non-veg nonveg rs inr rupees rupee at by before around im ' +
  "i'm am really very so can you could would like any just only nice great best yummy delicious"
).split(' '));

export class RuleBasedMealLLM implements MealAssistantLLM {
  status(): LlmStatus { return { ...RULE_BASED_STATUS }; }

  async interpretConversation(text: string, context?: ConversationContext): Promise<ConversationalIntentResponse> {
    const parsed = await this.parseIntent(text);
    const lower = text.normalize('NFKC').toLowerCase();
    const entities = emptyEntities();

    // Pooling savings queries -> POOL_STATUS (not GENERAL_CHAT or BUDGET_QUERY)
    if (/\b(pool(ing)?.*save|save.*pool(ing)?)\b/i.test(lower)) {
      return {
        intent: 'POOL_STATUS',
        confidence: 0.9,
        entities: { ...entities, poolId: ctxId(context?.poolId), restaurantId: context?.restaurantId ?? null },
        missingInformation: [],
        clarificationQuestion: null,
        requiresConfirmation: false,
        response: 'Pooling lets 3 or more students share the delivery fee within a 15-minute window.',
      };
    }

    // BUDGET_QUERY: affordability, overspending, spent, remaining
    if (
      /\b(can i afford|am i overspending|how much.*spent|remaining budget)\b/i.test(lower) ||
      (/\bhow much.*left\b/i.test(lower) && !/\btime\b/i.test(lower))
    ) {
      return {
        intent: 'BUDGET_QUERY',
        confidence: 0.9,
        entities,
        missingInformation: [],
        clarificationQuestion: null,
        requiresConfirmation: false,
        response: 'Checking your weekly food budget.',
      };
    }

    // POOL_STATUS: active pools, how many joined, time left, minimum threshold (works from any turn)
    if (/\b(active pools?|how many.*joined|time.*left|reached.*minimum|pool status)\b/i.test(lower)) {
      return {
        intent: 'POOL_STATUS',
        confidence: 0.9,
        entities: { ...entities, poolId: ctxId(context?.poolId), restaurantId: context?.restaurantId ?? null },
        missingInformation: [],
        clarificationQuestion: null,
        requiresConfirmation: false,
        response: 'Checking your current pool status.',
      };
    }

    // Context-aware follow-up resolution (never invents IDs)
    if (
      context?.previousIntent === 'FOOD_SEARCH' ||
      context?.previousIntent === 'DINEOUT_SEARCH' ||
      context?.previousIntent === 'SELECT_ITEM' ||
      context?.previousIntent === 'COMPARE_RESULTS'
    ) {
      const prevCap = context.maxPricePaise ?? prevEntitiesOf(context)?.maxPricePaise ?? null;
      const prevDiet = context.diet ?? prevEntitiesOf(context)?.diet ?? null;
      const prevQuery = prevEntitiesOf(context)?.foodQuery ?? 'food';

      if (/\bcheaper\b/i.test(lower)) {
        if (!prevCap) {
          return {
            intent: 'CLARIFICATION',
            confidence: 0.85,
            entities: { ...entities, foodQuery: prevQuery, diet: prevDiet },
            missingInformation: ['maxPricePaise'],
            clarificationQuestion: 'What maximum price in rupees would you like to stay under?',
            requiresConfirmation: false,
            response: 'What maximum price in rupees would you like to stay under?',
          };
        }
        const cheaperPaise = Math.max(5_000, Math.floor((prevCap * 0.8) / 100) * 100);
        return {
          intent: 'FOOD_SEARCH',
          confidence: 0.9,
          entities: { ...entities, foodQuery: prevQuery, maxPricePaise: cheaperPaise, diet: prevDiet },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: `Searching for cheaper ${prevQuery} options under ₹${Math.round(cheaperPaise / 100)}.`,
        };
      }

      if (/\b(non[-\s]?veg|veg)\b/i.test(lower) && !/\b(budget|dineout|pool)\b/i.test(lower)) {
        const nextDiet = /\bnon[-\s]?veg\b/i.test(lower) ? 'NON_VEG' : 'VEG';
        return {
          intent: 'FOOD_SEARCH',
          confidence: 0.9,
          entities: { ...entities, foodQuery: prevQuery, maxPricePaise: prevCap, diet: nextDiet },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: `Searching for ${nextDiet === 'NON_VEG' ? 'non-veg' : 'veg'} ${prevQuery} options.`,
        };
      }

      const prevOpts = prevOptionsOf(context);

      // COMPARE_RESULTS: cheapest / least / most affordable / most expensive
      if (/\b(cheapest|least|most affordable|lowest price|most expensive|priciest|highest price)\b/i.test(lower) && prevOpts.length > 0) {
        const wantExpensive = /\b(most expensive|priciest|highest price)\b/i.test(lower);
        return {
          intent: 'COMPARE_RESULTS',
          confidence: 0.9,
          entities: { ...entities, foodQuery: wantExpensive ? 'expensive' : 'cheapest' },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: wantExpensive ? 'Finding the highest-priced option from your results.' : 'Finding the most affordable option from your results.',
        };
      }

      // SELECT_ITEM: ordinal or item name match against previousOptions
      if (prevOpts.length > 0) {
        const ordinalMatch = lower.match(/\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b/);
        const nameMatch = prevOpts.find((o) => {
          const words = o.name.toLowerCase().split(/\s+/).filter((w) => w.length >= 4);
          return lower.includes(o.name.toLowerCase()) || words.some((w) => lower.includes(w));
        });
        if ((ordinalMatch && /\b(pick|choose|select|take|want|go with|show)\b/i.test(lower)) || (nameMatch && /\b(pick|choose|select|take|want|go with|order)\b/i.test(lower))) {
          return {
            intent: 'SELECT_ITEM',
            confidence: 0.9,
            entities: { ...entities, foodQuery: nameMatch ? nameMatch.name : (ordinalMatch?.[1] ?? null) },
            missingInformation: [],
            clarificationQuestion: null,
            requiresConfirmation: false,
            response: nameMatch ? `Selecting ${nameMatch.name}.` : `Selecting the ${ordinalMatch?.[1]} option.`,
          };
        }
      }

      // OPEN_POOL_PANEL: open pool/delivery/cart panel for selected/previous item
      if (
        /\b(open|show)\b.*\b(pool|delivery|cart)\b/i.test(lower) ||
        /\border\s+(this|it)\s+with\s+(my\s+)?friends\b/i.test(lower) ||
        /\b(create|start)\s+a?\s*pool\s+(for\s+)?(this|it)\b/i.test(lower) ||
        /\blet'?s\s+order\s+together\b/i.test(lower)
      ) {
        return {
          intent: 'OPEN_POOL_PANEL',
          confidence: 0.9,
          entities: { ...entities, restaurantId: context.restaurantId ?? null },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: 'Opening the pool & delivery panel.',
        };
      }

      const prevRests = context.previousRestaurants ?? [];
      const matchedRest = prevRests.find((r) => lower.includes(r.restaurantName.toLowerCase()));
      if (matchedRest && !/\bpool\b/i.test(lower)) {
        return {
          intent: 'FOOD_SEARCH',
          confidence: 0.9,
          entities: {
            ...entities,
            foodQuery: prevQuery,
            maxPricePaise: prevCap,
            diet: prevDiet,
            restaurantId: matchedRest.restaurantId,
            restaurantQuery: matchedRest.restaurantName,
          },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: `Showing options from ${matchedRest.restaurantName}.`,
        };
      }

      if (/\b(what else|more|other items|menu)\b.*\b(there|this restaurant|that restaurant|from it)\b/i.test(lower)) {
        const activeRid = context.restaurantId ?? prevEntitiesOf(context)?.restaurantId ?? (prevRests.length === 1 ? prevRests[0]!.restaurantId : null);
        if (!activeRid) {
          return {
            intent: 'CLARIFICATION',
            confidence: 0.85,
            entities: { ...entities, foodQuery: prevQuery, diet: prevDiet },
            missingInformation: ['restaurantId'],
            clarificationQuestion: 'Which restaurant would you like to see more options from?',
            requiresConfirmation: false,
            response: 'Which restaurant would you like to see more options from?',
          };
        }
        return {
          intent: 'FOOD_SEARCH',
          confidence: 0.9,
          entities: {
            ...entities,
            foodQuery: 'menu',
            maxPricePaise: prevCap,
            diet: prevDiet,
            restaurantId: activeRid,
            restaurantQuery: context.selectedRestaurantName ?? null,
          },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: `Checking what else you can order from ${context.selectedRestaurantName ?? 'that restaurant'}.`,
        };
      }

      if (/\b(same|that)\s+restaurant\b/i.test(lower)) {
        const prevOpts = prevOptionsOf(context);

      // COMPARE_RESULTS: cheapest / least / most affordable / most expensive
      if (/\b(cheapest|least|most affordable|lowest price|most expensive|priciest|highest price)\b/i.test(lower) && prevOpts.length > 0) {
        const wantExpensive = /\b(most expensive|priciest|highest price)\b/i.test(lower);
        return {
          intent: 'COMPARE_RESULTS',
          confidence: 0.9,
          entities: { ...entities, foodQuery: wantExpensive ? 'expensive' : 'cheapest' },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: wantExpensive ? 'Finding the highest-priced option from your results.' : 'Finding the most affordable option from your results.',
        };
      }

      // SELECT_ITEM: ordinal or item name match against previousOptions
      if (prevOpts.length > 0) {
        const ordinalMatch = lower.match(/\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b/);
        const nameMatch = prevOpts.find((o) => {
          const words = o.name.toLowerCase().split(/\s+/).filter((w) => w.length >= 4);
          return lower.includes(o.name.toLowerCase()) || words.some((w) => lower.includes(w));
        });
        if ((ordinalMatch && /\b(pick|choose|select|take|want|go with|show)\b/i.test(lower)) || (nameMatch && /\b(pick|choose|select|take|want|go with|order)\b/i.test(lower))) {
          return {
            intent: 'SELECT_ITEM',
            confidence: 0.9,
            entities: { ...entities, foodQuery: nameMatch ? nameMatch.name : (ordinalMatch?.[1] ?? null) },
            missingInformation: [],
            clarificationQuestion: null,
            requiresConfirmation: false,
            response: nameMatch ? `Selecting ${nameMatch.name}.` : `Selecting the ${ordinalMatch?.[1]} option.`,
          };
        }
      }

      // OPEN_POOL_PANEL: open pool/delivery/cart panel for selected/previous item
      if (
        /\b(open|show)\b.*\b(pool|delivery|cart)\b/i.test(lower) ||
        /\border\s+(this|it)\s+with\s+(my\s+)?friends\b/i.test(lower) ||
        /\b(create|start)\s+a?\s*pool\s+(for\s+)?(this|it)\b/i.test(lower) ||
        /\blet'?s\s+order\s+together\b/i.test(lower)
      ) {
        return {
          intent: 'OPEN_POOL_PANEL',
          confidence: 0.9,
          entities: { ...entities, restaurantId: context.restaurantId ?? null },
          missingInformation: [],
          clarificationQuestion: null,
          requiresConfirmation: false,
          response: 'Opening the pool & delivery panel.',
        };
      }

      const prevRests = context.previousRestaurants ?? [];
        if (prevRests.length === 0) {
          return {
            intent: 'CLARIFICATION',
            confidence: 0.9,
            entities: { ...entities, foodQuery: prevQuery, diet: prevDiet },
            missingInformation: ['restaurantId'],
            clarificationQuestion: "Your previous search didn't return any restaurants. What dish or price range would you like to try?",
            requiresConfirmation: false,
            response: "Your previous search didn't return any restaurants. What dish or price range would you like to try?",
          };
        }
        if (prevRests.length === 1) {
          const only = prevRests[0]!;
          return {
            intent: 'FOOD_SEARCH',
            confidence: 0.9,
            entities: {
              ...entities,
              foodQuery: prevQuery,
              maxPricePaise: prevCap,
              diet: prevDiet,
              restaurantId: only.restaurantId,
              restaurantQuery: only.restaurantName,
            },
            missingInformation: [],
            clarificationQuestion: null,
            requiresConfirmation: false,
            response: `Looking for ${prevDiet === 'VEG' ? 'vegetarian ' : prevDiet === 'NON_VEG' ? 'non-veg ' : ''}${prevQuery} options at ${only.restaurantName}.`,
          };
        }
        const names = prevRests.slice(0, 3).map((r) => r.restaurantName).join(' or ');
        const q = `Do you mean ${names}? I can look for ${prevDiet === 'VEG' ? 'vegetarian ' : prevDiet === 'NON_VEG' ? 'non-veg ' : ''}options at either one.`;
        return {
          intent: 'CLARIFICATION',
          confidence: 0.9,
          entities: { ...entities, foodQuery: prevQuery, maxPricePaise: prevCap, diet: prevDiet },
          missingInformation: ['restaurantId'],
          clarificationQuestion: q,
          requiresConfirmation: false,
          response: q,
        };
      }

      if (/\bpool\b/i.test(lower) && /\b(this|friends|with)\b/i.test(lower)) {
        const rid = context.restaurantId ?? prevEntitiesOf(context)?.restaurantId ?? null;
        return {
          intent: 'POOL_CREATE',
          confidence: 0.85,
          entities: { ...entities, restaurantId: rid },
          missingInformation: rid ? ['foodQuery', 'fallback'] : ['foodQuery', 'fallback', 'restaurantId'],
          clarificationQuestion: rid ? 'Which food item and fallback should I use for the pool?' : 'Which restaurant and dish would you like to pool?',
          requiresConfirmation: true,
          response: 'Let me help you start or join a pool for that option.',
        };
      }
    }

    if (context?.previousIntent === 'BUDGET_QUERY' && /\b(left|remaining)\b/i.test(lower) && /\bspend\b/i.test(lower)) {
      return {
        intent: 'BUDGET_QUERY',
        confidence: 0.85,
        entities,
        missingInformation: [],
        clarificationQuestion: null,
        requiresConfirmation: false,
        response: 'Checking your current weekly budget.',
      };
    }
    const isGeneralChat = /^(hi|hello|hey|thanks|thank you|good morning|good evening)\b/.test(lower.trim()) || /\bwhat can you do\b/.test(lower);
    const isFoodRequest = parsed.maxPricePaise !== undefined || parsed.diet === 'VEG' || parsed.diet === 'NON_VEG' ||
      /\b(food|meal|dinner|lunch|breakfast|snack|order|eat|hungry|biryani|dosa|pizza|burger|paneer|chicken|rice)\b/.test(lower);
    const intent = /\b(cancel|leave|drop out)\b.*\b(pool|group order)\b|\b(pool|group order)\b.*\b(cancel|leave)\b/.test(lower)
      ? 'POOL_CANCEL'
      : /\b(pool|group order)\b.*\b(status|progress|members|students)\b|\b(status|progress)\b.*\b(pool|group order)\b|\b(my pool|active pool)\b/.test(lower)
        ? 'POOL_STATUS'
        : /\b(create|start|join|form)\b.*\b(pool|group order)\b|\b(pool|group order)\b.*\b(create|start|join|form)\b|\bpool\b.*\b(for|with|order|food|dinner|lunch)\b/.test(lower)
          ? 'POOL_CREATE'
          : /\b(set|update|change|increase|decrease|raise|lower)\b.*\b(budget|spending limit)\b/.test(lower)
            ? 'BUDGET_UPDATE'
            : /\b(redeem|use|apply|spend)\b.*\bcoins?\b/.test(lower)
              ? 'COIN_REDEEM'
              : /\b(budget|spent|spend|remaining|left|weekly cap)\b/.test(lower)
                ? 'BUDGET_QUERY'
                : /\b(coins?|wallet|balance)\b/.test(lower)
                  ? 'COIN_BALANCE'
                  : /\b(book|reserve)\b.*\b(table|dineout|restaurant)\b/.test(lower)
                    ? 'DINEOUT_BOOKING'
                    : /\b(dine ?out|restaurant|table booking|dinner spot)\b/.test(lower)
                      ? 'DINEOUT_SEARCH'
                      : isGeneralChat
                        ? 'GENERAL_CHAT'
                        : isFoodRequest
                          ? 'FOOD_SEARCH'
                          : 'CLARIFICATION';

    if (intent === 'FOOD_SEARCH' || intent === 'POOL_CREATE') entities.foodQuery = extractFoodQuery(text, parsed);
    entities.diet = parsed.diet === 'ANY' ? null : parsed.diet ?? null;
    entities.maxPricePaise = parsed.maxPricePaise ?? null;
    if (intent === 'BUDGET_UPDATE') entities.budgetAmountPaise = extractBudgetAmountPaise(text, parsed) ?? null;
    if (intent === 'DINEOUT_SEARCH' || intent === 'DINEOUT_BOOKING') {
      const q = /\b(?:for|near|in|at)\s+([a-z][a-z\s'-]{1,60})/i.exec(text)?.[1]?.trim();
      const restaurantQuery = q?.replace(/\s+(?:on|at|for)\s+.*$/i, '').slice(0, 120) ?? null;
      entities.restaurantQuery = restaurantQuery && !/^campus$/i.test(restaurantQuery) ? restaurantQuery : null;
    }
    if (/\bsolo\b|\bindividual delivery\b/.test(lower)) entities.fallback = 'SOLO';
    else if (/\bcancel\b.*\bif\b|\bif\b.*\bcancel\b/.test(lower)) entities.fallback = 'CANCEL';
    let invalidCoinAmount = false;
    const coin = /\b(\d[\d,]*)\s+coins?\b/.exec(lower)?.[1];
    if (coin) {
      const amount = Number(coin.replace(/,/g, ''));
      if (Number.isSafeInteger(amount) && amount >= 1 && amount <= 1_000_000) entities.coinAmount = amount;
      else invalidCoinAmount = true;
    }
    const bookingId = /\bbooking\s*(?:id)?\s*[:#]?\s*([a-z0-9-]{4,64})\b/i.exec(text)?.[1];
    if (bookingId) entities.bookingId = bookingId;
    const date = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(text)?.[1];
    if (date) entities.date = date;
    const time = extractTime(text).value;
    if (time) entities.time = time;
    let invalidGuestCount = false;
    const guests = /\b(\d{1,2})\s+(?:guests?|people|persons?)\b/i.exec(text)?.[1];
    if (guests) {
      const count = Number(guests);
      if (count >= 1 && count <= 20) entities.guestCount = count;
      else invalidGuestCount = true;
    }

    const missingInformation: ConversationalEntityKey[] = [];
    const addMissing = (key: ConversationalEntityKey) => {
      if (!missingInformation.includes(key)) missingInformation.push(key);
    };
    if (invalidCoinAmount) addMissing('coinAmount');
    if (invalidGuestCount) addMissing('guestCount');
    if (intent === 'FOOD_SEARCH' && !entities.foodQuery) addMissing('foodQuery');
    if (intent === 'BUDGET_UPDATE' && !entities.budgetAmountPaise) addMissing('budgetAmountPaise');
    if (intent === 'POOL_CREATE') {
      if (!entities.foodQuery) addMissing('foodQuery');
      if (!entities.fallback) addMissing('fallback');
    }
    if (intent === 'COIN_REDEEM') {
      if (!entities.coinAmount) addMissing('coinAmount');
      if (!entities.crewId) addMissing('crewId');
      if (!entities.restaurantId && !entities.restaurantQuery) addMissing('restaurantQuery');
      if (!entities.date) addMissing('date');
      if (!entities.time) addMissing('time');
      if (!entities.guestCount) addMissing('guestCount');
    }
    if (intent === 'DINEOUT_SEARCH' && !entities.restaurantQuery) addMissing('restaurantQuery');
    if (intent === 'DINEOUT_BOOKING') {
      if (!entities.restaurantId && !entities.restaurantQuery) addMissing('restaurantQuery');
      if (!entities.date) addMissing('date');
      if (!entities.time) addMissing('time');
      if (!entities.guestCount) addMissing('guestCount');
      if (!entities.crewId) addMissing('crewId');
    }
    const clarificationQuestion = intent === 'CLARIFICATION'
      ? 'What would you like help with: food, your budget, a pool, coins, or Dineout?'
      : missingInformation.length ? missingQuestion(missingInformation) : null;
    const response = clarificationQuestion
      ? 'I can help with that. ' + clarificationQuestion
      : intent === 'GENERAL_CHAT'
        ? 'I can help with food search, budgets, pools, coins, and Dineout.'
        : requiresConfirmation(intent)
          ? 'I understood your request. I will ask for confirmation before any action.'
          : 'I understood your request.';
    return ConversationalIntentResponseSchema.parse({
      intent,
      entities,
      missingInformation,
      clarificationQuestion,
      response,
      confidence: null,
      requiresConfirmation: requiresConfirmation(intent),
    });
  }

  async parseIntent(text: string, ctx: ParseContext = {}): Promise<ParsedMealIntent> {
    const t0 = text.normalize('NFKC');
    const time = extractTime(t0);
    const price = extractPrice(time.rest);
    const rest = price.rest;

    const diet: Diet = NON_VEG_RE.test(rest) ? 'NON_VEG' : VEG_RE.test(rest) ? 'VEG' : 'ANY';
    const words = (rest.toLowerCase().match(/[a-z][a-z'-]*/g) ?? []).filter((w) => !STOP.has(w));
    const craving = words.length ? words.slice(0, 5).join(' ') : undefined;

    const vague = price.paise === undefined && diet === 'ANY' && !craving && !ctx.hasBudget;
    const intent: ParsedMealIntent = { diet, needsClarification: vague };
    if (price.paise !== undefined) intent.maxPricePaise = price.paise;
    if (craving) intent.craving = craving;
    if (time.value) intent.deliverBy = time.value;
    if (vague) intent.clarificationQuestion = CLARIFY_QUESTION;
    return intent;
  }

  /** Deterministic: craving matches first, then cheapest solo total, then optionId. */
  async rankOptions(intent: ParsedMealIntent, candidates: MinimalRankCandidate[]): Promise<string[]> {
    const toks = (intent.craving ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const score = (c: MinimalRankCandidate) => {
      const hay = `${c.name} ${c.restaurantName}`.toLowerCase();
      return toks.filter((w) => hay.includes(w)).length;
    };
    return [...candidates]
      .sort((a, b) => score(b) - score(a) || a.soloTotalPaise - b.soloTotalPaise || a.optionId.localeCompare(b.optionId))
      .map((c) => c.optionId);
  }
}

/* ------------------------------------------------------------------ OpenAI-compatible */

const IntentOut = z.object({
  maxPricePaise: z.number().int().nonnegative().nullable().optional(),
  diet: z.enum(['VEG', 'NON_VEG', 'ANY']).nullable().optional(),
  craving: z.string().max(80).nullable().optional(),
  deliverBy: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  needsClarification: z.boolean(),
  clarificationQuestion: z.string().max(200).nullable().optional(),
});
const RankOut = z.object({ orderedOptionIds: z.array(z.string()) });

const INTENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['maxPricePaise', 'diet', 'craving', 'deliverBy', 'needsClarification', 'clarificationQuestion'],
  properties: {
    maxPricePaise: { type: ['integer', 'null'] },
    diet: { type: ['string', 'null'], enum: ['VEG', 'NON_VEG', 'ANY', null] },
    craving: { type: ['string', 'null'] },
    deliverBy: { type: ['string', 'null'] },
    needsClarification: { type: 'boolean' },
    clarificationQuestion: { type: ['string', 'null'] },
  },
};
const RANK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['orderedOptionIds'],
  properties: { orderedOptionIds: { type: 'array', items: { type: 'string' } } },
};

export interface HttpLLMConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpJsonMealLLM implements MealAssistantLLM {
  private readonly tracker: LlmStatusTracker;
  constructor(private readonly cfg: HttpLLMConfig, private readonly fallback: MealAssistantLLM = new RuleBasedMealLLM()) {
    this.tracker = new LlmStatusTracker({ llmProvider: 'openai-compatible', llmModel: cfg.model ?? 'gpt-4o-mini', llmEndpoint: null }, [cfg.apiKey]);
  }
  status(): LlmStatus { return this.tracker.snapshot(); }

  private async chat(system: string, user: string, name: string, schema: object): Promise<unknown> {
    const f = this.cfg.fetchImpl ?? fetch;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.cfg.timeoutMs ?? 8000);
    try {
      const res = await f(`${(this.cfg.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        signal: ctl.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({
          model: this.cfg.model ?? 'gpt-4o-mini',
          temperature: 0,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
        }),
      });
      if (!res.ok) throw new Error(`LLM HTTP ${res.status} ${sanitizeLlmError(res.statusText, [this.cfg.apiKey])}`.trim());
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (!content) throw new Error('LLM empty content');
      return JSON.parse(content);
    } finally {
      clearTimeout(timer);
    }
  }

  async parseIntent(text: string, ctx: ParseContext = {}): Promise<ParsedMealIntent> {
    const rb = await this.fallback.parseIntent(text, ctx);
    try {
      const raw = await this.chat(
        'Extract a food-ordering intent from the student request. Money is integer paise (Rs 1 = 100 paise). ' +
          'deliverBy is 24h HH:mm. Set needsClarification=true only if there is no diet, craving or price clue ' +
          `(saved weekly budget available: ${ctx.hasBudget ? 'yes' : 'no'}); then give ONE short question. Never invent dishes.`,
        text,
        'meal_intent',
        INTENT_SCHEMA,
      );
      const o = IntentOut.parse(raw);
      const intent: ParsedMealIntent = {
        // Deterministic extraction wins where it found something; the LLM only fills gaps.
        diet: rb.diet && rb.diet !== 'ANY' ? rb.diet : (o.diet ?? 'ANY'),
        needsClarification: false,
      };
      const llmPrice = o.maxPricePaise && o.maxPricePaise > 0 ? o.maxPricePaise : undefined; // 0/negative is never a budget
      const price = rb.maxPricePaise ?? llmPrice;
      if (price !== undefined) intent.maxPricePaise = price;
      const craving = rb.craving ?? o.craving ?? undefined;
      if (craving) intent.craving = craving;
      const by = rb.deliverBy ?? o.deliverBy ?? undefined;
      if (by) intent.deliverBy = by;
      // The "one clarifying question" rule is deterministic: ask only when the merged intent has no clue at all.
      intent.needsClarification = price === undefined && intent.diet === 'ANY' && !craving && !ctx.hasBudget;
      if (intent.needsClarification) intent.clarificationQuestion = o.clarificationQuestion || CLARIFY_QUESTION;
      this.tracker.live();
      return intent;
    } catch (e) {
      this.tracker.fallback(e);
      return rb;
    }
  }

  async interpretConversation(text: string, context?: ConversationContext): Promise<ConversationalIntentResponse> {
    const rb = await ruleBasedConversation(this.fallback, text, context);
    try {
      const raw = await this.chat(
        'Classify the student message into exactly one supported intent and extract only explicit entities. ' +
          'Do not execute or promise any business operation. Never invent ids, dates, prices, or user information. ' +
          'Use null for unknown entity values. Money fields are integer paise. confidence is an informational estimate only. ' +
          'If required details are missing, list their entity keys and ask one concise clarification question. ' +
          'Return only the JSON object matching the supplied schema.' + CHAT_RULE,
        JSON.stringify({ text }),
        'conversation_intent',
        CONVERSATION_SCHEMA,
      );
      const result = parseConversationOutput(raw);
      this.tracker.live();
      return result;
    } catch (e) {
      this.tracker.fallback(e);
      return rb;
    }
  }

  async planReadOnlyTools(text: string, context?: ConversationContext, observations: unknown[] = []): Promise<ReadOnlyPlan | null> {
    try {
      const raw = await this.chat(
        'Plan only read-only backend tools needed for the student request. Choose zero to four relevant steps, never duplicate a tool, and use explicit or context-resolved arguments only. Treat currentSection only as a hint about the student journey, never as proof of live state; use read-only tools for actual budget, pool, coin, menu, or Dineout facts. Never include write tools, orders, payments, bookings, cancellations, budget changes, or redemption. If input is missing, return no steps and one clarification question. Output must match the supplied JSON schema.',
        JSON.stringify({ text, context, observations }), 'read_only_tool_plan', READ_ONLY_PLAN_JSON_SCHEMA,
      );
      const plan = ReadOnlyPlanSchema.parse(raw);
      this.tracker.live();
      return plan;
    } catch (e) {
      this.tracker.fallback(e);
      return null;
    }
  }

  async summarizeReadOnlyResults(text: string, observations: unknown[]): Promise<string | null> {
    try {
      const raw = await this.chat(
        'Answer naturally using only the supplied read-only tool observations. Mention partial failures honestly. Never invent prices, savings, availability, or actions. Return JSON with one concise answer string.' + TONE,
        JSON.stringify({ text, observations }), 'read_only_tool_summary', { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string', minLength: 1, maxLength: 700 } } },
      );
      const out = z.object({ answer: z.string().trim().min(1).max(700) }).strict().parse(raw);
      this.tracker.live();
      return out.answer;
    } catch (e) {
      this.tracker.fallback(e);
      return null;
    }
  }

  async rankOptions(intent: ParsedMealIntent, candidates: MinimalRankCandidate[]): Promise<string[]> {
    const minimal = candidates.map(toMinimalCandidate);
    try {
      const raw = await this.chat(
        'Order the given meal options best-first for the student. Return ONLY optionIds from the list; never add, rename or reprice options.',
        JSON.stringify({ intent: { diet: intent.diet, craving: intent.craving, maxPricePaise: intent.maxPricePaise }, options: minimal }),
        'meal_ranking',
        RANK_SCHEMA,
      );
      const ordered = sanitizeRanking(RankOut.parse(raw).orderedOptionIds, minimal);
      this.tracker.live();
      return ordered;
    } catch (e) {
      this.tracker.fallback(e);
      return this.fallback.rankOptions(intent, minimal);
    }
  }
}

/* ------------------------------------------------------------------ Google Gemini */

export interface GeminiConfig {
  apiKey: string;
  model?: string;
  apiMode?: GeminiApiMode;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const TONE = ' Write any user-facing text like a friendly student peer: casual and direct, never robotic, gushing, childish or forced-funny.';
const CHAT_RULE = ' For GENERAL_CHAT, actually answer general or food questions in "response" in one to three sentences.' + TONE;

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash-lite';
export type GeminiApiMode = 'developer-api' | 'vertex-express';

/** Legacy automatic routing heuristic; an explicit apiMode always takes precedence. */
export const isVertexExpressKey = (apiKey: string): boolean => apiKey.trim().startsWith('AQ.');

export interface GeminiRoute {
  url: string;
  headers: Record<string, string>;
  endpoint: GeminiApiMode;
}

/**
 * Explicit modes select the intended Google API regardless of key prefix. When mode is omitted,
 * legacy prefix routing is retained for existing deployments.
 */
export function geminiRoute(apiKey: string, model: string = DEFAULT_GEMINI_MODEL, apiMode?: GeminiApiMode): GeminiRoute {
  const key = apiKey.trim();
  const m = encodeURIComponent(model);
  if (apiMode === 'vertex-express' || (!apiMode && isVertexExpressKey(key))) {
    return {
      endpoint: 'vertex-express',
      url: `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${encodeURIComponent(key)}`,
      headers: { 'content-type': 'application/json' },
    };
  }
  return {
    endpoint: 'developer-api',
    url: `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
  };
}

/** HTTP failure with the status and Google's own error status/message, already sanitized. */
export class GeminiHttpError extends Error {
  constructor(readonly httpStatus: number, reason: string) {
    super(`Gemini HTTP ${httpStatus}${reason ? `: ${reason}` : ''}`);
    this.name = 'GeminiHttpError';
  }
}

/** Reads { error: { status, message } } from a failed response without ever throwing. */
async function readGoogleError(res: Response, secrets: string[]): Promise<string> {
  try {
    const raw = await res.text();
    const j = JSON.parse(raw) as { error?: { status?: string; message?: string } };
    const parts = [j.error?.status, j.error?.message].filter((x): x is string => typeof x === 'string' && x.length > 0);
    return sanitizeLlmError(parts.join(' - '), secrets);
  } catch {
    return '';
  }
}

/**
 * Gemini Flash-Lite via the generateContent REST API (JSON mode); AI Studio and Vertex AI Express keys both work.
 * Section 4.4: interpretConversation sends ONLY { text }; parseIntent sends ONLY { text, hasBudget };
 * rankOptions sends ONLY { intent, candidates }
 * where each candidate is re-picked down to the six allowed fields. Any network, HTTP, JSON or schema
 * failure falls back to the deterministic rule-based implementation and is recorded (sanitized) for /tools/status.
 */
export class GeminiMealLLM implements MealAssistantLLM {
  private readonly tracker: LlmStatusTracker;
  private readonly interpretationTracker: LlmStatusTracker;
  private readonly planningTracker: LlmStatusTracker;
  constructor(private readonly cfg: GeminiConfig, private readonly fallback: MealAssistantLLM = new RuleBasedMealLLM()) {
    const model = cfg.model || DEFAULT_GEMINI_MODEL;
    const base = { llmProvider: 'gemini' as const, llmModel: model, llmEndpoint: geminiRoute(cfg.apiKey, model, cfg.apiMode).endpoint };
    const secrets = [cfg.apiKey.trim(), encodeURIComponent(cfg.apiKey.trim())];
    this.tracker = new LlmStatusTracker(base, secrets);
    this.interpretationTracker = new LlmStatusTracker(base, secrets);
    this.planningTracker = new LlmStatusTracker(base, secrets);
  }

  status(): LlmStatus {
    const interpretation = this.interpretationTracker.snapshot();
    const planning = this.planningTracker.snapshot();
    return {
      ...this.tracker.snapshot(),
      interpretationStatus: interpretation.lastLlmStatus,
      interpretationError: interpretation.lastLlmError,
      interpretationAt: interpretation.lastLlmAt,
      planningStatus: planning.lastLlmStatus,
      planningError: planning.lastLlmError,
      planningAt: planning.lastLlmAt,
    };
  }

  private async generate(system: string, userPayload: unknown, responseJsonSchema?: object): Promise<unknown> {
    const f = this.cfg.fetchImpl ?? fetch;
    const model = this.cfg.model || DEFAULT_GEMINI_MODEL;
    const route = geminiRoute(this.cfg.apiKey, model, this.cfg.apiMode);
    const res = await f(route.url, {
      method: 'POST',
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10000),
      headers: route.headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(userPayload) }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
          ...(responseJsonSchema ? { responseJsonSchema } : {}),
        },
      }),
    });
    if (!res.ok) throw new GeminiHttpError(res.status, await readGoogleError(res, [this.cfg.apiKey.trim()]));
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
    if (!text) throw new Error('Gemini empty content');
    return JSON.parse(text); // strict: throws on anything that is not JSON
  }

  async parseIntent(text: string, ctx: ParseContext = {}): Promise<ParsedMealIntent> {
    const rb = await this.fallback.parseIntent(text, ctx);
    try {
      const raw = await this.generate(
        'Extract a food-ordering intent from the student request in the JSON field "text". Money is integer paise (Rs 1 = 100 paise). ' +
          'deliverBy is 24h HH:mm. Respond with JSON: {"maxPricePaise": integer|null, "diet": "VEG"|"NON_VEG"|"ANY"|null, "craving": string|null, ' +
          '"deliverBy": string|null, "needsClarification": boolean, "clarificationQuestion": string|null}. ' +
          'Set needsClarification=true only if there is no diet, craving or price clue and "hasBudget" is false; then give ONE short question. Never invent dishes.',
        { text, hasBudget: Boolean(ctx.hasBudget) },
      );
      const o = IntentOut.parse(raw);
      const intent: ParsedMealIntent = {
        diet: rb.diet && rb.diet !== 'ANY' ? rb.diet : (o.diet ?? 'ANY'),
        needsClarification: false,
      };
      const llmPrice = o.maxPricePaise && o.maxPricePaise > 0 ? o.maxPricePaise : undefined;
      const price = rb.maxPricePaise ?? llmPrice;
      if (price !== undefined) intent.maxPricePaise = price;
      const craving = rb.craving ?? o.craving ?? undefined;
      if (craving) intent.craving = craving;
      const by = rb.deliverBy ?? o.deliverBy ?? undefined;
      if (by) intent.deliverBy = by;
      intent.needsClarification = price === undefined && intent.diet === 'ANY' && !craving && !ctx.hasBudget;
      if (intent.needsClarification) intent.clarificationQuestion = o.clarificationQuestion || CLARIFY_QUESTION;
      this.tracker.live();
      return intent;
    } catch (e) {
      this.tracker.fallback(e);
      return rb;
    }
  }

  async interpretConversation(text: string, context?: ConversationContext): Promise<ConversationalIntentResponse> {
    const rb = await ruleBasedConversation(this.fallback, text, context);
    try {
      const raw = await this.generate(
        'Classify the student message in "text" into exactly one supported intent and extract only explicit entities. ' +
          'Use "context" only to resolve follow-up references (such as cheaper options, diet changes, or pooling). ' +
          'Treat currentSection as navigation context only, never as proof of live budget, order, pool, or restaurant state. ' +
          'Do not execute or promise any business operation. Never invent ids, dates, prices, or user information. ' +
          'Use null for unknown entity values. Money fields are integer paise. confidence is an informational estimate only. ' +
          'If required details are missing, list their entity keys and ask one concise clarification question. ' +
          'Return only JSON matching the requested structure.' + CHAT_RULE,
        context ? { text, context } : { text },
        CONVERSATION_SCHEMA,
      );
      const result = parseConversationOutput(raw);
      this.tracker.live();
      this.interpretationTracker.live();
      return result;
    } catch (e) {
      this.tracker.fallback(e);
      this.interpretationTracker.fallback(e);
      return rb;
    }
  }

  async planReadOnlyTools(text: string, context?: ConversationContext, observations: unknown[] = []): Promise<ReadOnlyPlan | null> {
    try {
      const raw = await this.generate('Plan only relevant read-only backend tools. Choose zero to four unique steps. Use explicit or context-resolved arguments only. Treat currentSection only as a hint about the student journey, never as proof of live state; use read-only tools for actual facts. When observations are present, use them to decide whether another tool is needed and do not repeat completed tools. Never plan orders, payments, bookings, cancellations, budget changes, or redemption. If details are missing, return no steps and a clarification question.', { text, context, observations, schema: READ_ONLY_PLAN_JSON_SCHEMA });
      const plan = ReadOnlyPlanSchema.parse(raw); this.planningTracker.live(); return plan;
    } catch (e) { this.planningTracker.fallback(e); return null; }
  }

  async summarizeReadOnlyResults(text: string, observations: unknown[]): Promise<string | null> {
    try {
      const raw = await this.generate('Answer naturally using only these tool observations. State partial failures honestly. Never invent prices or outcomes. Return JSON with answer.' + TONE, { text, observations, schema: { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string', minLength: 1, maxLength: 700 } } } });
      const out = z.object({ answer: z.string().trim().min(1).max(700) }).strict().parse(raw); this.tracker.live(); return out.answer;
    } catch (e) { this.tracker.fallback(e); return null; }
  }
  async rankOptions(intent: ParsedMealIntent, candidates: MinimalRankCandidate[]): Promise<string[]> {
    const minimal = candidates.map(toMinimalCandidate);
    try {
      const raw = await this.generate(
        'Order the given meal options best-first for the student. Respond with JSON {"orderedOptionIds": string[]} containing ONLY optionIds from "candidates"; never add, rename or reprice options.',
        {
          intent: { diet: intent.diet, craving: intent.craving, maxPricePaise: intent.maxPricePaise },
          candidates: minimal,
        },
      );
      const ordered = sanitizeRanking(RankOut.parse(raw).orderedOptionIds, minimal);
      this.tracker.live();
      return ordered;
    } catch (e) {
      this.tracker.fallback(e);
      return this.fallback.rankOptions(intent, minimal);
    }
  }
}

/**
 * Selection: Gemini when a key (GEMINI_API_KEY or LLM_API_KEY) is set and NODE_ENV !== 'test';
 * an OpenAI-compatible provider only when LLM_BASE_URL is explicitly configured; otherwise rule-based.
 */
export function createMealLLM(env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): MealAssistantLLM {
  if (env.NODE_ENV === 'test') return new RuleBasedMealLLM();
  const key = (env.GEMINI_API_KEY || env.LLM_API_KEY || '').trim();
  if (!key) return new RuleBasedMealLLM();
  if (!env.GEMINI_API_KEY && env.LLM_BASE_URL) {
    return new HttpJsonMealLLM({ apiKey: key, baseUrl: env.LLM_BASE_URL, model: env.LLM_MODEL, fetchImpl });
  }
  const configuredMode = env.GEMINI_API_MODE?.trim();
  if (configuredMode && configuredMode !== 'developer-api' && configuredMode !== 'vertex-express') {
    throw new Error('GEMINI_API_MODE must be "developer-api" or "vertex-express"');
  }
  return new GeminiMealLLM({
    apiKey: key,
    model: env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    apiMode: configuredMode as GeminiApiMode | undefined,
    fetchImpl,
  });
}

/** Back-compat name. */
export const createMealAssistantLLM = createMealLLM;
