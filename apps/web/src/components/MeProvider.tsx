'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiFetch } from '@/lib/api';
import type { MeDto } from '@/lib/types';

interface MeState {
  me: MeDto | null;
  loading: boolean;
  refresh: () => Promise<void>;
  setMe: (m: MeDto | null) => void;
}

const Ctx = createContext<MeState>({ me: null, loading: true, refresh: async () => undefined, setMe: () => undefined });
export const useMe = (): MeState => useContext(Ctx);

/** Loads GET /me once; screens call refresh() after changing the profile. */
export function MeProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeDto | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      setMe((await apiFetch<{ user: MeDto }>('/me', { skipAuthRedirect: true })).user);
    } catch {
      setMe(null); // 401 or API down: treated as signed out
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const value = useMemo(() => ({ me, loading, refresh, setMe }), [me, loading, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
