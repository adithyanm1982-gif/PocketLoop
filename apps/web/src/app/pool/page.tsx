'use client';
import { useRobotStore } from '@/lib/robot-store';
import { useScreenContext } from '@/components/AssistantPageContext';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { COINS_TIER_LARGE, COINS_TIER_SMALL, DELIVERY_DISCOUNT_PAISE, MAX_ORDERS, MIN_ORDERS } from '@pocketloop/shared';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { SwiggyButton } from '@/components/swiggy-ui';
import { ApiClientError, apiFetch, errorMessage, formatInr } from '@/lib/api';
import { fetchCatalogPooling, type CatalogPooling } from '@/lib/catalog-api';
import { POOL_CHANGED_EVENT, forgetPool, recallPool, rememberPool, type RememberedPool } from '@/lib/poolMemory';
import type { PayResult, PoolSnapshot, PriceChange, SoloResult } from '@/lib/types';
import { usePoolEvents } from '@/lib/usePoolEvents';

const BONUS_ORDERS = 5;
const primary = 'sw-btn sg-press sg-sheen w-full';
const secondary = 'sw-btn-ghost sg-press w-full';
const UNORDERABLE = new Set(['ITEM_OUT_OF_STOCK', 'RESTAURANT_CLOSED']);

/** Counts down locally from the server's `timeLeftSec`, so demo-clock offsets don't matter. */
function useSecondsLeft(timeLeftSec: number, receivedAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return Math.max(0, timeLeftSec - Math.max(0, Math.floor((now - receivedAt) / 1000)));
}
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

