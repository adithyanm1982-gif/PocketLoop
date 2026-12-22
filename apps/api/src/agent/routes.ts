import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CartItemSchema, ConversationContextSchema, ConversationalIntentResponseSchema, JoinPoolRequestSchema, PaiseSchema } from '@pocketloop/shared';
import { getDerivedBudget, PutBudgetSchema, putBudget } from '../auth/budget';
import { rateLimit, requireAuth, withIdempotency } from '../auth/middleware';
import { computeWallet } from '../coins/ledger';
import type { ManagedSwiggyGateway } from '../mcp/gateway';
import { simNow } from '../pools/clock';
import { PoolError } from '../pools/errors';
import { joinPool, leavePool } from '../pools/service';
import { activeMembership, poolSnapshot } from '../pools/snapshot';
import { BookSchema, bookDineoutTable, getDineoutSlots, searchDineout } from '../dineout/service';
import { createMealAssistantLLM, prevEntitiesOf, prevOptionsOf, emptyEntities, RuleBasedMealLLM, setActiveLlm, type MealAssistantLLM } from './llm';
import { agentSearch } from './search';
import { isEssentialsPrompt, isSensitivePrompt, SENSITIVE_DEFAULT_REPLY } from './guard';
import { assertAssistantActionAllowed, AssistantActionForbiddenError, essentialsSearch, parseEssentialsIntent } from '../pod/assistant';
import { deterministicPlanSummary, executeReadOnlyPlan, type ReadOnlyPlan } from './orchestration';

export const AgentSearchBodySchema = z.object({
  prompt: z.string().min(1).max(300),
  maxPricePaise: PaiseSchema.positive().optional(),
  diet: z.enum(['VEG', 'NON_VEG', 'ANY']).optional(),
  deliverBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'deliverBy must be 24h HH:mm').optional(),
});

export const AgentInterpretBodySchema = z.object({
  prompt: z.string().trim().min(1).max(300),
}).strict();

const AgentPoolCreateParametersSchema = JoinPoolRequestSchema.extend({
  items: z.array(CartItemSchema.strict()).min(1),
}).strict();
const BudgetUpdateParametersSchema = z.object({
  amountPaise: PutBudgetSchema.shape.amountPaise,
}).strict();
const PoolCancelParametersSchema = z.object({
  poolId: z.string().min(1).max(64),
}).strict();

const DEFAULT_CAMPUS_LAT = 12.9716;
const DEFAULT_CAMPUS_LNG = 77.5946;

/** A code-written GENERAL_CHAT interpretation for requests answered without the LLM. */
const fixedChat = (response: string) => ConversationalIntentResponseSchema.parse({
  intent: 'GENERAL_CHAT',
  entities: emptyEntities(),
  missingInformation: [],
  clarificationQuestion: null,
  requiresConfirmation: false,
  response,
  confidence: null,
});

const budgetSplit = (b: { byCategory: { food: number; essentials: number } }) =>
  `Food ₹${Math.round(b.byCategory.food / 100)} + Essentials ₹${Math.round(b.byCategory.essentials / 100)}`;

const DineoutSlotsInputSchema = z.object({
  restaurantId: z.string().min(1).max(64),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  guestCount: z.number().int().min(1).max(20).optional(),
}).strict();

const AgentExecutePromptBodySchema = AgentInterpretBodySchema.extend({
  context: ConversationContextSchema.optional(),
  poolCreate: AgentPoolCreateParametersSchema.optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  dineoutSlots: DineoutSlotsInputSchema.optional(),
  dineoutBooking: BookSchema.optional(),
});
const AgentExecuteConfirmationBodySchema = z.discriminatedUnion('action', [
  z.object({
    confirmationToken: z.string().min(43).max(64),
    action: z.literal('BUDGET_UPDATE'),
    parameters: BudgetUpdateParametersSchema,
  }).strict(),
  z.object({
    confirmationToken: z.string().min(43).max(64),
    action: z.literal('POOL_CREATE'),
    parameters: AgentPoolCreateParametersSchema,
  }).strict(),
  z.object({
    confirmationToken: z.string().min(43).max(64),
    action: z.literal('POOL_CANCEL'),
    parameters: PoolCancelParametersSchema,
  }).strict(),
  z.object({
    confirmationToken: z.string().min(43).max(64),
    action: z.literal('DINEOUT_BOOKING'),
    parameters: BookSchema,
  }).strict(),
  z.object({
    confirmationToken: z.string().min(43).max(64),
    action: z.literal('COIN_REDEEM'),
    parameters: BookSchema,
  }).strict(),
]);
export const AgentExecuteBodySchema = z.union([AgentExecutePromptBodySchema, AgentExecuteConfirmationBodySchema]);

