'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminFetch, errorMessage, formatIstTime } from '@/lib/api';
import { useFocusTrap } from '@/lib/useFocusTrap';
import type { AdminPool, AdminPoolsResponse, AdvanceResponse, SeedResponse } from '@/lib/types';
import { useMe } from './MeProvider';
import { SimulatedBadge } from './SimulatedBadge';

const btn = 'rounded-full border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold hover:border-swiggy-orange hover:text-swiggy-orange-dark disabled:opacity-40';
const JUMPS = [[10, '+10m'], [15, '+15m'], [3, '+3m']] as const;
const DEFAULT_RESTAURANT = 'rst_gate1_tiffins';

/** Floating "Demo Sim" pill + bottom sheet. Hidden in production builds; /admin remains the full-page equivalent. */
export function SimulatorDrawer() {
  const { me } = useMe();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(panelRef, open, { initialFocusRef: closeRef, restoreFocusRef: triggerRef });
  const [pools, setPools] = useState<AdminPool[]>([]);
  const [now, setNow] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const r = await adminFetch<AdminPoolsResponse>('/admin/pools');
    setPools(r.pools);
    setNow(r.nowIso);
  }, []);

  useEffect(() => {
    if (!open) return;
    load().catch((e) => setError(errorMessage(e)));
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, load]);

  async function run(fn: () => Promise<string>) {
    setBusy(true); setError(''); setMessage('');
    try { setMessage(await fn()); } catch (e) { setError(errorMessage(e)); }
    try { await load(); } catch { /* shown above if the action failed */ }
    setBusy(false);
  }
  const advance = (minutes: number) => run(async () => {
    const r = await adminFetch<AdvanceResponse>('/admin/time/advance', { method: 'POST', body: { minutes } });
    return `Clock → ${formatIstTime(r.nowIso)} IST (+${minutes}m).`;
  });
  const addPeer = () => run(async () => {
    const open = pools.find((p) => ['OPEN', 'FORMING'].includes(p.state)) ?? pools[0];
    const r = await adminFetch<SeedResponse>('/admin/seed/students', {
      method: 'POST',
      body: { gate: me?.gate ?? 'Main Gate', restaurantId: open?.restaurantId ?? DEFAULT_RESTAURANT, count: 1, pay: true },
    });
    return `Added peer student. Pool is ${r.pool.state}; ${r.neededForMin} more needed.`;
  });
  const act = (id: string, path: string, body: unknown = {}) => run(async () => {
    await adminFetch(`/admin/pools/${id}/${path}`, { method: 'POST', body });
    return `Pool updated (${path}).`;
  });

  // Never ship the simulator in a production build.
  if (process.env.NODE_ENV === 'production') return null;

  return (
    <>
      {/* Absolute to the shell frame (inset on desktop). Only the trigger takes pointers. */}
      <div className="pointer-events-none absolute inset-x-0 top-[calc(var(--header-h)+var(--safe-top)+8px)] z-floating-bar flex justify-center">
        <div className="mx-auto flex w-full max-w-[430px] justify-end px-3">
          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
            className="pointer-events-auto relative min-w-[var(--tap-min)] rounded-full bg-swiggy-charcoal px-3 py-1 text-[11px] font-bold text-white shadow-card after:absolute after:inset-x-0 after:-top-2 after:h-[var(--tap-min)] after:content-[''] hover:bg-black"
          >
            Demo Sim
          </button>
        </div>
      </div>

      {open && (
        <>
          <button type="button" aria-label="Close simulator" tabIndex={-1} className="fixed inset-0 z-backdrop bg-black/40" onClick={() => setOpen(false)} />
          <div className="pointer-events-none fixed inset-0 z-sheet flex items-end justify-center">
          <section ref={panelRef} role="dialog" aria-modal="true" aria-label="Demo simulator" className="pointer-events-auto sw-sheet-in relative max-h-[85vh] w-full max-w-[430px] space-y-4 overflow-y-auto rounded-t-3xl bg-white p-4 shadow-xl">
            <div className="mx-auto h-1 w-10 rounded-full bg-stone-300" />
            <header className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <SimulatedBadge label="Simulated" />
                <h2 className="text-base font-bold">Demo simulator</h2>
                <p className="text-xs text-stone-500">Demo controls only. No real riders, orders or money.</p>
              </div>
              <button ref={closeRef} type="button" className={btn} onClick={() => setOpen(false)}>Close</button>
            </header>

            {error && <p role="alert" className="rounded-xl bg-red-50 p-2 text-xs text-red-800">{error}</p>}
            {message && <p role="status" className="rounded-xl bg-swiggy-orange-soft p-2 text-xs">{message}</p>}

            <div className="space-y-2">
              <h3 className="text-sm font-bold">Clock {now && <span className="font-normal text-stone-500">· {formatIstTime(now)} IST</span>}</h3>
              <div className="flex flex-wrap gap-1.5">
                {JUMPS.map(([m, label]) => <button key={label} type="button" className={btn} disabled={busy} onClick={() => advance(m)}>{label}</button>)}
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold">Peers</h3>
              <button type="button" className={btn} disabled={busy} onClick={addPeer}>Add Peer Student</button>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold">Rider</h3>
              {pools.length === 0 && <p className="text-xs text-stone-500">No pools yet. Add a peer student to open one.</p>}
              {pools.map((p) => {
                const handover = ['OUT_FOR_DELIVERY', 'ARRIVED'].includes(p.state);
                return (
                  <div key={p.id} className="space-y-1.5 rounded-xl border border-stone-200 p-2">
                    <p className="text-xs font-semibold">{p.restaurantId} · {p.state} · {p.memberCount} members</p>
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" className={btn} disabled={busy || p.state !== 'LOCKED'} onClick={() => act(p.id, 'dispatch')}>Dispatch</button>
                      <button type="button" className={btn} disabled={busy || p.state !== 'OUT_FOR_DELIVERY'} onClick={() => act(p.id, 'arrive', { forceLateMin: 0 })}>Arrive On-Time</button>
                      <button type="button" className={btn} disabled={busy || p.state !== 'OUT_FOR_DELIVERY'} onClick={() => act(p.id, 'arrive', { forceLateMin: 20 })}>Arrive +20m Late</button>
                      <button type="button" className={btn} disabled={busy || !handover} onClick={() => act(p.id, 'deliver')}>Deliver All</button>
                    </div>
                  </div>
                );
              })}
            </div>

            <a href="/admin" className="block text-center text-xs font-semibold text-swiggy-orange-dark underline">Open full simulator page</a>
          </section>
          </div>
        </>
      )}
    </>
  );
}