/* ---------- Radial countdown ---------- */
function CountdownRing({ seconds, total, label, urgent }: { seconds: number; total: number; label: string; urgent: boolean }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const frac = total > 0 ? Math.min(1, seconds / total) : 0;
  return (
    <div className="relative mx-auto h-36 w-36" role="timer" aria-label={`${label} ${mmss(seconds)}`}>
      <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="60" cy="60" r={r} fill="none" stroke="#E9E9EB" strokeWidth="9" />
        <circle
          cx="60" cy="60" r={r} fill="none" strokeWidth="9" strokeLinecap="round"
          stroke={urgent ? '#FF5A00' : '#FF5200'}
          strokeDasharray={c} strokeDashoffset={c * (1 - frac)}
          style={{ transition: 'stroke-dashoffset 500ms linear, stroke 300ms' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-[#686B78]">{label}</span>
        <span className={`sg-num text-3xl font-extrabold ${urgent ? 'text-[#FF5A00]' : 'text-[var(--text-primary)]'}`}>{mmss(seconds)}</span>
      </div>
    </div>
  );
}

function StatusBadge({ locked, count, needed }: { locked: boolean; count: number; needed: number }) {
  const green = locked || count >= MAX_ORDERS;
  const text = green ? `LOCKED · ${count}/${MAX_ORDERS} FULL` : needed > 0 ? `OPEN · ${needed} NEEDED TO LOCK` : `OPEN · ${count}/${MAX_ORDERS} SEATS`;
  const color = green ? '#0F7A55' : '#FF5A00';
  const dot = green ? '#0F7A55' : '#FF5A00';
  return (
    <span className="sg-num inline-flex min-h-[32px] items-center gap-2 rounded-full px-3 py-1 text-[11px] font-extrabold tracking-wide" style={{ background: green ? '#E8F7F0' : '#FFF3ED', color }}>
      <span className="relative flex h-2 w-2">
        <span className="absolute inset-0 rounded-full animate-pulse-ring" style={{ background: dot }} />
        <span className="relative h-2 w-2 rounded-full" style={{ background: dot }} />
      </span>
      {text}
    </span>
  );
}

/** Anonymous by design: only seat counts, never names or food items. */
function PodGrid({ count }: { count: number }) {
  return (
    <ul className="grid grid-cols-6 gap-2" aria-label={`${count} of ${MAX_ORDERS} seats filled`}>
      {Array.from({ length: MAX_ORDERS }, (_, i) => {
        const filled = i < count;
        return (
          <li key={i} className="flex flex-col items-center gap-1">
            {filled ? (
              <span key={`f${i}`} aria-hidden="true" className="sg-anim-pop aspect-square w-full rounded-full bg-gradient-to-br from-[#FF5200] to-[#0F7A55] p-[3px] [box-shadow:var(--sg-shadow-card)]">
                <span className="flex h-full w-full items-center justify-center rounded-full bg-white">
                  <svg viewBox="0 0 24 24" className="h-1/2 w-1/2" fill={i === 0 ? '#FF5200' : '#0F7A55'}>
                    <circle cx="12" cy="8" r="4" /><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7z" />
                  </svg>
                </span>
              </span>
            ) : (
              <span key={`o${i}`} aria-hidden="true" className="flex aspect-square w-full items-center justify-center rounded-full border-2 border-dashed border-stone-300 text-xs font-bold text-[#767985] motion-safe:animate-pulse">+</span>
            )}
            <span className={`sg-num whitespace-nowrap text-[10px] font-semibold ${filled ? 'text-[var(--text-primary)]' : 'text-[#686B78]'}`}>{!filled ? `Seat ${i + 1}` : i === 0 ? 'You' : `Peer #${i + 1}`}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Joins toast + demo quick-action. Rendered inside the hero card. */
function useJoinToast(count: number) {
  const [joined, setJoined] = useState(false);
  const last = useRef(count);
  useEffect(() => {
    const up = count > last.current;
    last.current = count;
    if (up) setJoined(true);
  }, [count]);
  useEffect(() => {
    if (!joined) return;
    const t = setTimeout(() => setJoined(false), 3500);
    return () => clearTimeout(t);
  }, [joined, count]);
  return joined;
}

function DemoJoin({ snap, refresh }: { snap: PoolSnapshot; refresh: () => unknown }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function add() {
    setBusy(true);
    setError(null);
    try {
      // The seed route picks the pool by gate and restaurant.
      await apiFetch(`/pools/${snap.poolId}/simulate-seat`, { method: 'POST' });
      useRobotStore.getState().triggerDance();
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!snap.canAddSimulatedPeers || snap.state !== 'OPEN' || snap.memberCount >= MAX_ORDERS) return null;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-center gap-2">
        <button type="button" disabled={busy} onClick={() => void add()} className="sg-press inline-flex min-h-[44px] items-center rounded-full border border-dashed border-[#FF5200] bg-[#FFF3ED] px-4 text-[11px] font-bold text-swiggy-orange-dark disabled:opacity-50">
          {busy ? 'Adding…' : '+1 Peer Join'}
        </button>
        <SimulatedBadge />
      </div>
      {error && <p role="alert" className="text-center text-xs text-red-700">{error}</p>}
    </div>
  );
}

function CoinTiers({ current }: { current: number }) {
  const tiers = [
    { label: `${MIN_ORDERS}–4 orders`, coins: COINS_TIER_SMALL },
    { label: `${BONUS_ORDERS}–${MAX_ORDERS} orders`, coins: COINS_TIER_LARGE },
  ];
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <p className="text-xs font-bold text-[var(--text-primary)]">Coin reward tier</p>
        <SimulatedBadge />
      </div>
      <div className="grid grid-cols-2 gap-2">
        {tiers.map((t) => {
          const on = current === t.coins;
          return (
            <div key={t.coins} className={`sg-num rounded-xl border px-3 py-2 text-center transition-colors ${on ? 'sg-pill-pop border-[#0F7A55] bg-[#E8F7F0]' : 'border-[#E9E9EB] bg-white'}`}>
              <p className="text-[11px] text-[#686B78]">{t.label}</p>
              <p className={`text-sm font-extrabold ${on ? 'text-[#0F7A55]' : 'text-[var(--text-primary)]'}`}>🪙 {t.coins} coins</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The fallback is chosen at join time; the API has no change-fallback route, so this is a read-only segmented display. */
function FallbackStrip({ value }: { value: 'SOLO' | 'CANCEL' }) {
  const opts: ['SOLO' | 'CANCEL', string][] = [['SOLO', 'Go solo'], ['CANCEL', 'Cancel free']];
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold text-[var(--text-primary)]">If the pool falls short</p>
      <div role="radiogroup" aria-label="Fallback choice, set when you joined" className="grid grid-cols-2 gap-1 rounded-xl bg-[#F7F7F8] p-1">
        {opts.map(([k, label]) => (
          <span key={k} role="radio" aria-checked={value === k} className={`flex min-h-[44px] items-center justify-center rounded-lg text-center text-xs font-bold transition-all duration-200 ${value === k ? 'sg-pill-pop bg-white text-swiggy-orange-dark [box-shadow:0_0_0_2px_#FF5200]' : 'text-[#686B78]'}`}>{label}</span>
        ))}
      </div>
      <p className="mt-1 text-[10px] text-[#686B78]">Chosen when you joined</p>
    </div>
  );
}

function Notice({ tone, title, children }: { tone: 'green' | 'amber' | 'red' | 'plain'; title: string; children?: ReactNode }) {
  const style = { green: 'border-[#0F7A55]/30 bg-[#E8F7F0]', amber: 'border-[#FF5200]/40 bg-[#FFF3ED]', red: 'border-red-200 bg-red-50', plain: 'border-[#E9E9EB] bg-white' }[tone];
  return (
    <div role="status" className={`sg-stagger-1 space-y-2 rounded-2xl border p-4 [box-shadow:var(--sg-shadow-card)] ${style}`}>
      <h2 className="font-extrabold text-[var(--text-primary)]">{title}</h2>
      {children}
    </div>
  );
}

interface ViewProps {
  snap: PoolSnapshot;
  receivedAt: number;
  label: RememberedPool | null;
  refresh: () => Promise<void>;
  onDone: () => void;
}

/** Keyed by pool + member state, so errors and price prompts reset on every transition. */
function PoolView({ snap, receivedAt, label, refresh, onDone, onUnorderable }: ViewProps & { onUnorderable: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [price, setPrice] = useState<PriceChange | null>(null);
  const seconds = useSecondsLeft(snap.timeLeftSec, receivedAt);
  const totalRef = useRef(Math.max(seconds, 1));
  if (seconds > totalRef.current) totalRef.current = seconds;
  const joinedToast = useJoinToast(snap.memberCount);
  const { state, myMemberState: mine } = snap;

  // at zero, ask the server what happened (the scheduler may take a second or two)
  const expired = seconds === 0 && (state === 'OPEN' || state === 'PAYING');
  useEffect(() => {
    if (!expired) return;
    const t = setInterval(() => void refresh(), 2000);
    return () => clearInterval(t);
  }, [expired, refresh]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setPrice(null);
      await refresh();
    } catch (e) {
      if (e instanceof ApiClientError && e.is('PRICE_CHANGED')) setPrice(e.body as PriceChange);
      else if (e instanceof ApiClientError && UNORDERABLE.has(e.code)) onUnorderable(e.message);
      else {
        setError(errorMessage(e));
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  /** /pay and /solo share the confirmation and price-change contract. */
  const confirm = (kind: 'pay' | 'solo') =>
    act(() => apiFetch<PayResult | SoloResult>(`/members/${snap.myMemberId}/${kind}`, {
      method: 'POST',
      idempotencyKey: true,
      body: price ? { acceptPriceChange: true, expectedPaise: price.newPaise } : {},
    }));

  const leave = () => act(async () => {
    await apiFetch(`/pools/${snap.poolId}/leave`, { method: 'POST' });
    onDone();
  });
  const decline = () => act(() => apiFetch(`/members/${snap.myMemberId}/decline`, { method: 'POST', idempotencyKey: true }));

  const priceBox = price && (
    <div role="alert" className="sg-anim-pop overflow-hidden rounded-2xl border border-[#FF5200]/40 bg-white [box-shadow:var(--sg-shadow-card)]">
      <div className="flex items-center gap-2 bg-swiggy-orange-dark px-3 py-2 text-white">
        <span aria-hidden="true">⚠️</span>
        <p className="text-sm font-extrabold">Price updated by the restaurant</p>
      </div>
      <div className="grid grid-cols-2 divide-x divide-stone-100 p-3 text-center">
        <div><p className="text-[11px] text-[#686B78]">Old price</p><p className="sg-num text-lg font-bold text-[#686B78] line-through">{formatInr(price.oldPaise)}</p></div>
        <div><p className="text-[11px] text-[#686B78]">Updated price</p><p className="sg-num text-lg font-extrabold text-[var(--text-primary)]">{formatInr(price.newPaise)}</p></div>
      </div>
    </div>
  );
  const errorBox = error && <p role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-red-800 [box-shadow:var(--sg-shadow-card)]">{error}</p>;
  const restaurantCount = snap.poolRestaurants?.length ?? 0;
  const header = <p className="text-sm font-medium text-[#686B78]">{[label?.itemName, snap.restaurantName, restaurantCount > 1 ? `${restaurantCount} restaurants` : null].filter(Boolean).join(' · ')}</p>;

  /* ----- outcomes decided by my own membership ----- */
  if (mine === 'CANCELLED') {
    return (
      <Notice tone="plain" title="Your spot is cancelled">
        {header}
        <p className="text-sm">Zero charge. Any payment hold has been released.</p>
        <SimulatedBadge />
        <Link href="/ask" onClick={onDone} className={primary}>Find something else</Link>
      </Notice>
    );
  }
  if (mine === 'SOLO_OFFERED') {
    return (
      <div className="space-y-3">
        <Notice tone="amber" title="The pool did not fill">
          {header}
          <p className="text-sm">Fewer than {MIN_ORDERS} orders joined, so no pool discount applies. Your solo price:</p>
          <p className="sg-num text-3xl font-extrabold text-[var(--text-primary)]">{formatInr(price?.newPaise ?? snap.mySoloPaise)}</p>
          <SimulatedBadge />
        </Notice>
        {priceBox}
        {errorBox}
        <SwiggyButton type="button" size="touch" disabled={busy} onClick={() => void confirm('solo')} className="w-full !rounded-xl">{price ? 'Accept Updated Price & Confirm' : 'Confirm Solo Order'}</SwiggyButton>
        <SwiggyButton type="button" variant="secondary" size="touch" disabled={busy} onClick={() => void decline()} className="w-full !rounded-xl">Free Cancel</SwiggyButton>
      </div>
    );
  }
  if (state === 'UNFILLED' && mine === 'PAID') {
    return (
      <Notice tone="green" title="Solo order confirmed">
        {header}
        <p className="text-sm">Order total: {formatInr(snap.myQuotedPaise)}.</p>
        <SimulatedBadge />
        <Link href="/ask" onClick={onDone} className={secondary}>Back to Ask</Link>
      </Notice>
    );
  }
  if (mine === 'DELIVERED' || state === 'CLOSED') {
    return (
      <Notice tone="green" title="Drop complete 🎉">
        {header}
        <p className="text-sm">{snap.memberCount} {snap.memberCount === 1 ? 'student joined' : 'students joined'} this pool.</p>
        <PodGrid count={snap.memberCount} />
        <Link href="/wallet" onClick={onDone} className={primary}>See my coins</Link>
        <Link href="/ask" onClick={onDone} className={secondary}>Order again</Link>
      </Notice>
    );
  }

  /* ----- live pool ----- */
  const locked = state === 'LOCKED' || state === 'OUT_FOR_DELIVERY' || state === 'ARRIVED';
  const urgent = state === 'OPEN' && snap.neededForMin > 0 && (snap.noticeMessage !== null || seconds <= 300);
  const paying = state === 'PAYING';
  const timed = state === 'OPEN' || paying;

  return (
    <div className="space-y-3">
      {joinedToast && (
        <p role="status" className="sg-anim-toast fixed inset-x-4 top-4 z-toast mx-auto max-w-sm rounded-2xl bg-[#282C3F] p-3 text-center text-sm font-semibold text-white shadow-sw-float">
          🎉 Another hostel student just joined your drop!
        </p>
      )}
      {header}
      {urgent && (
        <p role="alert" className="sg-anim-pop sg-num flex min-h-[44px] items-center justify-center rounded-2xl border border-[#FF5200]/30 bg-[#FFF3ED] p-3 text-center text-sm font-bold text-swiggy-orange-dark [box-shadow:var(--sg-shadow-card)]">
          {snap.noticeMessage ?? `${snap.neededForMin} more needed`} before lock!
        </p>
      )}

      {/* Live Drop Radar hero */}
      <div className="sg-card sg-stagger-1 space-y-4 p-5">
        <div className="flex justify-center"><StatusBadge locked={locked} count={snap.memberCount} needed={snap.neededForMin} /></div>
        {timed && <CountdownRing seconds={seconds} total={totalRef.current} label={paying ? 'Payment closes in' : 'Pool locks in'} urgent={seconds <= 60} />}
        {locked && (
          <div className="sg-anim-pop mx-auto flex h-36 w-36 flex-col items-center justify-center rounded-full bg-[#E8F7F0] text-center ring-4 ring-[#0F7A55]/30">
            <span className="text-3xl" aria-hidden="true">🔒</span>
            <span className="text-sm font-extrabold text-[#0F7A55]">{state === 'ARRIVED' ? 'Arrived' : state === 'OUT_FOR_DELIVERY' ? 'On the way' : 'Pool locked'}</span>
          </div>
        )}
        <PodGrid count={snap.memberCount} />
        <div className="h-1.5 overflow-hidden rounded-full bg-[#F7F7F8]" role="presentation"><div className="h-full w-full origin-left rounded-full bg-[#0F7A55] transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none" style={{ transform: `scaleX(${Math.min(1, snap.memberCount / MAX_ORDERS)})` }} /></div>
        <DemoJoin snap={snap} refresh={refresh} />
        <CoinTiers current={snap.coinPreview.current} />
        <FallbackStrip value={snap.myFallback} />
      </div>

      {locked && (
        <div className="sg-stagger-2 space-y-2 rounded-2xl border border-[#0F7A55]/30 bg-[#E8F7F0] p-4 [box-shadow:var(--sg-shadow-card)]">
          <p className="sg-num text-sm">Order confirmed at <strong>{formatInr(snap.myQuotedPaise)}</strong>. <SimulatedBadge /></p>
          <Link href="/drop" className="sw-btn sg-press w-full !bg-[#0F7A55]">Track Gate Drop &amp; OTP</Link>
        </div>
      )}

      {/* PAYING: instant checkout */}
      {paying && mine === 'AWAITING_PAYMENT' && (
        <div className="sg-stagger-2 space-y-3 rounded-2xl bg-[#0F7A55] p-4 text-white shadow-sw-float">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-white/80">Instant checkout · 3-minute pay window</p>
              <p className="text-3xl font-extrabold tabular-nums">{formatInr(price?.newPaise ?? snap.myQuotedPaise)}</p>
            </div>
            <span className="rounded-full bg-white/20 px-3 py-1 text-sm font-bold tabular-nums">⏱ {mmss(seconds)}</span>
          </div>
          <SimulatedBadge className="!border-white/40 !bg-white/90" />
          {priceBox}
          {errorBox}
          <button type="button" disabled={busy || seconds === 0} onClick={() => void confirm('pay')} className="sg-press min-h-[48px] w-full rounded-xl bg-white px-4 py-3 text-sm font-extrabold text-[#0F7A55] disabled:opacity-60">
            {busy ? 'Checking price and stock…' : price ? 'Accept Updated Price & Pay' : `Confirm & Pay ${formatInr(snap.myQuotedPaise)}`}
          </button>
          {price && (
            <button type="button" disabled={busy} onClick={() => void decline()} className="sg-press min-h-[44px] w-full rounded-xl border border-white/60 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60">Cancel Free</button>
          )}
        </div>
      )}
      {paying && mine === 'PAID' && (
        <Notice tone="green" title="Payment confirmed">
          <p className="text-sm">Waiting for the others to pay. <SimulatedBadge /></p>
        </Notice>
      )}
      {!(paying && mine === 'AWAITING_PAYMENT') && errorBox}

      <dl className="sg-card sg-stagger-3 space-y-2 p-4 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-[#686B78]">Delivery savings</dt>
          <dd className="sg-num text-right font-semibold">{snap.mySoloPaise > snap.myQuotedPaise ? formatInr(Math.min(DELIVERY_DISCOUNT_PAISE, snap.mySoloPaise - snap.myQuotedPaise)) : 'Free delivery already (coins only)'} <SimulatedBadge /></dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-[#686B78]">Your price</dt>
          <dd className="sg-num text-right font-extrabold">{formatInr(snap.myQuotedPaise)}</dd>
        </div>
      </dl>

      {state === 'OPEN' && mine === 'JOINED' && (
        <SwiggyButton type="button" variant="secondary" size="touch" disabled={busy} onClick={() => void leave()} className="w-full !rounded-xl">Leave Pool</SwiggyButton>
      )}
    </div>
  );
}

/* ---------- Catalog pooling preview (display-only sample data) ---------- */
/** Display-text projections only. Catalog identifiers are never kept in state and never reach a join, create, seed or /pools/* call. */
interface ClusterRow { name: string; areas: string; venueCount: number; nearestKm: number | null; soloFromInr: number | null }
interface WindowRow { title: string; venue: string; meal: string; windowMin: number | null; exampleStudents: number | null; soloInr: number | null; pooledInr: number | null; saveInr: number | null }
interface PoolingPreviewData { clusters: ClusterRow[]; windows: WindowRow[] }

const asNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const asText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const lowest = (list: (number | null)[]): number | null => {
  const ok = list.filter((n): n is number => n !== null);
  return ok.length ? Math.min(...ok) : null;
};
const mealLabel = (s: string) => s.toLowerCase().split(/[\s_]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const rupees = (inr: number) => formatInr(inr * 100);

function projectPooling(data: CatalogPooling | null | undefined): PoolingPreviewData | null {
  const rawClusters = data?.restaurantClusters;
  const rawTemplates = data?.activePoolTemplates;
  const clusters: ClusterRow[] = (Array.isArray(rawClusters) ? rawClusters : []).map((c) => {
    const venues = Array.isArray(c?.venues) ? c.venues : [];
    const areas = Array.isArray(c?.corridorAreas) ? c.corridorAreas : [];
    return {
      name: asText(c?.clusterName),
      areas: areas.map(asText).filter(Boolean).slice(0, 4).join(' · '),
      venueCount: asNum(c?.venueCount) ?? venues.length,
      nearestKm: lowest(venues.map((v) => asNum(v?.distanceFromGateKm))),
      soloFromInr: lowest(venues.map((v) => asNum(v?.soloDeliveryFeeINR))),
    };
  }).filter((c) => c.name !== '');
  const windows: WindowRow[] = (Array.isArray(rawTemplates) ? rawTemplates : []).map((p) => {
    const secs = asNum(p?.windowSeconds);
    return {
      title: asText(p?.label),
      venue: asText(p?.venueName),
      meal: mealLabel(asText(p?.mealTime)),
      windowMin: secs !== null && secs > 0 ? Math.round(secs / 60) : null,
      exampleStudents: asNum(p?.exampleJoinedStudents),
      soloInr: asNum(p?.soloDeliveryFeeINR),
      pooledInr: asNum(p?.pooledDeliveryFeePerStudentINR),
      saveInr: asNum(p?.deliverySavingsPerStudentINR),
    };
  }).filter((w) => w.title !== '');
  return clusters.length > 0 || windows.length > 0 ? { clusters, windows } : null;
}

const PREVIEW_WINDOWS = 2;

function PoolingPreview({ data }: { data: PoolingPreviewData }) {
  const [showAll, setShowAll] = useState(false);
  const windows = showAll ? data.windows : data.windows.slice(0, PREVIEW_WINDOWS);
  return (
    <section aria-labelledby="pooling-preview-title" className="sg-card sg-stagger-3 space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id="pooling-preview-title" className="text-sm font-extrabold text-[var(--text-primary)]">Campus clusters &amp; pool windows</h2>
        </div>
        <SimulatedBadge />
      </div>

      {data.clusters.length > 0 && (
        <div>
          <h3 className="text-[11px] font-bold uppercase tracking-wide text-[#686B78]">Restaurant clusters</h3>
          <ul className="divide-y divide-[#E9E9EB]">
            {data.clusters.map((c, i) => (
              <li key={i} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[var(--text-primary)]">{c.name}</p>
                  {c.areas && <p className="truncate text-xs text-[#686B78]">{c.areas}</p>}
                </div>
                <p className="sg-num shrink-0 text-right text-xs text-[#686B78]">
                  <span className="block font-semibold text-[var(--text-primary)]">{c.venueCount} {c.venueCount === 1 ? 'venue' : 'venues'}</span>
                  {c.nearestKm !== null && <span className="block">from ~{c.nearestKm} km</span>}
                  {c.soloFromInr !== null && <span className="block">solo fee from {rupees(c.soloFromInr)}</span>}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {data.windows.length > 0 && (
        <div>
          <h3 className="text-[11px] font-bold uppercase tracking-wide text-[#686B78]">Pool windows</h3>
          <ul id="pooling-preview-windows" className="divide-y divide-[#E9E9EB]">
            {windows.map((w, i) => (
              <li key={i} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[var(--text-primary)]">{w.title}</p>
                  <p className="truncate text-xs text-[#686B78]">{[w.venue, w.meal, w.windowMin !== null ? `${w.windowMin}-min window` : ''].filter(Boolean).join(' · ')}</p>
                  {w.exampleStudents !== null && <p className="sg-num text-[11px] text-[#686B78]">Example with {w.exampleStudents} students</p>}
                </div>
                {w.pooledInr !== null && (
                  <p className="sg-num shrink-0 text-right text-xs text-[#686B78]">
                    <span className="block text-sm font-extrabold text-[#0F7A55]">{rupees(w.pooledInr)} each</span>
                    {w.soloInr !== null && <span className="block">{rupees(w.soloInr)} solo</span>}
                    {w.saveInr !== null && <span className="block">save {rupees(w.saveInr)}</span>}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {data.windows.length > PREVIEW_WINDOWS && (
            <SwiggyButton type="button" variant="ghost" size="compact" aria-expanded={showAll} aria-controls="pooling-preview-windows" onClick={() => setShowAll((v) => !v)} className="mt-1 -ml-3">
              {showAll ? 'Show fewer' : `Show all ${data.windows.length} windows`}
            </SwiggyButton>
          )}
        </div>
      )}
    </section>
  );
}

export default function PoolPage() {
  const [poolId, setPoolId] = useState<string | null>(null);
  const [initial, setInitial] = useState<PoolSnapshot | null>(null);
  const [initialAt, setInitialAt] = useState(0);
  const [label, setLabel] = useState<RememberedPool | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unorderable, setUnorderable] = useState<string | null>(null);
  const feed = usePoolEvents(poolId);
  const [preview, setPreview] = useState<PoolingPreviewData | null>(null);

  // Sample cluster and pool-window info. Loaded once; any failure or empty result is silent and the pool UI is unaffected.
  useEffect(() => {
    let cancelled = false;
    fetchCatalogPooling()
      .then((data) => { if (!cancelled) setPreview(projectPooling(data)); })
      .catch(() => { /* silent fallback: no preview */ });
    return () => { cancelled = true; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { pool: active } = await apiFetch<{ pool: PoolSnapshot | null }>('/pools/active');
      const { pool: latest } = active ? { pool: null } : await apiFetch<{ pool: PoolSnapshot | null }>('/pools/latest');
      const pool = active ?? latest;
      const remembered = recallPool();
      const id = pool?.poolId ?? remembered?.poolId ?? null;
      const known = remembered && remembered.poolId === id ? remembered : null;
      if (pool) rememberPool(known ?? { poolId: pool.poolId });
      setLabel(known);
      setInitial(pool);
      setInitialAt(Date.now());
      setPoolId(id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const reload = () => void load();
    window.addEventListener(POOL_CHANGED_EVENT, reload);
    return () => window.removeEventListener(POOL_CHANGED_EVENT, reload);
  }, [load]);

  const done = useCallback(() => {
    forgetPool();
    setPoolId(null);
    setInitial(null);
  }, []);
  useEffect(() => { if (feed.missing) done(); }, [feed.missing, done]);

  const snap = feed.snapshot ?? (initial && initial.poolId === poolId ? initial : null);
  useScreenContext('pool', snap
    ? `Live Pool at ${snap.restaurantName}, state ${snap.state}, ${snap.memberCount} members, my fallback ${snap.myFallback}`
    : loading ? 'Live Pool (loading)' : 'Live Pool: no active pool',
    snap ? { id: 'pool', label: 'Check my pool status', prompt: 'Pool status' } : undefined);

  return (
    <section className="space-y-3 pt-4">
      <div className="flex items-center justify-between">
        <h1 className="sg-heading text-2xl">Hostel Pool</h1>
        {snap && (
          <span className={`sg-num inline-flex items-center gap-1 text-[11px] font-bold ${feed.connection === 'live' ? 'text-[#0F7A55]' : 'text-[#686B78]'}`}>
            {feed.connection === 'live' && <span className="h-1.5 w-1.5 rounded-full bg-[#0F7A55]" />}
            {feed.connection === 'live' ? 'LIVE' : feed.connection === 'polling' ? 'Reconnecting, refreshing every few seconds' : 'Connecting…'}
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-red-800 [box-shadow:var(--sg-shadow-card)]">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className="sg-press inline-flex min-h-[44px] items-center font-semibold underline">Try again</button>
        </div>
      )}
      {(loading || (poolId && !snap)) && !error && <div role="status" aria-label="Loading your pool" className="sg-shimmer h-72 rounded-2xl" />}

      {unorderable ? (
        <Notice tone="red" title="This order can no longer be made">
          <p className="text-sm">{unorderable} Your spot was cancelled and nothing was charged.</p>
          <Link href="/ask" onClick={done} className={primary}>Pick something else</Link>
        </Notice>
      ) : snap ? (
        <PoolView
          key={`${snap.poolId}:${snap.myMemberState}`}
          snap={snap}
          receivedAt={feed.snapshot ? feed.receivedAt : initialAt}
          label={label}
          refresh={feed.refresh}
          onDone={done}
          onUnorderable={setUnorderable}
        />
      ) : !loading && !poolId && !error ? (
        <div className="sg-card sg-stagger-1 space-y-2 p-6 text-center"><span aria-hidden="true" className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FFF3ED] text-xl">🍱</span>
          <h2 className="font-extrabold">No active pool</h2>
          <p className="text-sm text-[#686B78]">Start or join a dinner pool from Ask.</p>
          <Link href="/ask" className={primary}>Go to Ask</Link>
        </div>
      ) : null}

      {preview && <PoolingPreview data={preview} />}
    </section>
  );
}
