import type { Db } from '../db/client';
import type { LlmGateway } from '../pools/cart';
import { simNow } from '../pools/clock';
import { tick } from '../pools/state-machine';

const EVERY_MS = 1000;
let timer: NodeJS.Timeout | undefined;
let running: Promise<void> | undefined;

/** 1-second tick; a slow tick is never overlapped. Disabled under NODE_ENV=test. */
export function startScheduler(db: Db, gateway: LlmGateway, onError: (e: unknown) => void = console.error): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(() => {
    if (running) return;
    running = tick(db, gateway, simNow().toISOString(), onError)
      .catch(onError)
      .finally(() => { running = undefined; });
  }, EVERY_MS);
}

export async function stopScheduler(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = undefined;
  await running;
}
