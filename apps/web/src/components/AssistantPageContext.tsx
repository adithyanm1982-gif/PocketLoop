'use client';
import { useEffect, useSyncExternalStore } from 'react';

export type Suggestion = { id: string; label: string; prompt: string };
export type ScreenInfo = { facts: string; suggestion?: Suggestion };

export const ASK_ASSISTANT_EVENT = 'pocketloop:ask';

const sources = new Map<string, ScreenInfo>();
const listeners = new Set<() => void>();
const EMPTY: ScreenInfo = { facts: '' };
let snapshot: ScreenInfo = EMPTY;

function emit() {
  const all = [...sources.values()];
  snapshot = {
    facts: all.map((s) => s.facts).filter(Boolean).join(' | ').slice(0, 800),
    suggestion: [...all].reverse().find((s) => s.suggestion)?.suggestion,
  };
  listeners.forEach((l) => l());
}

/** Publish what a mounted screen is showing. Removed on unmount, so it never goes stale. */
export function useScreenContext(source: string, facts: string, suggestion?: Suggestion) {
  const key = JSON.stringify([facts, suggestion]);
  useEffect(() => {
    sources.set(source, { facts, suggestion });
    emit();
    return () => { sources.delete(source); emit(); };
    // `key` covers facts and suggestion by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, key]);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useScreenInfo = () => useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
