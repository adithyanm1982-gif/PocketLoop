'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { fetchPodCatalog, type PodCatalogItem } from '@/lib/pod-api';

/** Live SKU list + on_hand for a pod. `reload()` refreshes silently (keeps rows on screen, so inputs never flicker). */
export function useShopCatalog(podId: string) {
  const [items, setItems] = useState<PodCatalogItem[] | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const load = useCallback(async (silent: boolean) => {
    const my = ++seq.current;
    if (!silent) { setItems(null); setError(''); }
    try {
      const r = await fetchPodCatalog(podId);
      if (my === seq.current) { setItems(r.items); setError(''); }
    } catch (e) {
      if (my !== seq.current) return;
      setError(errorMessage(e)); setItems((cur) => cur ?? []);
    }
  }, [podId]);
  useEffect(() => { void load(false); }, [load]);
  return { items, error, reload: useCallback(() => load(true), [load]) };
}

export const catalogSkeleton = (
  <div className="space-y-2" aria-busy="true" aria-label="Loading SKUs">
    {[0, 1, 2, 3].map((i) => (
      <div key={i} className="flex items-center gap-3 rounded-xl border border-[var(--border-default)] bg-white p-3">
        <div className="flex-1 space-y-2"><div className="sg-shimmer h-3 w-3/4" /><div className="sg-shimmer h-3 w-1/3" /></div>
        <div className="sg-shimmer h-11 w-28" />
      </div>
    ))}
  </div>
);
