'use client';
import { useScreenContext } from '@/components/AssistantPageContext';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { COINS_TIER_LARGE, COINS_TIER_SMALL, DELIVERY_DISCOUNT_PAISE, MAX_ORDERS, MIN_ORDERS } from '@pocketloop/shared';
import { useMe } from '@/components/MeProvider';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { ApiClientError, apiFetch, errorMessage, formatInr } from '@/lib/api';
import { POOL_CHANGED_EVENT, forgetPool, recallPool, rememberPool, type RememberedPool } from '@/lib/poolMemory';
import type { PayResult, PoolSnapshot, PriceChange, SoloResult } from '@/lib/types';
import { usePoolEvents } from '@/lib/usePoolEvents';

const BONUS_ORDERS = 5;
const primary = 'sw-btn sw-tap w-full';
const secondary = 'sw-btn-ghost sw-tap w-full';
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
        <circle cx="60" cy="60" r={r} fill="none" stroke="#F0F0F5" strokeWidth="9" />
        <circle
          cx="60" cy="60" r={r} fill="none" strokeWidth="9" strokeLinecap="round"
          stroke={urgent ? '#E43B4F' : '#FC8019'}
          strokeDasharray={c} strokeDashoffset={c * (1 - frac)}
          style={{ transition: 'stroke-dashoffset 500ms linear, stroke 300ms' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-swiggy-muted">{label}</span>
        <span className={`text-3xl font-extrabold tabular-nums ${urgent ? 'text-[#E43B4F]' : 'text-swiggy-ink'}`}>{mmss(seconds)}</span>
      </div>
    </div>
  );
}

