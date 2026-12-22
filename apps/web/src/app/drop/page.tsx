'use client';
import { useScreenContext } from '@/components/AssistantPageContext';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { LATE_AFTER_MIN, LATE_BONUS } from '@pocketloop/shared';
import { AttributionBadge } from '@/components/AttributionBadge';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { SwiggyButton } from '@/components/swiggy-ui';
import { EssentialsEmptyLink, PodOrdersSection, usePodOrders } from '@/components/drop';
import { DropRouteMap } from '@/components/drop/DropRouteMap';
import { apiFetch, errorMessage, formatIstTime } from '@/lib/api';
import type { ActiveDropResponse, CollectRequest, CollectResult, DropDto } from '@/lib/types';

const REFRESH_MS = 10_000;
const STEPS = [['LOCKED', 'Preparing'], ['OUT_FOR_DELIVERY', 'On the way'], ['ARRIVED', 'At gate'], ['CLOSED', 'Collected']] as const;
const primary = 'sw-btn sg-press sg-sheen w-full';

function headline(state: DropDto['poolState'], collected: boolean): string {
  if (collected || state === 'CLOSED') return 'Order Collected';
  if (state === 'ARRIVED') return 'Arrived at Gate';
  if (state === 'OUT_FOR_DELIVERY') return 'Rider En Route to Gate';
  return 'Pool Locked · Preparing';
}

/** Animated route track: 4 milestones with a scooter riding the progress line. */
function RouteTrack({ state, collected }: { state: DropDto['poolState']; collected: boolean }) {
  const idx = collected ? 3 : Math.max(0, STEPS.findIndex(([s]) => s === state));
  const pct = (idx / (STEPS.length - 1)) * 100;
  return (
    <div className="mt-4" aria-label="Delivery progress" role="group">
      <div className="relative mx-3 h-10">
        <div className="absolute left-0 right-0 top-6 h-1 rounded-full bg-[var(--border-default)]" />
        <div className="absolute left-0 right-0 top-6 h-1 origin-left rounded-full bg-[#FF5A00] motion-reduce:!transition-none" style={{ transform: `scaleX(${pct / 100})`, transition: 'transform 800ms cubic-bezier(0.22,1,0.36,1)' }} />
        {STEPS.map(([s], i) => (
          <span
            key={s}
            className={`absolute top-[21px] h-3 w-3 -translate-x-1/2 rounded-full border-2 transition-colors duration-300 ${i <= idx ? 'border-[#FF5A00] bg-[#FF5A00]' : 'border-[var(--border-default)] bg-white'}`}
            style={{ left: `${(i / (STEPS.length - 1)) * 100}%` }}
          />
        ))}
        <span className="absolute top-0 -translate-x-1/2 text-xl motion-reduce:!transition-none" style={{ left: `${pct}%`, transition: 'left 800ms cubic-bezier(0.22,1,0.36,1)' }} aria-hidden="true">
          {collected ? '✅' : '🛵'}
        </span>
      </div>
      <ol className="grid grid-cols-4 text-center">
        {STEPS.map(([s, label], i) => (
          <li key={s} aria-current={i === idx ? 'step' : undefined} className={`text-[10px] leading-tight ${i === idx ? 'font-extrabold text-[var(--text-heading)]' : 'text-[var(--text-muted)]'}`}>{label}</li>
        ))}
      </ol>
    </div>
  );
}

function TrackingHero({ drop, collected }: { drop: DropDto; collected: boolean }) {
  const live = !collected && drop.poolState !== 'CLOSED';
  return (
    <div className="sg-card sg-stagger-1 p-5 text-[var(--text-heading)]">
      <div className="flex items-start justify-between gap-2">
        <p className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-[var(--text-muted)]">
          {live && (
            <span className="relative flex h-2 w-2">
              <span className="absolute inset-0 rounded-full bg-[#0F7A55] animate-pulse-ring" />
              <span className="relative h-2 w-2 rounded-full bg-[#0F7A55]" />
            </span>
          )}
          {live ? 'Live tracking' : 'Delivery summary'}
        </p>
        <SimulatedBadge />
      </div>
      <h2 className="mt-1 text-2xl font-extrabold leading-tight">{headline(drop.poolState, collected)}</h2>
      <p className="mt-0.5 text-sm text-[var(--text-muted)]">{drop.restaurantName}</p>
      <RouteTrack state={drop.poolState} collected={collected} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[var(--bg-surface-subtle)] px-3 py-1 text-xs font-bold">📍 {drop.gate ?? 'Gate not set'}</span>
        <span className="sg-num rounded-full bg-[var(--bg-surface-subtle)] px-3 py-1 text-xs font-semibold">Promised {drop.promisedAt ? formatIstTime(drop.promisedAt) : '—'}</span>
        {drop.arrivedAt && <span className="sg-num rounded-full bg-[#E8F7F0] px-3 py-1 text-xs font-bold text-[#0F7A55]">Arrived {formatIstTime(drop.arrivedAt)}</span>}
        <AttributionBadge provider="swiggy" className="ml-auto" />
      </div>
    </div>
  );
}

