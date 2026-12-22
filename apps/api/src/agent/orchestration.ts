import { z } from 'zod';
import type { Db } from '../db/client';
import type { ManagedSwiggyGateway } from '../mcp/gateway';
import { computeWallet } from '../coins/ledger';
import { getDerivedBudget } from '../auth/budget';
import { searchDineout } from '../dineout/service';
import { activeMembership, poolSnapshot } from '../pools/snapshot';
import { simNow } from '../pools/clock';
import { agentSearch } from './search';
import type { MealAssistantLLM } from './llm';

export const MAX_READ_ONLY_STEPS = 4;
export const ReadOnlyToolSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('FOOD_SEARCH'), args: z.object({ query: z.string().trim().min(1).max(200), maxPricePaise: z.number().int().positive().max(100_000).optional(), diet: z.enum(['VEG', 'NON_VEG', 'ANY']).optional() }).strict() }).strict(),
  z.object({ tool: z.literal('MENU_RETRIEVAL'), args: z.object({ restaurantId: z.string().trim().min(1).max(64) }).strict() }).strict(),
  z.object({ tool: z.literal('BUDGET_RETRIEVAL'), args: z.object({}).strict() }).strict(),
  z.object({ tool: z.literal('POOL_STATUS'), args: z.object({}).strict() }).strict(),
  z.object({ tool: z.literal('COIN_BALANCE'), args: z.object({}).strict() }).strict(),
  z.object({ tool: z.literal('DINEOUT_SEARCH'), args: z.object({ query: z.string().trim().min(1).max(100).optional() }).strict() }).strict(),
]);
export const ReadOnlyPlanSchema = z.object({
  steps: z.array(ReadOnlyToolSchema).max(MAX_READ_ONLY_STEPS),
  clarificationQuestion: z.string().trim().min(1).max(240).nullable(),
}).strict();
export type ReadOnlyPlan = z.infer<typeof ReadOnlyPlanSchema>;
export type ReadOnlyStep = z.infer<typeof ReadOnlyToolSchema>;
export const READ_ONLY_PLAN_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['steps', 'clarificationQuestion'],
  properties: {
    clarificationQuestion: { type: ['string', 'null'] },
    steps: { type: 'array', maxItems: MAX_READ_ONLY_STEPS, items: { oneOf: [
      { type: 'object', additionalProperties: false, required: ['tool', 'args'], properties: { tool: { const: 'FOOD_SEARCH' }, args: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', minLength: 1, maxLength: 200 }, maxPricePaise: { type: 'integer', minimum: 1, maximum: 100000 }, diet: { type: 'string', enum: ['VEG', 'NON_VEG', 'ANY'] } } } } },
      { type: 'object', additionalProperties: false, required: ['tool', 'args'], properties: { tool: { const: 'MENU_RETRIEVAL' }, args: { type: 'object', additionalProperties: false, required: ['restaurantId'], properties: { restaurantId: { type: 'string', minLength: 1, maxLength: 64 } } } } },
      ...(['BUDGET_RETRIEVAL', 'POOL_STATUS', 'COIN_BALANCE'] as const).map((tool) => ({ type: 'object', additionalProperties: false, required: ['tool', 'args'], properties: { tool: { const: tool }, args: { type: 'object', additionalProperties: false } } })),
      { type: 'object', additionalProperties: false, required: ['tool', 'args'], properties: { tool: { const: 'DINEOUT_SEARCH' }, args: { type: 'object', additionalProperties: false, properties: { query: { type: 'string', minLength: 1, maxLength: 100 } } } } },
    ] } },
  },
} as const;

export interface OrchestrationDeps {
  db: Db;
  gateway: Pick<ManagedSwiggyGateway, 'callAsLlm' | 'call'>;
  llm: MealAssistantLLM;
}

async function runStep(deps: OrchestrationDeps, userId: string, step: ReadOnlyStep): Promise<unknown> {
  const { db, gateway, llm } = deps;
  switch (step.tool) {
    case 'FOOD_SEARCH':
      return agentSearch({ db, gateway, llm }, userId, { prompt: step.args.query, maxPricePaise: step.args.maxPricePaise, diet: step.args.diet });
    case 'MENU_RETRIEVAL':
      return gateway.callAsLlm(userId, 'food', 'get_restaurant_menu', { restaurantId: step.args.restaurantId, page: 1, pageSize: 20 });
    case 'BUDGET_RETRIEVAL':
      return getDerivedBudget(db, userId);
    case 'POOL_STATUS': {
      const membership = await activeMembership(db, userId);
      return membership ? await poolSnapshot(db, membership.pool_id, userId) : { status: 'NO_ACTIVE_POOL' };
    }
    case 'COIN_BALANCE':
      return computeWallet(db, userId, simNow().toISOString());
    case 'DINEOUT_SEARCH':
      return searchDineout(gateway, userId, { latitude: 12.9716, longitude: 77.5946, query: step.args.query });
  }
}

export async function executeReadOnlyPlan(
  deps: OrchestrationDeps,
  userId: string,
  rawPlan: unknown,
  replan?: (observations: unknown[]) => Promise<unknown>,
) {
  const plan = ReadOnlyPlanSchema.parse(rawPlan);
  if (plan.clarificationQuestion) return { clarificationQuestion: plan.clarificationQuestion, observations: [], primaryResult: null };
  const observations: { tool: ReadOnlyStep['tool']; ok: boolean; result?: unknown; error?: string }[] = [];
  const seen = new Set<ReadOnlyStep['tool']>();
  let pending = plan.steps;
  let calls = 0;
  let planningRounds = 0;
  let clarificationQuestion: string | null = null;
  while ((pending.length > 0 || (replan && calls > 0)) && calls < MAX_READ_ONLY_STEPS && planningRounds < MAX_READ_ONLY_STEPS) {
    if (pending.length === 0) {
      planningRounds++;
      try {
        const next = ReadOnlyPlanSchema.parse(await replan!(observations));
        if (next.clarificationQuestion) { clarificationQuestion = next.clarificationQuestion; break; }
        pending = next.steps;
        if (pending.length === 0) break;
      } catch {
        break; // planner outage or invalid output: preserve observations and stop safely
      }
    }
    const step = pending.shift()!;
    if (seen.has(step.tool)) continue;
    seen.add(step.tool);
    calls++;
    try {
      observations.push({ tool: step.tool, ok: true, result: await runStep(deps, userId, step) });
    } catch (error) {
      // Keep provider/internal exception text out of client responses and LLM summaries.
      observations.push({ tool: step.tool, ok: false, error: 'This check is temporarily unavailable.' });
    }
  }
  return { clarificationQuestion, observations, primaryResult: observations.find((o) => o.ok && o.tool === 'FOOD_SEARCH')?.result ?? observations.find((o) => o.ok)?.result ?? null };
}

export function deterministicPlanSummary(observations: Awaited<ReturnType<typeof executeReadOnlyPlan>>['observations']): string {
  const good = observations.filter((o) => o.ok);
  const failed = observations.length - good.length;
  const food = good.find((o) => o.tool === 'FOOD_SEARCH')?.result as { options?: unknown[] } | undefined;
  const parts = good.map((o) => {
    if (o.tool === 'FOOD_SEARCH') return `I found ${food?.options?.length ?? 0} food option(s).`;
    if (o.tool === 'BUDGET_RETRIEVAL') {
      const b = o.result as { remainingPaise?: number; byCategory?: { food: number; essentials: number } };
      const split = b.byCategory ? ` (spent: Food ₹${Math.round(b.byCategory.food / 100)}, Essentials ₹${Math.round(b.byCategory.essentials / 100)})` : '';
      return typeof b.remainingPaise === 'number' ? `Your tracked weekly budget has ${Math.round(b.remainingPaise / 100)} rupees remaining${split}.` : 'I checked your tracked weekly budget.';
    }
    if (o.tool === 'POOL_STATUS') return (o.result as { status?: string }).status === 'NO_ACTIVE_POOL' ? 'You have no active pool right now.' : 'I checked your active pool.';
    if (o.tool === 'COIN_BALANCE') return `Your available balance is ${(o.result as { availableCoins?: number }).availableCoins ?? 0} coins.`;
    if (o.tool === 'MENU_RETRIEVAL') return 'I checked the restaurant menu.';
    return 'I checked nearby Dineout options.';
  });
  if (failed) parts.push(`${failed} requested check${failed === 1 ? '' : 's'} could not be completed; the other results are still available.`);
  return parts.join(' ') || 'I could not complete those checks just now. Please try again.';
}
