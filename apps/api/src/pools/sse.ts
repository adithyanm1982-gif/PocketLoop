import type { ServerResponse } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client';
import { subscribePool } from './events';
import { poolSnapshot } from './snapshot';

const HEARTBEAT_MS = 15_000;
const streams = new Set<ServerResponse>();

/** Ends every open stream so server shutdown is not held up. */
export function closeAllStreams(): void {
  for (const s of streams) s.end();
}

export async function streamPool(db: Db, req: FastifyRequest, reply: FastifyReply, poolId: string): Promise<unknown> {
  const userId = req.userId!;
  if (!(await poolSnapshot(db, poolId, userId))) return reply.code(404).send({ error: 'POOL_NOT_FOUND' });

  reply.hijack();
  const res = reply.raw;
  if (res.destroyed) return reply; // client left during the lookup: 'close' will not fire again
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  streams.add(res);

  let chain: Promise<void> = Promise.resolve(); // keeps messages in order
  const push = () => {
    chain = chain.then(async () => {
      const snap = await poolSnapshot(db, poolId, userId);
      if (snap && !res.writableEnded) res.write(`data: ${JSON.stringify(snap)}\n\n`);
    }).catch((e) => req.log?.error(e));
  };
  const unsubscribe = subscribePool(poolId, push); // subscribe first so no change is missed
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': keepalive\n\n'); }, HEARTBEAT_MS);
  res.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    streams.delete(res);
  });
  push();
  return reply;
}
