import type { FastifyInstance } from 'fastify';
import { getLlmStatus, type LlmStatus } from '../agent/llm';
import { isMock, swiggyMode } from '../auth/config';
import { mcpDineoutUrl, mcpFoodUrl, safeEndpoint } from '../config';
import { requireAuth } from '../auth/middleware';
import type { GatewayStatus, ManagedSwiggyGateway } from './gateway';

/** GET /tools/status payload: gateway status plus live AI-engine and Swiggy-MCP diagnostics (no secrets, ever). */
export interface ToolsStatusResponse extends GatewayStatus, LlmStatus {
  swiggyMode: 'mock' | 'staging' | 'live';
  /** true only when running against staging/live AND tools/list has been received from a Swiggy MCP server. */
  mcpConnected: boolean;
  /** Display-safe MCP endpoints (origin + path), present only outside mock mode. */
  mcpEndpoints: { food: string; dineout: string } | null;
}

export function buildToolsStatus(gateway: Pick<ManagedSwiggyGateway, 'status'>): ToolsStatusResponse {
  const g = gateway.status();
  const mode = swiggyMode();
  const mcpConnected = mode !== 'mock' && Object.values(g.availableTools).some((t) => t.length > 0);
  return {
    ...g,
    ...getLlmStatus(),
    swiggyMode: mode,
    mcpConnected,
    mcpEndpoints: mode === 'mock' ? null : { food: safeEndpoint(mcpFoodUrl()), dineout: safeEndpoint(mcpDineoutUrl()) },
  };
}

/**
 * Tool Inspector backend. Everything returned here is already redacted (no tokens, addresses, coordinates, phones).
 * Outside mock mode the routes also require a signed-in user, since they describe real Swiggy traffic.
 */
export function registerToolRoutes(app: FastifyInstance, gateway: ManagedSwiggyGateway): void {
  if (!app.hasRequestDecorator('userId')) app.decorateRequest('userId', null);
  const opts = { preHandler: async (req: Parameters<typeof requireAuth>[0], reply: Parameters<typeof requireAuth>[1]) => (isMock() ? undefined : requireAuth(req, reply)) };

  app.get('/tools/status', opts, async () => buildToolsStatus(gateway));

  app.get<{ Querystring: { limit?: string } }>('/tools/logs', opts, async (req) => {
    const n = Number.parseInt(req.query.limit ?? '', 10);
    const limit = Number.isFinite(n) && n > 0 ? Math.min(n, 100) : 100;
    return {
      logs: gateway.recentCalls(limit).map((c) => ({
        id: c.id,
        correlationId: c.correlationId,
        server: c.server,
        tool: c.tool,
        durationMs: c.ms,
        status: c.status,
        redactedArgs: c.redactedArgs,
        createdAt: c.createdAt,
      })),
    };
  });
}
