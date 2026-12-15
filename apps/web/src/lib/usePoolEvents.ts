'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, apiBaseUrl, apiFetch } from './api';
import type { PoolSnapshot, PoolSseEvent } from './types';

const POLL_MS = 3_000;
/** Slow resync while streaming: the server only pushes on changes, so this corrects timer drift. */
const RESYNC_MS = 20_000;

export type PoolConnection = 'connecting' | 'live' | 'polling';

export interface PoolFeed {
  snapshot: PoolSnapshot | null;
  /** Local clock time when `snapshot` arrived; countdowns run from here. */
  receivedAt: number;
  connection: PoolConnection;
  /** True once the server says this pool is not visible to the caller. */
  missing: boolean;
  refresh: () => Promise<void>;
}

/** Live pool state: SSE first, periodic GET /pools/:id while the stream is down. */
export function usePoolEvents(poolId: string | null): PoolFeed {
  const [feed, setFeed] = useState<{ snapshot: PoolSnapshot; receivedAt: number } | null>(null);
  const [connection, setConnection] = useState<PoolConnection>('connecting');
  const [missing, setMissing] = useState(false);
  const activeId = useRef(poolId);
  const version = useRef(0); // bumps on every applied update, so a slow GET never overwrites a newer frame

  const apply = useCallback((s: PoolSnapshot) => {
    if (s.poolId !== activeId.current) return;
    version.current += 1;
    setMissing(false);
    setFeed({ snapshot: s, receivedAt: Date.now() });
  }, []);

  const refresh = useCallback(async () => {
    const id = activeId.current;
    if (!id) return;
    const seen = version.current;
    try {
      const { pool } = await apiFetch<{ pool: PoolSnapshot }>(`/pools/${encodeURIComponent(id)}`);
      if (version.current === seen) apply(pool);
    } catch (e) {
      if (e instanceof ApiClientError && e.status === 404 && activeId.current === id) setMissing(true);
      // other errors are transient: keep the last snapshot and try again on the next tick
    }
  }, [apply]);

  useEffect(() => {
    activeId.current = poolId;
    setFeed(null);
    setMissing(false);
    setConnection('connecting');
    if (!poolId) return;

    let poll: ReturnType<typeof setInterval> | undefined;
    const stopPolling = () => { if (poll) clearInterval(poll); poll = undefined; };
    const startPolling = () => {
      setConnection('polling');
      if (poll) return;
      void refresh();
      poll = setInterval(() => void refresh(), POLL_MS);
    };

    let source: EventSource | undefined;
    if (typeof EventSource === 'undefined') startPolling();
    else {
      source = new EventSource(`${apiBaseUrl()}/pools/${encodeURIComponent(poolId)}/events`, { withCredentials: true });
      source.onopen = () => { stopPolling(); setConnection('live'); };
      source.onmessage = (ev: MessageEvent<string>) => {
        try {
          apply(JSON.parse(ev.data) as PoolSseEvent);
          stopPolling();
          setConnection('live');
        } catch { /* ignore a malformed frame */ }
      };
      // EventSource retries by itself (unless closed for good); poll until a frame or reopen arrives.
      source.onerror = startPolling;
    }
    const resync = setInterval(() => void refresh(), RESYNC_MS);

    return () => {
      source?.close();
      stopPolling();
      clearInterval(resync);
    };
  }, [poolId, apply, refresh]);

  const current = feed && feed.snapshot.poolId === poolId ? feed : null;
  return { snapshot: current?.snapshot ?? null, receivedAt: current?.receivedAt ?? 0, connection, missing, refresh };
}
