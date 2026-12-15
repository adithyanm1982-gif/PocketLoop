import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PaiseSchema } from '@pocketloop/shared';
import { rateLimit, requireAuth } from '../auth/middleware';
import type { ManagedSwiggyGateway } from '../mcp/gateway';
import { createMealAssistantLLM, setActiveLlm, type MealAssistantLLM } from './llm';
import { agentSearch } from './search';

export const AgentSearchBodySchema = z.object({
  prompt: z.string().min(1).max(300),
  maxPricePaise: PaiseSchema.positive().optional(),
  diet: z.enum(['VEG', 'NON_VEG', 'ANY']).optional(),
  deliverBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'deliverBy must be 24h HH:mm').optional(),
});

export function registerAgentRoutes(
  app: FastifyInstance,
  gateway: Pick<ManagedSwiggyGateway, 'callAsLlm'>,
  llm: MealAssistantLLM = createMealAssistantLLM(),
): void {
  setActiveLlm(llm); // lets GET /tools/status report which engine is serving /agent/search
  app.post('/agent/search', { preHandler: [requireAuth, rateLimit('agent-search', 30)] }, async (req) => {
    const body = AgentSearchBodySchema.parse(req.body);
    return agentSearch({ db: app.db, gateway, llm }, req.userId!, body);
  });
}
