'use client';
import Link from 'next/link';
import { SwiggyButton } from '@/components/swiggy-ui/SwiggyButton';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AdminPodsTab } from '@/components/admin/AdminPodsTab';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { adminFetch, errorMessage, formatIstTime } from '@/lib/api';
import type { AdminPool, AdminPoolsResponse, AdvanceResponse, SeedResponse } from '@/lib/types';

const card = 'sg-card sg-card-hover space-y-2 !rounded-xl p-3';
const input = 'min-h-[44px] w-full rounded-lg border border-[#FF5A00] bg-white px-3 text-sm';
const btn = 'min-h-[44px] shrink-0 !rounded-xl !border-[#FF5A00]';
const JUMPS = [[5, '+5 min'], [10, '+10 min (Notice)'], [15, '+15 min (Lock / Fallback)'], [3, '+3 min (Pay Window)'], [43200, '+30 days (Coin Expiry)']] as const;
const GATES = ['Main Gate', 'North Hostel Gate', 'South Hostel Gate', 'Library Gate'];
const RESTAURANTS = ['rst_gate1_tiffins', 'rst_biryani_blvd', 'rst_night_owl_rolls'];
const TABS = [['pools', 'Pools & Clock'], ['pods', 'Pods & Metrics']] as const;

export default function AdminPage() {
  const [tab, setTab] = useState<'pools' | 'pods'>('pools');
  const [pools, setPools] = useState<AdminPool[] | null>(null);
  const [now, setNow] = useState('');
  const [custom, setCustom] = useState('');
  const [gate, setGate] = useState('Main Gate');
  const [restaurant, setRestaurant] = useState(RESTAURANTS[0]!);
  const [count, setCount] = useState(2);
  const [pay, setPay] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const r = await adminFetch<AdminPoolsResponse>('/admin/pools');
    setPools(r.pools); setNow(r.nowIso);
  }, []);
  useEffect(() => { load().catch((e) => setError(errorMessage(e))); }, [load]);

  /** Every action reloads the list, including after a failure (the state may have moved on). */
  async function run(fn: () => Promise<string>) {
    setBusy(true); setError(''); setMessage('');
    try { setMessage(await fn()); } catch (e) { setError(errorMessage(e)); }
    try { await load(); } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  }
  const advance = (minutes: number) => run(async () => {
    const r = await adminFetch<AdvanceResponse>('/admin/time/advance', { method: 'POST', body: { minutes } });
    return `Clock advanced to ${new Date(r.nowIso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })}, ${formatIstTime(r.nowIso)}.`;
  });
  const act = (id: string, path: string, body: unknown = {}) => run(async () => {
    await adminFetch(`/admin/pools/${id}/${path}`, { method: 'POST', body });
    return `Pool updated (${path}).`;
  });
  const seed = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await adminFetch<SeedResponse>('/admin/seed/students', { method: 'POST', body: { gate, restaurantId: restaurant.trim(), count, pay } });
      return `Seeded ${r.students.length}, paid ${r.paidMemberIds.length}. Pool is ${r.pool.state}; ${r.neededForMin} more needed for minimum.`;
    });
  };
  const custMin = Number(custom);

  return (
    <section className="space-y-4 pt-4">
      <div className="sg-card sg-stagger-1 space-y-1 !rounded-xl !border-[#8A5300] !bg-amber-50 p-3">
        <SimulatedBadge />
        <h1 className="text-lg font-semibold">Admin Delivery &amp; Clock Simulator</h1>
        <p className="text-xs">Demo controls only. No real riders, orders or money.</p>
      </div>
      <div role="tablist" aria-label="Admin sections" className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-surface-subtle)] p-1">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`admin-tab-${id}`} aria-selected={tab === id} aria-controls={`admin-panel-${id}`} onClick={() => setTab(id)}
            className={`sg-press min-h-[44px] rounded-lg px-2 text-sm font-bold transition-colors duration-200 motion-reduce:transition-none ${tab === id ? 'bg-white text-[#FF5A00] [box-shadow:var(--sg-shadow-card)]' : 'text-[var(--text-muted)]'}`}>{label}</button>
        ))}
      </div>
      {tab === 'pods' && <div role="tabpanel" id="admin-panel-pods" aria-labelledby="admin-tab-pods"><AdminPodsTab /></div>}
      <div role="tabpanel" id="admin-panel-pools" aria-labelledby="admin-tab-pools" hidden={tab !== 'pools'} className="space-y-4">
      {error && <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-red-700">
        <p className="min-w-0 break-words [overflow-wrap:anywhere]">{error}</p>
        <Link href="/onboard" className="sg-root sg-press inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg px-3 font-semibold text-[#FF5A00] underline underline-offset-4 hover:text-[#FF6A00]">Sign in</Link>
      </div>}
      {message && <p role="status" className="sg-anim-pop rounded-lg bg-[var(--swiggy-salt)] p-2 text-sm text-[var(--text-heading)]">{message}</p>}

      <div className={`${card} sg-stagger-2`}>
        <h2 className="font-semibold">Simulated clock</h2>
        {now && <p className="text-sm tabular-nums">{new Date(now).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' })} IST</p>}
        <div className="flex flex-wrap gap-1.5">{JUMPS.map(([m, label]) => <SwiggyButton variant="secondary" size="compact" key={label} type="button" className={btn} disabled={busy} onClick={() => advance(m)}>{label}</SwiggyButton>)}</div>
        <div className="flex flex-wrap gap-2">
          <input type="number" min={1} max={525600} aria-label="Custom minutes" placeholder="Custom minutes" value={custom} onChange={(e) => setCustom(e.target.value)} className={`${input} min-w-0 flex-1 basis-40 tabular-nums`} />
          <SwiggyButton variant="secondary" size="touch" type="button" className={btn} disabled={busy || !(custMin > 0 && custMin <= 525600)} onClick={() => advance(custMin)}>Advance</SwiggyButton>
        </div>
      </div>

      <form onSubmit={seed} className={`${card} sg-stagger-3`}>
        <h2 className="font-semibold">Seed simulated students</h2>
        <select aria-label="Campus gate" value={gate} onChange={(e) => setGate(e.target.value)} className={input}>{GATES.map((g) => <option key={g}>{g}</option>)}</select>
        <input aria-label="Restaurant ID" list="restaurants" value={restaurant} onChange={(e) => setRestaurant(e.target.value)} className={input} />
        <datalist id="restaurants">{RESTAURANTS.map((r) => <option key={r} value={r} />)}</datalist>
        <select aria-label="Student count" value={count} onChange={(e) => setCount(Number(e.target.value))} className={input}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} students</option>)}</select>
        <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={pay} onChange={(e) => setPay(e.target.checked)} />Auto-pay when pool enters PAYING</label>
        <SwiggyButton type="submit" size="touch" className="min-h-[44px] w-full !rounded-xl" disabled={busy || !restaurant.trim()}>Seed students</SwiggyButton>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Pools</h2><SwiggyButton variant="secondary" size="touch" type="button" className={btn} disabled={busy} onClick={() => run(async () => '')}>Refresh</SwiggyButton></div>
      {pools?.length === 0 && <p className="text-sm">No pools yet. Seed students to open one.</p>}
      {pools?.map((p) => {
        const handover = ['OUT_FOR_DELIVERY', 'ARRIVED'].includes(p.state);
        return (
          <div key={p.id} className={card}>
            <p className="break-words text-sm font-semibold [overflow-wrap:anywhere]">{p.restaurantId} · {p.state}</p>
            {(p.restaurantCount ?? 0) > 0 && <p className="break-words text-xs font-semibold tabular-nums">{p.restaurantCount} {p.restaurantCount === 1 ? 'restaurant' : 'restaurants'}: {p.poolRestaurants?.map((r) => r.restaurantName).join(', ')}</p>}
            <p className="break-all text-xs tabular-nums text-[var(--text-muted)]">{p.key}<br />{p.id}<br />{p.memberCount} members · deadline {formatIstTime(p.deadline)}</p>
            <div className="flex flex-wrap gap-1.5">
              <SwiggyButton variant="secondary" size="compact" type="button" className={btn} disabled={busy || p.state !== 'LOCKED'} onClick={() => act(p.id, 'dispatch')}>Dispatch Rider</SwiggyButton>
              <SwiggyButton variant="secondary" size="compact" type="button" className={btn} disabled={busy || p.state !== 'OUT_FOR_DELIVERY'} onClick={() => act(p.id, 'arrive', { forceLateMin: 0 })}>Arrive On-Time</SwiggyButton>
              <SwiggyButton variant="secondary" size="compact" type="button" className={btn} disabled={busy || p.state !== 'OUT_FOR_DELIVERY'} onClick={() => act(p.id, 'arrive', { forceLateMin: 20 })}>Arrive Late (+20m)</SwiggyButton>
              <SwiggyButton variant="secondary" size="compact" type="button" className={btn} disabled={busy || !handover} onClick={() => act(p.id, 'deliver')}>Deliver All</SwiggyButton>
            </div>
            <ul className="space-y-1">
              {p.members.map((m) => (
                <li key={m.memberId} className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                  <span>{m.memberId.slice(0, 8)} · {m.state}</span>
                  {(m.state === 'PAID' || m.state === 'DELIVERED') && <SwiggyButton variant="secondary" size="compact" type="button" className={btn} disabled={busy} onClick={() => act(p.id, 'missing', { memberId: m.memberId })}>Mark Missing &amp; Refund</SwiggyButton>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      </div>
    </section>
  );
}