type AgentWriteAction = 'BUDGET_UPDATE' | 'POOL_CREATE' | 'POOL_CANCEL' | 'DINEOUT_BOOKING' | 'COIN_REDEEM';
type AgentWriteParameters = z.infer<typeof BudgetUpdateParametersSchema>
  | z.infer<typeof AgentPoolCreateParametersSchema>
  | z.infer<typeof PoolCancelParametersSchema>
  | z.infer<typeof BookSchema>;
type PendingAgentAction = {
  action_type: string;
  parameters_json: string;
  interpretation_json: string;
  expires_at: string;
  consumed_at: string | null;
};

const CONFIRMATION_TTL_MS = 5 * 60_000;
const hashConfirmationToken = (token: string) => createHash('sha256').update(token).digest('hex');

async function createPendingAgentAction(
  db: FastifyInstance['db'],
  userId: string,
  action: AgentWriteAction,
  parameters: AgentWriteParameters,
  interpretation: z.infer<typeof ConversationalIntentResponseSchema>,
) {
  const token = randomBytes(32).toString('base64url');
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + CONFIRMATION_TTL_MS).toISOString();
  const normalizedParameters = JSON.stringify(parameters);
  await db.run(
    `INSERT INTO pending_agent_actions (token_hash, user_id, action_type, parameters_json, interpretation_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      hashConfirmationToken(token), userId, action, normalizedParameters,
      JSON.stringify(interpretation), createdAt.toISOString(), expiresAt,
    ],
  );
  return { token, expiresAt, action, parameters };
}

async function consumePendingAgentAction(db: FastifyInstance['db'], userId: string, token: string) {
  const tokenHash = hashConfirmationToken(token);
  const now = new Date().toISOString();
  return db.transaction(async (tx) => {
    const row = (await tx.query<PendingAgentAction>(
      `SELECT action_type, parameters_json, interpretation_json, expires_at, consumed_at
       FROM pending_agent_actions WHERE token_hash = ? AND user_id = ?`,
      [tokenHash, userId],
    ))[0];
    if (!row) return { status: 'INVALID' as const, tokenHash };
    if (row.consumed_at) return { status: 'USED' as const, tokenHash };
    if (row.expires_at <= now) return { status: 'EXPIRED' as const, tokenHash };
    const consumed = await tx.run(
      `UPDATE pending_agent_actions SET consumed_at = ?
       WHERE token_hash = ? AND user_id = ? AND consumed_at IS NULL AND expires_at > ?`,
      [now, tokenHash, userId, now],
    );
    if (consumed.changes !== 1) return { status: 'USED' as const, tokenHash };
    return { status: 'CONSUMED' as const, tokenHash, row };
  });
}

/** Returns a 403 body when the LLM-requested action/tool is on the forbidden list (pay, attach, food order, table booking, Instamart order). */
function denyForbiddenAction(action: string): { error: 'ASSISTANT_ACTION_FORBIDDEN'; action: string } | null {
  try {
    assertAssistantActionAllowed(action);
    return null;
  } catch (e) {
    if (e instanceof AssistantActionForbiddenError) return { error: 'ASSISTANT_ACTION_FORBIDDEN', action: e.action };
    throw e;
  }
}

export function registerAgentRoutes(
  app: FastifyInstance,
  gateway: Pick<ManagedSwiggyGateway, 'call' | 'callAsLlm'>,
  llm: MealAssistantLLM = createMealAssistantLLM(),
): void {
  setActiveLlm(llm); // lets GET /tools/status report which engine is serving the agent routes
  app.post('/agent/search', { preHandler: [requireAuth, rateLimit('agent-search', 30)] }, async (req) => {
    const body = AgentSearchBodySchema.parse(req.body);
    // Phase 9B: deterministic Essentials routing. The student's saved cap/diet are only defaults; the gate is resolved from their profile.
    // (body.deliverBy is "HH:mm", not an ISO instant, so it is intentionally not forwarded to the Essentials intent.)
    const essentials = parseEssentialsIntent(body.prompt, {
      ...(body.maxPricePaise !== undefined ? { maxPrice: body.maxPricePaise } : {}),
      ...(body.diet ? { diet: body.diet } : {}),
    });
    if (essentials.kind === 'ESSENTIALS') return essentialsSearch(app.db, req.userId!, essentials);
    return agentSearch({ db: app.db, gateway, llm }, req.userId!, body);
  });
  app.post('/agent/interpret', { preHandler: [requireAuth, rateLimit('agent-interpret', 30)] }, async (req) => {
    const body = AgentInterpretBodySchema.parse(req.body);
    if (isSensitivePrompt(body.prompt)) return fixedChat(SENSITIVE_DEFAULT_REPLY);
    const response = llm.interpretConversation
      ? await llm.interpretConversation(body.prompt)
      : await new RuleBasedMealLLM().interpretConversation(body.prompt);
    return ConversationalIntentResponseSchema.parse(response);
  });
  app.post('/agent/execute', { preHandler: [requireAuth, rateLimit('agent-execute', 20)] }, async (req, reply) => {
    const body = AgentExecuteBodySchema.parse(req.body);
    if ('confirmationToken' in body) {
      const blockedAction = denyForbiddenAction(body.action);
      if (blockedAction) return reply.code(403).send(blockedAction);
      const consumed = await consumePendingAgentAction(app.db, req.userId!, body.confirmationToken);
      if (consumed.status === 'INVALID') return reply.code(404).send({ error: 'CONFIRMATION_INVALID' });
      if (consumed.status === 'EXPIRED') return reply.code(410).send({ error: 'CONFIRMATION_EXPIRED' });
      if (consumed.status === 'USED') return reply.code(409).send({ error: 'CONFIRMATION_ALREADY_USED' });
      const row = consumed.row;
      if (row.action_type !== body.action || row.parameters_json !== JSON.stringify(body.parameters)) {
        return reply.code(409).send({ error: 'CONFIRMATION_MISMATCHED' });
      }

      const interpretation = ConversationalIntentResponseSchema.parse(JSON.parse(row.interpretation_json));
      try {
        const result = await withIdempotency(`agent-confirm:${req.userId}:${consumed.tokenHash}`, async () => {
          switch (body.action) {
            case 'BUDGET_UPDATE':
              await putBudget(app.db, req.userId!, body.parameters.amountPaise);
              return getDerivedBudget(app.db, req.userId!);
            case 'POOL_CREATE':
              return joinPool(app.db, gateway, {
                userId: req.userId!,
                restaurantId: body.parameters.restaurantId,
                items: body.parameters.items.map(({ itemId, quantity }) => ({ itemId, quantity })),
                fallback: body.parameters.fallback,
              });
            case 'POOL_CANCEL':
              return leavePool(app.db, req.userId!, body.parameters.poolId);
            case 'DINEOUT_BOOKING':
            case 'COIN_REDEEM':
              return bookDineoutTable(app.db, gateway, req.userId!, body.parameters, simNow().toISOString());
          }
        });
        return { interpretation, result, actionStatus: 'COMPLETED' as const };
      } catch (e) {
        if (e instanceof PoolError) return reply.code(e.status).send({ error: e.code, ...e.extra });
        throw e;
      }
    }

    if (isSensitivePrompt(body.prompt)) {
      return {
        interpretation: fixedChat(SENSITIVE_DEFAULT_REPLY), result: { reply: SENSITIVE_DEFAULT_REPLY },
        assistantMessage: SENSITIVE_DEFAULT_REPLY, actionStatus: 'COMPLETED' as const,
      };
    }
    if (isEssentialsPrompt(body.prompt) && !body.poolCreate && !body.dineoutBooking) {
      const result = await essentialsSearch(app.db, req.userId!, parseEssentialsIntent(body.prompt));
      return { interpretation: fixedChat(result.message), result, assistantMessage: result.message, actionStatus: 'COMPLETED' as const };
    }

    const interpreted = llm.interpretConversation
      ? await llm.interpretConversation(body.prompt, body.context)
      : await new RuleBasedMealLLM().interpretConversation(body.prompt, body.context);
    let interpretation = ConversationalIntentResponseSchema.parse(interpreted);
    const blockedIntent = denyForbiddenAction(interpretation.intent);
    if (blockedIntent) return reply.code(403).send(blockedIntent);

    // A pending pool request can resolve its selected item from the prior, validated UI context.
    // Pool details still go through the existing schema, server repricing, and confirmation token.
    if (interpretation.intent === 'POOL_CREATE') {
      const context = body.context;
      const selectedOption = context?.previousOptions?.find((option) => option.menuItemId === context.selectedOptionId)
        ?? (context?.previousOptions?.length === 1 ? context.previousOptions[0] : undefined);
      const suppliedItem = body.poolCreate?.items[0];
      const entities = {
        ...interpretation.entities,
        foodQuery: interpretation.entities.foodQuery ?? suppliedItem?.name ?? selectedOption?.name ?? prevEntitiesOf(context)?.foodQuery ?? null,
        restaurantId: interpretation.entities.restaurantId ?? body.poolCreate?.restaurantId ?? selectedOption?.restaurantId ?? context?.restaurantId ?? prevEntitiesOf(context)?.restaurantId ?? null,
        restaurantQuery: interpretation.entities.restaurantQuery ?? selectedOption?.restaurantName ?? context?.selectedRestaurantName ?? null,
        fallback: interpretation.entities.fallback ?? body.poolCreate?.fallback ?? null,
      };
      const missing = new Set(interpretation.missingInformation);
      for (const key of ['foodQuery', 'restaurantId', 'fallback'] as const) {
        const present = key === 'foodQuery' ? Boolean(entities.foodQuery)
          : key === 'restaurantId' ? Boolean(entities.restaurantId)
            : entities.fallback !== null;
        if (present) missing.delete(key);
        else missing.add(key);
      }
      const missingInformation = [...missing];
      const clarificationQuestion = missingInformation.length === 0 ? null
        : missingInformation.includes('restaurantId') ? 'Which restaurant and food item should I use for the pool?'
          : missingInformation.includes('foodQuery') ? 'Which food item would you like to pool?'
            : missingInformation.includes('fallback') ? 'If the pool does not form, would you prefer individual delivery or cancellation?'
              : interpretation.clarificationQuestion;
      interpretation = ConversationalIntentResponseSchema.parse({
        ...interpretation,
        entities,
        missingInformation,
        clarificationQuestion,
        response: clarificationQuestion ?? interpretation.response,
      });
    }

    // Dineout can search around the configured campus coordinates without a named restaurant/area.
    if (interpretation.intent === 'DINEOUT_SEARCH' && interpretation.missingInformation.includes('restaurantQuery')) {
      const missingInformation = interpretation.missingInformation.filter((key) => key !== 'restaurantQuery');
      interpretation = ConversationalIntentResponseSchema.parse({
        ...interpretation,
        missingInformation,
        clarificationQuestion: missingInformation.length ? interpretation.clarificationQuestion : null,
      });
    }
    const hasExplicitDineoutBooking =
      Boolean(body.dineoutBooking) && (interpretation.intent === 'DINEOUT_BOOKING' || interpretation.intent === 'COIN_REDEEM');
    if (
      interpretation.missingInformation.length > 0 &&
      !hasExplicitDineoutBooking &&
      !(interpretation.intent === 'POOL_CREATE' && !body.poolCreate)
    ) {
      return { interpretation, result: null, actionStatus: 'CLARIFICATION_REQUIRED' as const };
    }

    // The planner is an optional, bounded read-only path. Write intents always stay on
    // the existing confirmation-gated switch below.
    const planSafeIntent = ['FOOD_SEARCH', 'BUDGET_QUERY', 'POOL_STATUS', 'COIN_BALANCE', 'DINEOUT_SEARCH', 'GENERAL_CHAT'].includes(interpretation.intent);
    if (planSafeIntent && llm.planReadOnlyTools) {
      let plan: ReadOnlyPlan | null = null;
      try { plan = await llm.planReadOnlyTools(body.prompt, body.context); } catch { /* use the existing deterministic single-intent path */ }
      const canUseCampusDineoutDefault = interpretation.intent === 'DINEOUT_SEARCH' && !interpretation.entities.restaurantQuery;
      if (plan?.clarificationQuestion && !canUseCampusDineoutDefault) {
        return { interpretation, result: null, assistantMessage: plan.clarificationQuestion, actionStatus: 'CLARIFICATION_REQUIRED' as const };
      }
      const blockedStep = plan?.steps.map((step) => denyForbiddenAction(step.tool)).find((d) => d !== null);
      if (blockedStep) return reply.code(403).send(blockedStep);
      if (plan && plan.steps.length > 0) {
        const executed = await executeReadOnlyPlan(
          { db: app.db, gateway, llm }, req.userId!, plan,
          (observations) => llm.planReadOnlyTools!(body.prompt, body.context, observations),
        );
        let summary: string | null = null;
        try { summary = await llm.summarizeReadOnlyResults?.(body.prompt, executed.observations) ?? null; } catch { /* use deterministic result narration */ }
        summary ??= deterministicPlanSummary(executed.observations);
        const assistantMessage = executed.clarificationQuestion
          ? `${summary} ${executed.clarificationQuestion}`
          : summary;
        const primaryTool = ({
          FOOD_SEARCH: 'FOOD_SEARCH', BUDGET_QUERY: 'BUDGET_RETRIEVAL',
          POOL_STATUS: 'POOL_STATUS', COIN_BALANCE: 'COIN_BALANCE', DINEOUT_SEARCH: 'DINEOUT_SEARCH',
        } as Record<string, string>)[interpretation.intent];
        const primary = executed.observations.find((o) => o.ok && o.tool === primaryTool)?.result ?? executed.primaryResult;
        const result = primary && typeof primary === 'object' && !Array.isArray(primary)
          ? { ...(primary as Record<string, unknown>), orchestration: executed.observations }
          : { value: primary, orchestration: executed.observations };
        return { interpretation, result, assistantMessage, actionStatus: 'COMPLETED' as const };
      }
    }

    switch (interpretation.intent) {
      case 'FOOD_SEARCH': {
        const result = await agentSearch(
          { db: app.db, gateway, llm },
          req.userId!,
          {
            prompt: body.prompt,
            ...(interpretation.entities.diet ? { diet: interpretation.entities.diet } : {}),
            ...(interpretation.entities.maxPricePaise !== null ? { maxPricePaise: interpretation.entities.maxPricePaise } : {}),
          },
        );
        let filteredOptions = interpretation.entities.restaurantId
          ? result.options.filter((o) => o.restaurantId === interpretation.entities.restaurantId)
          : result.options;
        let excludedOnlyOption = false;
        if (interpretation.entities.restaurantId && body.context?.selectedOptionId && /\bwhat else\b/i.test(body.prompt)) {
          filteredOptions = filteredOptions.filter((o) => o.menuItemId !== body.context!.selectedOptionId);
          if (filteredOptions.length === 0) excludedOnlyOption = true;
        }
        const finalResult = interpretation.entities.restaurantId ? { ...result, options: filteredOptions } : result;
        const count = finalResult.options.length;
        const prevCap = body.context?.previousIntent === 'FOOD_SEARCH'
          ? (body.context.maxPricePaise ?? prevEntitiesOf(body.context)?.maxPricePaise ?? null)
          : null;
        const nextCap = finalResult.effectiveCapPaise;
        let assistantMessage: string;
        if (excludedOnlyOption) {
          assistantMessage = `There are no other matching items from ${body.context?.selectedRestaurantName ?? 'that restaurant'} within your current filters.`;
        } else if (count === 0) {
          assistantMessage = nextCap !== null
            ? `No matching options were found under ₹${Math.round(nextCap / 100)}.`
            : 'No matching options were found for those filters.';
        } else if (prevCap !== null && nextCap !== null && nextCap < prevCap) {
          assistantMessage = `Lowered your price cap from ₹${Math.round(prevCap / 100)} to ₹${Math.round(nextCap / 100)} and found ${count} option${count === 1 ? '' : 's'}.`;
        } else {
          assistantMessage = `Found ${count} option${count === 1 ? '' : 's'} within your criteria.`;
        }
        return { interpretation, result: finalResult, assistantMessage, actionStatus: 'COMPLETED' as const };
      }
      case 'BUDGET_QUERY': {
        const result = await getDerivedBudget(app.db, req.userId!);
        const spendMatch = body.prompt.match(/(?:spend|afford(?:\s+a)?)\s*(?:rs\.?|₹)?\s*(\d+)/i);
        const hypotheticalPaise = spendMatch ? Number(spendMatch[1]) * 100 : null;
        const remaining = result.remainingPaise ?? 0;
        const cap = result.amountPaise ?? 0;
        const mealCap = result.suggestedMealCapPaise ?? 0;

        let assistantMessage: string;
        if (!result.hasBudget) {
          assistantMessage = `No weekly budget set yet. This week you've spent ₹${Math.round(result.spentPaise / 100)} (${budgetSplit(result)}).`;
        } else if (hypotheticalPaise !== null) {
          const affordable = remaining >= hypotheticalPaise;
          const after = Math.max(0, remaining - hypotheticalPaise);
          assistantMessage = affordable
            ? `Yes, ₹${Math.round(hypotheticalPaise / 100)} fits your remaining ₹${Math.round(remaining / 100)} weekly budget (leaving ₹${Math.round(after / 100)}).`
            : `No, ₹${Math.round(hypotheticalPaise / 100)} exceeds your remaining ₹${Math.round(remaining / 100)} weekly budget by ₹${Math.round((hypotheticalPaise - remaining) / 100)}.`;
        } else if (cap > 0 && remaining <= 0) {
          assistantMessage = `You have reached your ₹${Math.round(cap / 100)} weekly budget (₹${Math.round(result.spentPaise / 100)} spent: ${budgetSplit(result)}).`;
        } else if (cap > 0 && remaining <= cap * 0.2) {
          assistantMessage = `Heads up: you're approaching your ₹${Math.round(cap / 100)} weekly cap with ₹${Math.round(remaining / 100)} left (${budgetSplit(result)}). Suggested per-meal cap: ₹${Math.round(mealCap / 100)}.`;
        } else {
          assistantMessage = `You have ₹${Math.round(remaining / 100)} remaining out of ₹${Math.round(cap / 100)} (₹${Math.round(result.spentPaise / 100)} spent: ${budgetSplit(result)}). Suggested per-meal cap: ₹${Math.round(mealCap / 100)}.`;
        }
        return { interpretation, result, assistantMessage, actionStatus: 'COMPLETED' as const };
      }
      case 'COIN_BALANCE': {
        const result = await computeWallet(app.db, req.userId!, simNow().toISOString());
        return { interpretation, result, actionStatus: 'COMPLETED' as const };
      }
      case 'POOL_STATUS': {
        const membership = await activeMembership(app.db, req.userId!);
        const pool = membership
          ? await poolSnapshot(app.db, membership.pool_id, req.userId!)
          : null;
        if (/\bsave\b/i.test(body.prompt)) {
          const baseMsg = 'Pooling lets 3 or more students order from the same restaurant within a 15-minute window to split the delivery fee (unless you already have free delivery).';
          return {
            interpretation,
            result: pool ?? { status: 'NO_ACTIVE_POOL', message: baseMsg },
            assistantMessage: baseMsg,
            actionStatus: pool ? ('COMPLETED' as const) : ('NO_ACTIVE_POOL' as const),
          };
        }
        if (!pool) {
          return {
            interpretation,
            result: { status: 'NO_ACTIVE_POOL', message: 'You do not have an active pool.' },
            assistantMessage: 'You do not have an active pool right now. Search for food and pick an item to start or join one.',
            actionStatus: 'NO_ACTIVE_POOL' as const,
          };
        }
        const minsLeft = Math.max(0, Math.ceil((new Date(pool.deadline).getTime() - simNow().getTime()) / 60_000));
        const reachedMin = pool.memberCount >= 3;
        const assistantMessage = `Your pool (${pool.state}) has ${pool.memberCount} member${pool.memberCount === 1 ? '' : 's'} (${reachedMin ? 'minimum of 3 reached' : `needs ${3 - pool.memberCount} more to reach minimum 3`}), with ${minsLeft} min left.`;
        return { interpretation, result: pool, assistantMessage, actionStatus: 'COMPLETED' as const };
      }
      case 'BUDGET_UPDATE': {
        const parameters = BudgetUpdateParametersSchema.parse({
          amountPaise: interpretation.entities.budgetAmountPaise,
        });
        const confirmation = await createPendingAgentAction(app.db, req.userId!, 'BUDGET_UPDATE', parameters, interpretation);
        return {
          interpretation,
          result: null,
          actionStatus: 'CONFIRMATION_REQUIRED' as const,
          confirmation,
        };
      }
      case 'POOL_CREATE': {
        if (!body.poolCreate) {
          return {
            interpretation,
            result: { code: 'POOL_DETAILS_REQUIRED', message: 'Select a restaurant, cart items, and fallback before confirming pool creation.' },
            actionStatus: 'CLARIFICATION_REQUIRED' as const,
          };
        }
        if (
          (interpretation.entities.restaurantId && interpretation.entities.restaurantId !== body.poolCreate.restaurantId) ||
          (interpretation.entities.fallback && interpretation.entities.fallback !== body.poolCreate.fallback)
        ) {
          return {
            interpretation,
            result: { code: 'ACTION_PARAMETERS_MISMATCHED', message: 'Pool details do not match the interpreted request.' },
            actionStatus: 'ACTION_PARAMETERS_MISMATCHED' as const,
          };
        }
        const parameters = AgentPoolCreateParametersSchema.parse(body.poolCreate);
        const confirmation = await createPendingAgentAction(app.db, req.userId!, 'POOL_CREATE', parameters, interpretation);
        return {
          interpretation,
          result: null,
          actionStatus: 'CONFIRMATION_REQUIRED' as const,
          confirmation,
        };
      }
      case 'POOL_CANCEL': {
        const membership = await activeMembership(app.db, req.userId!);
        if (!membership) {
          return {
            interpretation,
            result: { status: 'NO_ACTIVE_POOL', message: 'You do not have an active pool to cancel.' },
            actionStatus: 'NO_ACTIVE_POOL' as const,
          };
        }
        if (interpretation.entities.poolId && interpretation.entities.poolId !== membership.pool_id) {
          return {
            interpretation,
            result: { code: 'ACTION_PARAMETERS_MISMATCHED', message: 'The requested pool is not your active pool.' },
            actionStatus: 'ACTION_PARAMETERS_MISMATCHED' as const,
          };
        }
        const parameters = PoolCancelParametersSchema.parse({ poolId: membership.pool_id });
        const confirmation = await createPendingAgentAction(app.db, req.userId!, 'POOL_CANCEL', parameters, interpretation);
        return {
          interpretation,
          result: null,
          actionStatus: 'CONFIRMATION_REQUIRED' as const,
          confirmation,
        };
      }
      case 'DINEOUT_SEARCH': {
        const latitude = body.latitude ?? DEFAULT_CAMPUS_LAT;
        const longitude = body.longitude ?? DEFAULT_CAMPUS_LNG;
        if (body.dineoutSlots) {
          const result = await getDineoutSlots(gateway, req.userId!, {
            ...body.dineoutSlots,
            latitude,
            longitude,
          });
          return { interpretation, result, actionStatus: 'COMPLETED' as const };
        }
        const query = interpretation.entities.restaurantQuery ?? undefined;
        const result = await searchDineout(gateway, req.userId!, {
          latitude,
          longitude,
          ...(query ? { query } : {}),
        });
        return { interpretation, result, actionStatus: 'COMPLETED' as const };
      }
      case 'DINEOUT_BOOKING':
      case 'COIN_REDEEM': {
        if (!body.dineoutBooking) {
          return {
            interpretation,
            result: {
              code: 'DINEOUT_BOOKING_DETAILS_REQUIRED',
              message: 'Select a crew, restaurant, time slot, and optional coin allocation before confirming your Dineout booking.',
            },
            actionStatus: 'CLARIFICATION_REQUIRED' as const,
          };
        }
        if (interpretation.entities.restaurantId && interpretation.entities.restaurantId !== body.dineoutBooking.restaurantId) {
          return {
            interpretation,
            result: { code: 'ACTION_PARAMETERS_MISMATCHED', message: 'Booking restaurant does not match the interpreted request.' },
            actionStatus: 'ACTION_PARAMETERS_MISMATCHED' as const,
          };
        }
        const parameters = BookSchema.parse(body.dineoutBooking);
        const confirmation = await createPendingAgentAction(app.db, req.userId!, interpretation.intent, parameters, interpretation);
        return {
          interpretation,
          result: null,
          actionStatus: 'CONFIRMATION_REQUIRED' as const,
          confirmation,
        };
      }
      case 'COMPARE_RESULTS': {
        const opts = prevOptionsOf(body.context);
        if (opts.length === 0) {
          return {
            interpretation,
            result: null,
            assistantMessage: 'Search for food first so I can compare the available options.',
            actionStatus: 'CLARIFICATION_REQUIRED' as const,
          };
        }
        const wantExpensive = interpretation.entities.foodQuery === 'expensive';
        const sorted = [...opts].sort((a, b) => wantExpensive ? b.pooledTotalPaise - a.pooledTotalPaise : a.pooledTotalPaise - b.pooledTotalPaise);
        const winner = sorted[0]!;
        const assistantMessage = `${winner.name} at ${winner.restaurantName} is the ${wantExpensive ? 'highest-priced' : 'cheapest'} option at ₹${Math.round(winner.pooledTotalPaise / 100)}.`;
        return {
          interpretation,
          result: { selectedOption: winner },
          uiAction: { type: 'SELECT_OPTION' as const, optionId: winner.menuItemId, restaurantId: winner.restaurantId },
          assistantMessage,
          actionStatus: 'COMPLETED' as const,
        };
      }
      case 'SELECT_ITEM': {
        const opts = prevOptionsOf(body.context);
        if (opts.length === 0) {
          return {
            interpretation,
            result: null,
            assistantMessage: 'Search for food first so you can pick an item.',
            actionStatus: 'CLARIFICATION_REQUIRED' as const,
          };
        }
        const q = (interpretation.entities.foodQuery ?? body.prompt).toLowerCase();
        const ordMap: Record<string, number> = { first: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3, fifth: 4, '5th': 4 };
        const ordKey = Object.keys(ordMap).find((k) => q.includes(k));
        const picked = ordKey !== undefined
          ? opts[ordMap[ordKey]!]
          : opts.find((o) => o.name.toLowerCase().includes(q) || q.includes(o.name.toLowerCase()));
        if (!picked) {
          return {
            interpretation,
            result: null,
            assistantMessage: 'I could not match that item in your current results. Which item would you like?',
            actionStatus: 'CLARIFICATION_REQUIRED' as const,
          };
        }
        return {
          interpretation,
          result: { selectedOption: picked },
          uiAction: { type: 'SELECT_OPTION' as const, optionId: picked.menuItemId, restaurantId: picked.restaurantId },
          assistantMessage: `Selected ${picked.name} from ${picked.restaurantName} (₹${Math.round(picked.pooledTotalPaise / 100)}).`,
          actionStatus: 'COMPLETED' as const,
        };
      }
      case 'OPEN_POOL_PANEL': {
        const opts = prevOptionsOf(body.context);
        const target = opts.find((o) => o.menuItemId === body.context?.selectedOptionId) ?? (opts.length === 1 ? opts[0] : undefined);
        if (!target) {
          return {
            interpretation,
            result: null,
            assistantMessage: 'Please select a food item first so I can open the pool & delivery panel for it.',
            actionStatus: 'CLARIFICATION_REQUIRED' as const,
          };
        }
        return {
          interpretation,
          result: { selectedOption: target },
          uiAction: { type: 'OPEN_JOIN_SHEET' as const, optionId: target.menuItemId, restaurantId: target.restaurantId },
          assistantMessage: `Opening the pool & delivery panel for ${target.name} (${target.restaurantName}).`,
          actionStatus: 'COMPLETED' as const,
        };
      }
      case 'GENERAL_CHAT': {
        const reply = interpretation.response?.trim()
          || 'Hey! I can help you find food within your budget, check your pool or coins, or book a Dineout table.';
        return {
          interpretation,
          result: { reply },
          assistantMessage: reply,
          actionStatus: 'COMPLETED' as const,
        };
      }
      default:
        return {
          interpretation,
          result: { code: 'UNSUPPORTED_ACTION', message: 'That request is not available in this read-only assistant stage.' },
          actionStatus: 'UNSUPPORTED_ACTION' as const,
        };
    }
  });
}
