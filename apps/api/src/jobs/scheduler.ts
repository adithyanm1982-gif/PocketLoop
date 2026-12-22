import type { Db } from '../db/client';
import type { LlmGateway } from '../pools/cart';
import { simNow } from '../pools/clock';
import { runExpiryNudgeJob } from '../pod/expiry';
import { tick } from '../pools/state-machine';

const EVERY_MS = 1000;
const EXPIRY_EVERY_MS = 3_600_000;
let timer: NodeJS.Timeout | undefined;
let expiryTimer: NodeJS.Timeout | undefined;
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
  // Phase 4: hourly coin-expiry nudges on their own timer (never delays the 1-second pool tick). unref() so it cannot keep the process alive.
  const nudge = () => runExpiryNudgeJob(db, simNow().toISOString()).catch(onError);
  expiryTimer = setInterval(nudge, EXPIRY_EVERY_MS);
  expiryTimer.unref();
  void nudge();
}

export async function stopScheduler(): Promise<void> {
  if (timer) clearInterval(timer);
  if (expiryTimer) clearInterval(expiryTimer);
  timer = undefined;
  expiryTimer = undefined;
  await running;
}
