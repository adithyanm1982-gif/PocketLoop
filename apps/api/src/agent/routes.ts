import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CartItemSchema, ConversationalIntentResponseSchema, JoinPoolRequestSchema, PaiseSchema } from '@pocketloop/shared';
import { getDerivedBudget, PutBudgetSchema, putBudget } from '../auth/budget';
import { rateLimit, requireAuth, withIdempotency } from '../auth/middleware';
import { computeWallet } from '../coins/ledger';
import type { ManagedSwiggyGateway } from '../mcp/gateway';
import { simNow } from '../pools/clock';
import { PoolError } from '../pools/errors';
import { joinPool, leavePool } from '../pools/service';
import { activeMembership, poolSnapshot } from '../pools/snapshot';
import { createMealAssistantLLM, RuleBasedMealLLM, setActiveLlm, type MealAssistantLLM } from './llm';
import { agentSearch } from './search';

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

const AgentExecutePromptBodySchema = AgentInterpretBodySchema.extend({
  poolCreate: AgentPoolCreateParametersSchema.optional(),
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
]);
export const AgentExecuteBodySchema = z.union([AgentExecutePromptBodySchema, AgentExecuteConfirmationBodySchema]);

type AgentWriteAction = 'BUDGET_UPDATE' | 'POOL_CREATE' | 'POOL_CANCEL';
type AgentWriteParameters = z.infer<typeof BudgetUpdateParametersSchema>
  | z.infer<typeof AgentPoolCreateParametersSchema>
  | z.infer<typeof PoolCancelParametersSchema>;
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

export function registerAgentRoutes(
  app: FastifyInstance,
  gateway: Pick<ManagedSwiggyGateway, 'callAsLlm'>,
  llm: MealAssistantLLM = createMealAssistantLLM(),
): void {
  setActiveLlm(llm); // lets GET /tools/status report which engine is serving the agent routes
  app.post('/agent/search', { preHandler: [requireAuth, rateLimit('agent-search', 30)] }, async (req) => {
    const body = AgentSearchBodySchema.parse(req.body);
    return agentSearch({ db: app.db, gateway, llm }, req.userId!, body);
  });
  app.post('/agent/interpret', { preHandler: [requireAuth, rateLimit('agent-interpret', 30)] }, async (req) => {
    const body = AgentInterpretBodySchema.parse(req.body);
    const response = llm.interpretConversation
      ? await llm.interpretConversation(body.prompt)
      : await new RuleBasedMealLLM().interpretConversation(body.prompt);
    return ConversationalIntentResponseSchema.parse(response);
  });
  app.post('/agent/execute', { preHandler: [requireAuth, rateLimit('agent-execute', 20)] }, async (req, reply) => {
    const body = AgentExecuteBodySchema.parse(req.body);
    if ('confirmationToken' in body) {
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
          }
        });
        return { interpretation, result, actionStatus: 'COMPLETED' as const };
      } catch (e) {
        if (e instanceof PoolError) return reply.code(e.status).send({ error: e.code, ...e.extra });
        throw e;
      }
    }

    const interpreted = llm.interpretConversation
      ? await llm.interpretConversation(body.prompt)
      : await new RuleBasedMealLLM().interpretConversation(body.prompt);
    const interpretation = ConversationalIntentResponseSchema.parse(interpreted);
    if (interpretation.missingInformation.length > 0) {
      return { interpretation, result: null, actionStatus: 'CLARIFICATION_REQUIRED' as const };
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
        return { interpretation, result, actionStatus: 'COMPLETED' as const };
      }
      case 'BUDGET_QUERY': {
        const result = await getDerivedBudget(app.db, req.userId!);
        return { interpretation, result, actionStatus: 'COMPLETED' as const };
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
        if (!pool) {
          return {
            interpretation,
            result: { status: 'NO_ACTIVE_POOL', message: 'You do not have an active pool.' },
            actionStatus: 'NO_ACTIVE_POOL' as const,
          };
        }
        return { interpretation, result: pool, actionStatus: 'COMPLETED' as const };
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
      default:
        return {
          interpretation,
          result: { code: 'UNSUPPORTED_ACTION', message: 'That request is not available in this read-only assistant stage.' },
          actionStatus: 'UNSUPPORTED_ACTION' as const,
        };
    }
  });
}