/** Boarding-pass style OTP ticket and the collect form. Keyed by pool, so typed input never carries over. */
function Collect({ drop, onCollected }: { drop: DropDto; onCollected: () => Promise<void> }) {
  const [code, setCode] = useState(drop.pickupCode ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const ready = drop.poolState === 'OUT_FOR_DELIVERY' || drop.poolState === 'ARRIVED';
  const digits = (drop.pickupCode ?? '').padEnd(6, ' ').slice(0, 6).split('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(drop.pickupCode ?? '');
      setCopied('yes');
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied('no');
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const body: CollectRequest = { poolId: drop.poolId, code };
      await apiFetch<CollectResult>('/collect', { method: 'POST', body, idempotencyKey: true });
    } catch (err) {
      setError(errorMessage(err));
    }
    await onCollected();
    setBusy(false);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="sg-card sg-stagger-2 relative overflow-hidden">
      {/* ticket top: OTP */}
      <div className="space-y-3 p-5 pb-6 text-center">
        <p className="text-[11px] font-extrabold uppercase tracking-wide text-swiggy-orange-dark">Gate pickup OTP · owner-only · single-use</p>
        {drop.pickupCode ? (
          <>
            <div className="flex justify-center gap-1.5" aria-label={`Pickup code ${drop.pickupCode.split('').join(' ')}`}>
              {digits.map((d, i) => (
                <span key={i} className="sg-num flex h-12 w-10 items-center justify-center rounded-xl border border-[#E9E9EB] bg-[#F7F7F8] font-mono text-2xl font-extrabold text-[var(--text-primary)]">{d.trim()}</span>
              ))}
            </div>
            <SwiggyButton variant="secondary" size="compact" type="button" onClick={() => void copy()} className={`sg-press min-h-[44px] !rounded-xl border px-5 text-xs font-bold transition-colors ${copied === 'yes' ? 'sg-pill-pop border-[#0F7A55] bg-[#E8F7F0] text-[#0F7A55]' : 'border-[#FF5A00] bg-white text-swiggy-orange-dark hover:bg-[#FFF3ED]'}`}>
              {copied === 'yes' ? '✓ Copied' : 'Copy code'}
            </SwiggyButton>
            {copied === 'no' && <p role="status" className="text-xs">Could not copy. Type the digits instead.</p>}
          </>
        ) : (
          <p className="text-sm text-[#686B78]">Your code is not available yet. Refresh in a moment.</p>
        )}
        <p className="text-xs text-[#686B78]">Works once, and only for you. Share it only at the moment of hand-over.</p>
      </div>

      {/* perforation */}
      <div className="relative" aria-hidden="true">
        <span className="absolute -left-3 -top-3 h-6 w-6 rounded-full border border-[#E9E9EB] bg-white" />
        <span className="absolute -right-3 -top-3 h-6 w-6 rounded-full border border-[#E9E9EB] bg-white" />
        <div className="mx-5 border-t-2 border-dashed border-[#E9E9EB]" />
      </div>

      {/* ticket stub: collect */}
      <div className="space-y-2 p-5 pt-4">
        <label htmlFor="code" className="text-xs font-bold text-[var(--text-primary)]">Enter the code to collect</label>
        <input
          id="code"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="off"
          placeholder="6-digit code"
          className="sg-num min-h-[48px] w-full rounded-xl border border-[#E9E9EB] bg-white p-2 text-center font-mono text-xl tracking-widest transition-shadow focus:border-[#FF5A00] focus:[box-shadow:var(--sg-ring-orange)]"
        />
        {error && <p role="alert" className="rounded-xl bg-red-50 p-2 text-sm text-red-800">{error}</p>}
        <SwiggyButton size="touch" type="submit" disabled={!ready || busy || code.length !== 6} className="sg-press sg-sheen min-h-[48px] w-full !rounded-xl !bg-[#0F7A55] px-4 py-3 text-sm font-extrabold text-white transition-colors hover:!bg-[#0B6246] active:!bg-[#0B6246] disabled:opacity-50">
          {busy ? 'Confirming…' : 'Verify & Collect at Gate'}
        </SwiggyButton>
        {!ready && <p className="text-center text-xs text-[#686B78]">You can collect once the order is out for delivery.</p>}
      </div>
    </form>
  );
}

