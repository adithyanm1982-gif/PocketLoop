import type { ServerResponse } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client';
import { subscribePodOrder } from './events';
import { getOwnedPodOrderView } from './service';

const HEARTBEAT_MS = 15_000;
const streams = new Set<ServerResponse>();

/** Ends every open pod stream so server shutdown is not held up. */
export function closeAllPodStreams(): void { for (const s of streams) s.end(); }

/** Owner-only SSE: current snapshot immediately, then a fresh snapshot on every change. Mirrors pools/sse.ts. */
export async function streamPodOrder(db: Db, req: FastifyRequest, reply: FastifyReply, orderId: string): Promise<unknown> {
  const userId = req.userId!;
  if (!(await getOwnedPodOrderView(db, orderId, userId).catch(() => null))) return reply.code(404).send({ error: 'POD_ORDER_NOT_FOUND' });

  reply.hijack();
  const res = reply.raw;
  if (res.destroyed) return reply;
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  streams.add(res);

  let chain: Promise<void> = Promise.resolve();
  const push = () => {
    chain = chain.then(async () => {
      const snap = await getOwnedPodOrderView(db, orderId, userId);
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(snap)}\n\n`);
    }).catch((e) => req.log?.error(e));
  };
  const unsubscribe = subscribePodOrder(orderId, push); // subscribe first so no change is missed
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': keepalive\n\n'); }, HEARTBEAT_MS);
  res.on('close', () => { clearInterval(heartbeat); unsubscribe(); streams.delete(res); });
  push();
  return reply;
}
