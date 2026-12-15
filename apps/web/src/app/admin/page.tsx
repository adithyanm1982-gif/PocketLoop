'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { apiFetch, errorMessage, formatIstTime, type ApiInit } from '@/lib/api';
import type { AdminPool, AdminPoolsResponse, AdvanceResponse, SeedResponse } from '@/lib/types';

const adminFetch = <T,>(path: string, init: ApiInit = {}) => apiFetch<T>(path, { ...init, headers: { 'x-admin-demo': 'true' } });
const card = 'space-y-2 rounded-xl border border-stone-200 bg-white p-3';
const input = 'w-full rounded-lg border border-stone-300 px-2 py-1.5 text-sm';
const btn = 'rounded-full border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-40';
const JUMPS = [[5, '+5 min'], [10, '+10 min (Notice)'], [15, '+15 min (Lock / Fallback)'], [3, '+3 min (Pay Window)'], [43200, '+30 days (Coin Expiry)']] as const;
const GATES = ['Main Gate', 'North Hostel Gate', 'South Hostel Gate', 'Library Gate'];
const RESTAURANTS = ['rst_gate1_tiffins', 'rst_biryani_blvd', 'rst_night_owl_rolls'];

export default function AdminPage() {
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
      <div className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 p-3">
        <SimulatedBadge />
        <h1 className="text-lg font-semibold">Admin Delivery &amp; Clock Simulator</h1>
        <p className="text-xs">Demo controls only. No real riders, orders or money.</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-swiggy-orange-soft p-2 text-sm">{message}</p>}

      <div className={card}>
        <h2 className="font-semibold">Simulated clock</h2>
        {now && <p className="text-sm">{new Date(now).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' })} IST</p>}
        <div className="flex flex-wrap gap-1.5">{JUMPS.map(([m, label]) => <button key={label} type="button" className={btn} disabled={busy} onClick={() => advance(m)}>{label}</button>)}</div>
        <div className="flex gap-2">
          <input type="number" min={1} max={525600} aria-label="Custom minutes" placeholder="Custom minutes" value={custom} onChange={(e) => setCustom(e.target.value)} className={input} />
          <button type="button" className={btn} disabled={busy || !(custMin > 0 && custMin <= 525600)} onClick={() => advance(custMin)}>Advance</button>
        </div>
      </div>

      <form onSubmit={seed} className={card}>
        <h2 className="font-semibold">Seed simulated students</h2>
        <select aria-label="Campus gate" value={gate} onChange={(e) => setGate(e.target.value)} className={input}>{GATES.map((g) => <option key={g}>{g}</option>)}</select>
        <input aria-label="Restaurant ID" list="restaurants" value={restaurant} onChange={(e) => setRestaurant(e.target.value)} className={input} />
        <datalist id="restaurants">{RESTAURANTS.map((r) => <option key={r} value={r} />)}</datalist>
        <select aria-label="Student count" value={count} onChange={(e) => setCount(Number(e.target.value))} className={input}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} students</option>)}</select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pay} onChange={(e) => setPay(e.target.checked)} />Auto-pay when pool enters PAYING</label>
        <button className="w-full rounded-full bg-swiggy-orange py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy || !restaurant.trim()}>Seed students</button>
      </form>

      <div className="flex items-center justify-between"><h2 className="font-semibold">Pools</h2><button type="button" className={btn} disabled={busy} onClick={() => run(async () => '')}>Refresh</button></div>
      {pools?.length === 0 && <p className="text-sm">No pools yet. Seed students to open one.</p>}
      {pools?.map((p) => {
        const handover = ['OUT_FOR_DELIVERY', 'ARRIVED'].includes(p.state);
        return (
          <div key={p.id} className={card}>
            <p className="text-sm font-semibold">{p.restaurantId} · {p.state}</p>
            <p className="break-all text-xs text-stone-600">{p.key}<br />{p.id}<br />{p.memberCount} members · deadline {formatIstTime(p.deadline)}</p>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={btn} disabled={busy || p.state !== 'LOCKED'} onClick={() => act(p.id, 'dispatch')}>Dispatch Rider</button>
              <button type="button" className={btn} disabled={busy || p.state !== 'OUT_FOR_DELIVERY'} onClick={() => act(p.id, 'arrive', { forceLateMin: 0 })}>Arrive On-Time</button>
              <button type="button" className={btn} disabled={busy || p.state !== 'OUT_FOR_DELIVERY'} onClick={() => act(p.id, 'arrive', { forceLateMin: 20 })}>Arrive Late (+20m)</button>
              <button type="button" className={btn} disabled={busy || !handover} onClick={() => act(p.id, 'deliver')}>Deliver All</button>
            </div>
            <ul className="space-y-1">
              {p.members.map((m) => (
                <li key={m.memberId} className="flex items-center justify-between gap-2 text-xs">
                  <span>{m.memberId.slice(0, 8)} · {m.state}</span>
                  {(m.state === 'PAID' || m.state === 'DELIVERED') && <button type="button" className={btn} disabled={busy} onClick={() => act(p.id, 'missing', { memberId: m.memberId })}>Mark Missing &amp; Refund</button>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