function DropView({ drop, reload }: { drop: DropDto; reload: () => Promise<void> }) {
  const missing = drop.memberState === 'CANCELLED';
  const collected = !missing && drop.memberState === 'DELIVERED';
  const done = !missing && (collected || drop.poolState === 'CLOSED');
  const late = !missing && drop.lateMin > LATE_AFTER_MIN;

  if (missing) {
    return (
      <div className="space-y-3">
        <div role="alert" className="sg-stagger-1 space-y-2 rounded-2xl border border-red-200 bg-white p-4 [box-shadow:var(--sg-shadow-card)]">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-red-50 text-lg" aria-hidden="true">🧾</span>
            <h2 className="font-extrabold text-red-700">Order marked missing at the gate</h2>
          </div>
          <p className="text-sm">Swiggy Support has issued a <strong>full refund</strong> and your weekly budget has been restored. Any coins for this order were reversed.</p>
          <SimulatedBadge />
          <Link href="/plan" className="sw-btn-ghost sg-press w-full">Check my budget</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <TrackingHero drop={drop} collected={collected} />

      {late && (
        <div role="status" className="sg-anim-pop sg-num overflow-hidden rounded-2xl bg-gradient-to-br from-[#FF5A00] to-[#FF6A00] p-4 text-white shadow-sw-float">
          <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-white">🎁 Late Arrival Bonus · {drop.lateMin} min late <SimulatedBadge className="!bg-white/90" /></p>
          <p className="mt-1 text-3xl font-extrabold">+{LATE_BONUS} Bonus Weekend Coins</p>
          <p className="text-sm text-white">
            {done && drop.poolState === 'CLOSED' ? 'Included in your coins for this delivery.' : 'Credited once delivery is complete. Sorry for the wait!'}
          </p>
        </div>
      )}

      {done ? (
        <div role="status" className="sg-stagger-1 space-y-2 rounded-2xl border border-[#0F7A55]/30 bg-[#E8F7F0] p-4 [box-shadow:var(--sg-shadow-card)]">
          <h2 className="font-extrabold">{collected ? 'Delivery complete 🎉' : 'This drop is closed'}</h2>
          <p className="text-sm">
            {drop.poolState !== 'CLOSED'
              ? 'Coins are credited once everyone in the pool has collected.'
              : drop.earnedCoins > 0
                ? `You earned ${drop.earnedCoins} coins.`
                : 'No coins were earned on this drop.'}
          </p>
          <SimulatedBadge />
          <Link href="/wallet" className={primary}>View Coins in Wallet</Link>
        </div>
      ) : (
        <Collect key={drop.poolId} drop={drop} onCollected={reload} />
      )}
    </div>
  );
}

export default function DropPage() {
  const [drop, setDrop] = useState<DropDto | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pods = usePodOrders();
  const latest = useRef(0); // a slow response never overwrites a newer one

  const load = useCallback(async () => {
    const seq = ++latest.current;
    setBusy(true);
    try {
      const res = await apiFetch<ActiveDropResponse>('/drops/active');
      if (seq !== latest.current) return;
      setDrop(res.drop);
      setLoaded(true);
      setError(null);
    } catch (e) {
      if (seq === latest.current) setError(errorMessage(e)); // keep showing the last good data
    } finally {
      if (seq === latest.current) setBusy(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const active = !!drop && drop.poolState !== 'CLOSED' && drop.memberState !== 'CANCELLED';
  useScreenContext('drop', drop ? `Gate Drop from ${drop.restaurantName} to ${drop.gate ?? 'unknown gate'}, state ${drop.poolState}` : 'Gate Drop: nothing to show');
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [active, load]);

  return (
    <section className="space-y-3 pt-4">
      <div className="flex items-center justify-between">
        <h1 className="sg-heading text-2xl">Gate Drop</h1>
        <SwiggyButton variant="ghost" size="compact" type="button" onClick={() => void load()} disabled={busy} className="sg-press min-h-[44px] !rounded-xl border border-[#E9E9EB] bg-white px-5 text-xs font-bold text-[var(--text-primary)] hover:bg-[#F7F7F8] disabled:opacity-50">
          {busy ? 'Refreshing…' : 'Refresh'}
        </SwiggyButton>
      </div>
      {error && <p role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-red-800 [box-shadow:var(--sg-shadow-card)]">{error}</p>}
      {!loaded && !error && <div role="status" aria-label="Loading your drop" className="sg-shimmer h-56 rounded-2xl" />}
      {loaded && !drop && pods.loaded && pods.orders.length === 0 && (
        <div className="sg-card sg-stagger-1 space-y-2 p-6 text-center"><span aria-hidden="true" className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FFF3ED] text-xl">🛵</span>
          <h2 className="sg-heading">No active drop</h2>
          <p className="text-sm text-[#686B78]">No order of yours is out for gate delivery right now.</p>
          <Link href="/pool" className={primary}>Check my pool</Link>
          <EssentialsEmptyLink />
          <Link href="/ask" className="inline-flex min-h-[44px] items-center text-sm font-bold text-swiggy-orange-dark underline">Find food on Ask</Link>
        </div>
      )}
      {loaded && !drop && pods.orders.length > 0 && <p className="sg-card p-3 text-sm text-[#686B78]">No active pool run. Your Essentials orders are below.</p>}
      {drop && <DropView drop={drop} reload={load} />}
      {loaded && <DropRouteMap drop={drop} orders={pods.orders} />}
      {loaded && <PodOrdersSection orders={pods.orders} loaded={pods.loaded} onUpdated={pods.replace} nested={!!drop} onRefresh={pods.reload} refreshing={pods.refreshing} refreshError={pods.refreshError} actionPending={pods.actionPending} onActionPending={pods.onActionPending} />}
    </section>
  );
}