function StatusBadge({ locked, count, needed }: { locked: boolean; count: number; needed: number }) {
  const green = locked || count >= MAX_ORDERS;
  const text = green ? `LOCKED · ${count}/${MAX_ORDERS} FULL` : needed > 0 ? `OPEN · ${needed} NEEDED TO LOCK` : `OPEN · ${count}/${MAX_ORDERS} SEATS`;
  const color = green ? '#1BA672' : '#FC8019';
  return (
    <span className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-extrabold tracking-wide" style={{ background: green ? '#F2FBF7' : '#FFF3E8', color }}>
      <span className="relative flex h-2 w-2">
        <span className="absolute inset-0 rounded-full animate-pulse-ring" style={{ background: color }} />
        <span className="relative h-2 w-2 rounded-full" style={{ background: color }} />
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
              <span key={`f${i}`} aria-hidden="true" className="animate-pop-in aspect-square w-full rounded-full bg-gradient-to-br from-swiggy-orange to-swiggy-green p-[3px] shadow-sw-card">
                <span className="flex h-full w-full items-center justify-center rounded-full bg-white">
                  <svg viewBox="0 0 24 24" className="h-1/2 w-1/2" fill={i === 0 ? '#FC8019' : '#1BA672'}>
                    <circle cx="12" cy="8" r="4" /><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7z" />
                  </svg>
                </span>
              </span>
            ) : (
              <span key={`o${i}`} aria-hidden="true" className="flex aspect-square w-full items-center justify-center rounded-full border-2 border-dashed border-stone-300 text-xs font-bold text-stone-400 motion-safe:animate-pulse">+</span>
            )}
            <span className={`whitespace-nowrap text-[10px] font-semibold ${filled ? 'text-swiggy-ink' : 'text-swiggy-muted'}`}>{!filled ? `Seat ${i + 1}` : i === 0 ? 'You' : `Peer #${i + 1}`}</span>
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
  const me = useMe().me;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function add() {
    setBusy(true);
    setError(null);
    try {
      // The seed route picks the pool by gate and restaurant.
      await apiFetch('/admin/seed/students', { method: 'POST', body: { gate: me?.gate ?? 'Main Gate', restaurantId: snap.restaurantId, count: 1, pay: true } });
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (process.env.NODE_ENV === 'production' || snap.state !== 'OPEN' || snap.memberCount >= MAX_ORDERS) return null;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-center gap-2">
        <button type="button" disabled={busy} onClick={() => void add()} className="sw-tap rounded-full border border-dashed border-swiggy-orange bg-swiggy-orange-soft px-3 py-1 text-[11px] font-bold text-swiggy-orange-dark disabled:opacity-50">
          {busy ? 'Adding…' : 'Demo: +1 Peer Join'}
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
        <p className="text-xs font-bold text-swiggy-ink">Coin reward tier</p>
        <SimulatedBadge />
      </div>
      <div className="grid grid-cols-2 gap-2">
        {tiers.map((t) => {
          const on = current === t.coins;
          return (
            <div key={t.coins} className={`rounded-xl border px-3 py-2 text-center transition-colors ${on ? 'border-swiggy-green bg-swiggy-green-soft' : 'border-stone-200 bg-white'}`}>
              <p className="text-[11px] text-swiggy-muted">{t.label}</p>
              <p className={`text-sm font-extrabold ${on ? 'text-swiggy-green' : 'text-swiggy-ink'}`}>🪙 {t.coins} coins</p>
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
      <p className="mb-1.5 text-xs font-bold text-swiggy-ink">If the pool falls short</p>
      <div role="radiogroup" aria-label="Fallback choice, set when you joined" className="grid grid-cols-2 rounded-xl bg-swiggy-canvas p-1">
        {opts.map(([k, label]) => (
          <span key={k} role="radio" aria-checked={value === k} className={`rounded-lg py-1.5 text-center text-xs font-bold transition-all ${value === k ? 'bg-white text-swiggy-ink shadow-sw-card' : 'text-swiggy-muted'}`}>{label}</span>
        ))}
      </div>
      <p className="mt-1 text-[10px] text-swiggy-muted">Chosen when you joined</p>
    </div>
  );
}

function Notice({ tone, title, children }: { tone: 'green' | 'amber' | 'red' | 'plain'; title: string; children?: ReactNode }) {
  const style = { green: 'border-swiggy-green/30 bg-swiggy-green-soft', amber: 'border-swiggy-orange/40 bg-swiggy-orange-soft', red: 'border-red-200 bg-red-50', plain: 'border-stone-200 bg-white' }[tone];
  return (
    <div role="status" className={`animate-fade-slide space-y-2 rounded-2xl border p-4 shadow-sw-card ${style}`}>
      <h2 className="font-extrabold text-swiggy-ink">{title}</h2>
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
    <div role="alert" className="animate-pop-in overflow-hidden rounded-2xl border border-swiggy-orange/40 bg-white shadow-sw-card">
      <div className="flex items-center gap-2 bg-swiggy-orange px-3 py-2 text-white">
        <span aria-hidden="true">⚠️</span>
        <p className="text-sm font-extrabold">Price updated by the restaurant</p>
      </div>
      <div className="grid grid-cols-2 divide-x divide-stone-100 p-3 text-center">
        <div><p className="text-[11px] text-swiggy-muted">Old price</p><p className="text-lg font-bold text-swiggy-muted line-through">{formatInr(price.oldPaise)}</p></div>
        <div><p className="text-[11px] text-swiggy-muted">Updated price</p><p className="text-lg font-extrabold text-swiggy-ink">{formatInr(price.newPaise)}</p></div>
      </div>
    </div>
  );
  const errorBox = error && <p role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-red-800 shadow-sw-card">{error}</p>;
  const header = <p className="text-sm font-medium text-swiggy-muted">{[label?.itemName, snap.restaurantName].filter(Boolean).join(' · ')}</p>;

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
          <p className="text-3xl font-extrabold text-swiggy-ink">{formatInr(price?.newPaise ?? snap.mySoloPaise)}</p>
          <SimulatedBadge />
        </Notice>
        {priceBox}
        {errorBox}
        <button type="button" disabled={busy} onClick={() => void confirm('solo')} className={primary}>{price ? 'Accept Updated Price & Confirm' : 'Confirm Solo Order'}</button>
        <button type="button" disabled={busy} onClick={() => void decline()} className={secondary}>Free Cancel</button>
      </div>
    );
  }
  if (state === 'UNFILLED' && mine === 'PAID') {
    return (
      <Notice tone="green" title="Solo order confirmed">
        {header}
        <p className="text-sm">Total {formatInr(snap.myQuotedPaise)}. No real order was placed.</p>
        <SimulatedBadge />
        <Link href="/ask" onClick={onDone} className={secondary}>Back to Ask</Link>
      </Notice>
    );
  }
  if (mine === 'DELIVERED' || state === 'CLOSED') {
    return (
      <Notice tone="green" title="Drop complete 🎉">
        {header}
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
        <p role="status" className="animate-fade-slide fixed inset-x-4 top-4 z-50 mx-auto max-w-sm rounded-2xl bg-swiggy-ink p-3 text-center text-sm font-semibold text-white shadow-sw-float">
          🎉 Another hostel student just joined your drop!
        </p>
      )}
      {header}
      {urgent && (
        <p role="alert" className="animate-fade-slide rounded-2xl bg-swiggy-orange-soft p-3 text-center text-sm font-bold text-swiggy-orange-dark shadow-sw-card">
          {snap.noticeMessage ?? `${snap.neededForMin} more needed`} before lock!
        </p>
      )}

      {/* Live Drop Radar hero */}
      <div className="space-y-4 rounded-2xl bg-white p-5 shadow-sw-card">
        <div className="flex justify-center"><StatusBadge locked={locked} count={snap.memberCount} needed={snap.neededForMin} /></div>
        {timed && <CountdownRing seconds={seconds} total={totalRef.current} label={paying ? 'Payment closes in' : 'Pool locks in'} urgent={seconds <= 60} />}
        {locked && (
          <div className="animate-pop-in mx-auto flex h-36 w-36 flex-col items-center justify-center rounded-full bg-swiggy-green-soft text-center ring-4 ring-swiggy-green/30">
            <span className="text-3xl" aria-hidden="true">🔒</span>
            <span className="text-sm font-extrabold text-swiggy-green">{state === 'ARRIVED' ? 'Arrived' : state === 'OUT_FOR_DELIVERY' ? 'On the way' : 'Pool locked'}</span>
          </div>
        )}
        <PodGrid count={snap.memberCount} />
        <DemoJoin snap={snap} refresh={refresh} />
        <CoinTiers current={snap.coinPreview.current} />
        <FallbackStrip value={snap.myFallback} />
      </div>

      {locked && (
        <div className="animate-fade-slide space-y-2 rounded-2xl border border-swiggy-green/30 bg-swiggy-green-soft p-4 shadow-sw-card">
          <p className="text-sm">Order confirmed at <strong>{formatInr(snap.myQuotedPaise)}</strong>. <SimulatedBadge /></p>
          <Link href="/drop" className="sw-btn sw-tap w-full !bg-swiggy-green">Track Gate Drop &amp; OTP</Link>
        </div>
      )}

      {/* PAYING: instant checkout */}
      {paying && mine === 'AWAITING_PAYMENT' && (
        <div className="animate-fade-slide space-y-3 rounded-2xl bg-swiggy-green p-4 text-white shadow-sw-float">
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
          <button type="button" disabled={busy || seconds === 0} onClick={() => void confirm('pay')} className="sw-tap w-full rounded-xl bg-white px-4 py-3 text-sm font-extrabold text-swiggy-green active:scale-[.98] disabled:opacity-60">
            {busy ? 'Checking price and stock…' : price ? 'Accept Updated Price & Pay' : `Confirm & Pay ${formatInr(snap.myQuotedPaise)}`}
          </button>
          {price && (
            <button type="button" disabled={busy} onClick={() => void decline()} className="sw-tap w-full rounded-xl border border-white/60 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60">Cancel Free</button>
          )}
        </div>
      )}
      {paying && mine === 'PAID' && (
        <Notice tone="green" title="Payment confirmed">
          <p className="text-sm">Waiting for the others to pay. <SimulatedBadge /></p>
        </Notice>
      )}
      {!(paying && mine === 'AWAITING_PAYMENT') && errorBox}

      <dl className="space-y-2 rounded-2xl bg-white p-4 text-sm shadow-sw-card">
        <div className="flex justify-between gap-3">
          <dt className="text-swiggy-muted">Delivery savings</dt>
          <dd className="text-right font-semibold">{snap.mySoloPaise > snap.myQuotedPaise ? formatInr(Math.min(DELIVERY_DISCOUNT_PAISE, snap.mySoloPaise - snap.myQuotedPaise)) : 'Free delivery already (coins only)'} <SimulatedBadge /></dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-swiggy-muted">Your price</dt>
          <dd className="text-right font-extrabold">{formatInr(snap.myQuotedPaise)}</dd>
        </div>
      </dl>

      {state === 'OPEN' && mine === 'JOINED' && (
        <button type="button" disabled={busy} onClick={() => void leave()} className={secondary}>Leave Pool</button>
      )}
    </div>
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { pool } = await apiFetch<{ pool: PoolSnapshot | null }>('/pools/active');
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
        <h1 className="text-2xl font-extrabold">Hostel Pool</h1>
        {snap && (
          <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${feed.connection === 'live' ? 'text-swiggy-green' : 'text-swiggy-muted'}`}>
            {feed.connection === 'live' && <span className="h-1.5 w-1.5 rounded-full bg-swiggy-green" />}
            {feed.connection === 'live' ? 'LIVE' : feed.connection === 'polling' ? 'Reconnecting, refreshing every few seconds' : 'Connecting…'}
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-red-800 shadow-sw-card">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className="font-semibold underline">Try again</button>
        </div>
      )}
      {(loading || (poolId && !snap)) && !error && <div role="status" aria-label="Loading your pool" className="animate-shimmer h-72 rounded-2xl" />}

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
        <div className="space-y-2 rounded-2xl bg-white p-6 text-center shadow-sw-card">
          <h2 className="font-extrabold">No active pool</h2>
          <p className="text-sm text-swiggy-muted">Start or join a dinner pool from Ask.</p>
          <Link href="/ask" className={primary}>Go to Ask</Link>
        </div>
      ) : null}
    </section>
  );
}
