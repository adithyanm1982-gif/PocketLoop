import type { FastifyInstance } from 'fastify';

export const allowedOrigin = () => (process.env.WEB_URL || 'http://localhost:3000').replace(/\/+$/, '');

/**
 * Credentialed CORS for the web app. Headers go on the raw response so they also survive
 * `reply.hijack()` (the SSE stream).
 */
export function registerCors(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const origin = allowedOrigin();
    reply.raw.setHeader('vary', 'Origin');
    if (req.headers.origin === origin) {
      reply.raw.setHeader('access-control-allow-origin', origin);
      reply.raw.setHeader('access-control-allow-credentials', 'true');
      reply.raw.setHeader('access-control-allow-headers', 'Content-Type, Authorization, Idempotency-Key, x-test-user-id, x-admin-demo, x-shop-staff-token');
      reply.raw.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') return reply.code(204).send();
  });
}
