'use client';
import { useScreenContext } from '@/components/AssistantPageContext';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_ORDERS } from '@pocketloop/shared';
import { AttributionBadge } from '@/components/AttributionBadge';
import { ConsentBanner } from '@/components/ConsentBanner';
import { DishThumbnail } from '@/components/DishThumbnail';
import { JoinPoolSheet } from '@/components/JoinPoolSheet';
import { useMe } from '@/components/MeProvider';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { ApiClientError, apiFetch, errorMessage, formatInr, rupeesToPaise } from '@/lib/api';
import { getVisual } from '@/lib/dishVisuals';
import type { AgentOption, AgentSearchRequest, AgentSearchResponse, BudgetDto, Diet } from '@/lib/types';

/** [label, query, representative dish id for the round icon] */
const CRAVINGS = [
  ['Under ₹130', 'Dinner under Rs 130', 'itm_g1_001'],
  ['Pure Veg', 'Veg dinner', 'itm_hb_002'],
  ['South Indian', 'South Indian', 'itm_g1_003'],
  ['Rolls & Wraps', 'Rolls and wraps', 'itm_no_001'],
  ['Biryani', 'Biryani', 'itm_bb_001'],
  ['Quick Bites', 'Quick bites', 'itm_g1_005'],
] as const;
const CLARIFY_REPLIES = ['Veg under Rs 150', 'Chicken under Rs 250', 'Anything under Rs 120'] as const;
const DIETS: ReadonlyArray<readonly [Diet, string]> = [['ANY', 'Any'], ['VEG', 'Veg'], ['NON_VEG', 'Non-Veg']];
const MAX_CAP_PAISE = 100_000; // Rs 1,000 cart limit

function VegMark({ veg }: { veg: boolean }) {
  const color = veg ? 'border-[#0F8A65] text-[#0F8A65]' : 'border-[#E43B4F] text-[#E43B4F]';
  return (
    <span role="img" aria-label={veg ? 'Vegetarian' : 'Non-vegetarian'} title={veg ? 'Veg' : 'Non-veg'} className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] bg-white ${color}`}>
      <span className="h-2 w-2 rounded-full bg-current" />
    </span>
  );
}

function DishCard({ option: o, overByPaise, onJoin, index = 0 }: { option: AgentOption; overByPaise?: number; onJoin?: () => void; index?: number }) {
  const v = getVisual(o.menuItemId || o.restaurantId);
  const saving = o.soloTotalPaise - o.pooledTotalPaise;
  return (
    <li className="animate-fade-slide flex gap-3 rounded-2xl bg-white p-3.5 pb-6 shadow-sw-card" style={{ animationDelay: `${Math.min(index, 6) * 60}ms` }}>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <VegMark veg={o.veg} />
          {v.isBestseller && <span className="text-[11px] font-extrabold text-[#FC8019]">★ Bestseller</span>}
        </div>
        <h3 className="text-base font-bold leading-snug text-swiggy-ink">{o.name}</h3>
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-swiggy-muted">
          <span className="truncate">{o.restaurantName}</span>
          <span className="inline-flex items-center rounded bg-swiggy-green px-1.5 py-0.5 text-[10px] font-bold text-white">★ {v.rating} · {v.prepTime}</span>
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
          {!o.freeDeliveryMember && saving > 0 ? (
            <>
              <s className="text-sm text-swiggy-muted">{formatInr(o.soloTotalPaise)}</s>
              <strong className="text-lg font-extrabold text-swiggy-ink">{formatInr(o.pooledTotalPaise)}</strong>
              <span className="rounded bg-[#F2FBF7] px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-[#1BA672]">Save {formatInr(saving)}</span>
            </>
          ) : (
            <>
              <strong className="text-lg font-extrabold text-swiggy-ink">{formatInr(o.pooledTotalPaise)}</strong>
              <span className="rounded bg-[#F2FBF7] px-1.5 py-0.5 text-[10px] font-bold text-[#1BA672]">Free delivery already applies · coins only</span>
            </>
          )}
        </div>
        {overByPaise !== undefined && (
          <p className="inline-block rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-bold text-[#E43B4F]">+{formatInr(overByPaise)} over your cap</p>
        )}
        {o.openPool && (
          <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[#1BA672]">
            <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-pulse-ring rounded-full bg-[#1BA672]" /><span className="relative inline-flex h-2 w-2 rounded-full bg-[#1BA672]" /></span>
            {o.openPool.memberCount}/{MAX_ORDERS} in drop · locks at {MAX_ORDERS}
          </p>
        )}
        <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-swiggy-muted">
          <span>🪙 +{o.coinTierSmall} coins (3–4 orders) · +{o.coinTierLarge} (5+)</span>
          <SimulatedBadge />
        </p>
      </div>
      <div className="relative h-28 w-28 shrink-0">
        <DishThumbnail id={o.menuItemId || o.restaurantId} name={o.name} size={112} />
        {onJoin && (
          <button
            type="button"
            onClick={onJoin}
            aria-label={`Add ${o.name}`}
            className="sw-tap absolute -bottom-3 left-1/2 -translate-x-1/2 rounded-xl border border-black/10 bg-white px-6 py-1.5 text-xs font-extrabold uppercase tracking-wide text-[#1BA672] shadow-md hover:bg-[#F2FBF7]"
          >
            ADD
          </button>
        )}
      </div>
    </li>
  );
}

function SkeletonCard() {
  return (
    <li className="flex gap-3 rounded-2xl bg-white p-3.5 pb-6 shadow-sw-card" aria-hidden="true">
      <div className="flex-1 space-y-2.5">
        <div className="h-4 w-4 rounded-[3px] animate-shimmer" />
        <div className="h-4 w-3/4 rounded animate-shimmer" />
        <div className="h-3 w-1/2 rounded animate-shimmer" />
        <div className="h-5 w-2/3 rounded animate-shimmer" />
        <div className="h-3 w-1/3 rounded animate-shimmer" />
      </div>
      <div className="h-28 w-28 shrink-0 rounded-2xl animate-shimmer" />
    </li>
  );
}

export default function AskPage() {
  const { me, loading: meLoading } = useMe();
  const [budget, setBudget] = useState<BudgetDto | null>(null);
  const [prompt, setPrompt] = useState('');
  const [diet, setDiet] = useState<Diet>('ANY');
  const [cap, setCap] = useState('');
  const [result, setResult] = useState<AgentSearchResponse | null>(null);
  const [lastRequest, setLastRequest] = useState<AgentSearchRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closedMsg, setClosedMsg] = useState<string | null>(null);
  const [joining, setJoining] = useState<AgentOption | null>(null);
  const quickSearchStarted = useRef(false);
  const closeSheet = useCallback(() => setJoining(null), []);

  useEffect(() => {
    apiFetch<BudgetDto>('/budget').then(setBudget, () => setBudget(null)); // the pill is best-effort
  }, []);

  const capPaise = cap.trim() ? rupeesToPaise(cap) : null;
  const capInvalid = cap.trim() !== '' && (capPaise === null || capPaise < 100 || capPaise > MAX_CAP_PAISE);
  const needsConsent = !meLoading && !(me && me.verified && me.poolConsent && me.gate);

  useScreenContext('ask', [
    'Food search',
    result ? `results: ${result.options.slice(0, 5).map((o) => `${o.name} at ${o.restaurantName} Rs ${o.pooledTotalPaise / 100}`).join('; ')}` : '',
    diet !== 'ANY' ? `diet ${diet}` : '',
  ].filter(Boolean).join(', '), result?.options.length ? { id: 'ask', label: 'Show cheaper options', prompt: 'Show cheaper options' } : undefined);

  async function search(req: AgentSearchRequest) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setClosedMsg(null);
    setResult(null);
    setLastRequest(req);
    try {
      setResult(await apiFetch<AgentSearchResponse>('/agent/search', { method: 'POST', body: req }));
    } catch (e) {
      if (e instanceof ApiClientError && e.code === 'SOLO_CUTOFF_PASSED') setClosedMsg(errorMessage(e));
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  /** A new search from the prompt box or a craving pill, with the current diet and cap controls. */
  function ask(text: string) {
    const q = text.trim().slice(0, 300);
    if (!q || capInvalid) return;
    setPrompt(q);
    void search({ prompt: q, ...(diet !== 'ANY' ? { diet } : {}), ...(capPaise !== null ? { maxPricePaise: capPaise } : {}) });
  }

  useEffect(() => {
    if (quickSearchStarted.current) return;
    const quickQuery = new URLSearchParams(window.location.search).get('q');
    if (!quickQuery) return;
    quickSearchStarted.current = true;
    window.history.replaceState(window.history.state, '', '/ask');
    ask(quickQuery);
  }, [ask]);

  const submit = (e: FormEvent) => { e.preventDefault(); ask(prompt); };
  const nearest = result?.nearestOverBudgetOption ?? null;
  const showCap = result?.effectiveCapPaise ?? null;

  return (
    <section className="space-y-4 pt-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-swiggy-muted">Delivering to</p>
          <h1 className="truncate text-lg font-extrabold text-swiggy-ink">{me?.gate ?? 'Set your hostel gate'}</h1>
        </div>
        <AttributionBadge provider="swiggy" />
      </div>

      {/* Search bar */}
      <form onSubmit={submit} role="search" className="space-y-2.5">
        <div className="flex items-center gap-2 rounded-2xl border border-black/[0.06] bg-white p-1.5 pl-3 shadow-sw-card">
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" className="shrink-0 text-[#FC8019]"><circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          <label htmlFor="prompt" className="sr-only">Search for food</label>
          <input id="prompt" type="text" value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={300} placeholder={'Search "veg dinner under ₹130" or dishes...'} className="min-w-0 flex-1 bg-transparent py-2 text-sm text-swiggy-ink outline-none placeholder:text-swiggy-muted" />
          {prompt && (
            <button type="button" aria-label="Clear search" onClick={() => setPrompt('')} className="sw-tap flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-swiggy-canvas text-xs text-swiggy-muted">✕</button>
          )}
          <button type="submit" disabled={busy || !prompt.trim() || capInvalid} className="sw-tap shrink-0 rounded-xl bg-[#FC8019] px-4 py-2 text-sm font-extrabold text-white disabled:opacity-50">
            {busy ? '…' : 'Search'}
          </button>
        </div>

        {/* Craving carousel */}
        <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 py-1">
          {CRAVINGS.map(([label, query, dishId]) => (
            <button key={label} type="button" disabled={busy} onClick={() => ask(query)} className="sw-tap flex shrink-0 items-center gap-2 rounded-full border border-black/[0.06] bg-white py-1 pl-1 pr-3.5 text-xs font-bold text-swiggy-ink shadow-sw-card disabled:opacity-60">
              <DishThumbnail id={dishId} name="" size={30} className="!rounded-full" />
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Diet filter">
          {DIETS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={diet === value} onClick={() => setDiet(value)} className={`sw-tap rounded-full border px-3 py-1 text-xs font-semibold ${diet === value ? 'border-[#FC8019] bg-[#FC8019] text-white' : 'border-black/10 bg-white text-swiggy-ink'}`}>{label}</button>
          ))}
          <label className="ml-auto flex items-center gap-1 text-xs text-swiggy-muted">
            Max ₹
            <input value={cap} onChange={(e) => setCap(e.target.value)} inputMode="decimal" placeholder="auto" aria-invalid={capInvalid} className="w-16 rounded-lg border border-black/10 bg-white px-2 py-1 text-sm text-swiggy-ink" />
          </label>
        </div>
        {capInvalid && <p role="alert" className="text-xs text-[#E43B4F]">Enter a cap between ₹1 and ₹1,000.</p>}
      </form>

      {/* Campus Drop hero */}
      <div className="rounded-2xl bg-gradient-to-r from-[#FC8019] via-[#FF6E1A] to-[#E26D0E] p-4 text-white shadow-sw-card">
        <p className="text-[11px] font-bold uppercase tracking-wider text-white/80">PocketLoop</p>
        <p className="mt-0.5 text-base font-extrabold leading-snug">Hostel Campus Drop: Flat ₹10 Off Delivery + Up to 10 Dineout Coins</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Link href="/wallet" className="sw-tap inline-flex items-center gap-1 rounded-full bg-white/95 px-3 py-1.5 text-xs font-bold text-[#E26D0E]">
            {!budget ? 'Budget' : budget.hasBudget
              ? <>Budget Left <strong>{formatInr(budget.remainingPaise)}</strong> · Meal cap <strong>{formatInr(budget.suggestedMealCapPaise)}</strong></>
              : 'Set a weekly budget'}
            <span aria-hidden="true">›</span>
          </Link>
          <SimulatedBadge className="!border-white/40 !bg-white/20 !text-white" />
        </div>
      </div>

      {needsConsent && <ConsentBanner />}

      {busy && <p role="status" className="sr-only">Checking menus and pricing real carts…</p>}
      {busy && <ul className="space-y-3">{[0, 1, 2].map((i) => <SkeletonCard key={i} />)}</ul>}
      {error && <p role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-[#E43B4F] shadow-sw-card">{error}</p>}

      {closedMsg && (
        <div role="alert" className="animate-pop-in rounded-2xl bg-white p-5 text-center shadow-sw-card">
          <div className="text-3xl" aria-hidden="true">🌙</div>
          <p className="mt-1 text-base font-extrabold text-swiggy-ink">Kitchen closing soon</p>
          <p className="mt-1 text-sm text-swiggy-muted">{closedMsg} Pools need time to fill and still leave room for a solo order, so this one is closed.</p>
          <button type="button" onClick={() => { setClosedMsg(null); ask('Quick bites'); }} className="sw-tap mt-3 rounded-xl bg-[#FC8019] px-4 py-2 text-sm font-extrabold text-white">Try Quick Bites</button>
        </div>
      )}

      {result && (
        <div className="space-y-3" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <AttributionBadge provider="swiggy" />
            {showCap !== null && <span className="text-xs font-semibold text-swiggy-muted">Cap {formatInr(showCap)}</span>}
          </div>

          {result.status === 'CLARIFICATION_NEEDED' && lastRequest && (
            <div className="animate-pop-in space-y-3 rounded-2xl bg-white p-4 shadow-sw-card">
              <div className="flex gap-2.5">
                <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#FFF3E8] text-base">✨</span>
                <p className="pt-1 text-sm font-bold text-swiggy-ink">{result.clarificationQuestion}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {CLARIFY_REPLIES.map((r) => (
                  <button key={r} type="button" onClick={() => {
                    const next = `${lastRequest.prompt} ${r}`.slice(0, 300);
                    setPrompt(next);
                    void search({ ...lastRequest, prompt: next });
                  }} className="sw-tap rounded-full border border-[#FC8019]/40 bg-[#FFF3E8] px-3 py-1.5 text-xs font-bold text-[#E26D0E]">{r}</button>
                ))}
              </div>
              <p className="text-xs text-swiggy-muted">Or type your own answer in the search bar.</p>
            </div>
          )}

          {result.status === 'OK' && (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-swiggy-muted">{result.options.length} {result.options.length === 1 ? 'dish' : 'dishes'} for you</p>
              <ul className="space-y-4">
                {result.options.map((o, i) => <DishCard key={o.optionId} option={o} index={i} onJoin={() => setJoining(o)} />)}
              </ul>
            </>
          )}

          {result.status === 'OVER_BUDGET' && (
            <>
              <p role="alert" className="rounded-2xl bg-[#FFF8E6] p-3 text-sm font-semibold text-[#8A5A00] shadow-sw-card">
                Nothing fits {showCap === null ? 'your cap' : `your cap of ${formatInr(showCap)}`}. Here is the closest one.
              </p>
              {nearest && (
                <>
                  <ul><DishCard option={nearest} overByPaise={nearest.overByPaise} /></ul>
                  {lastRequest && (
                    <button type="button" onClick={() => { setCap(String(nearest.soloTotalPaise / 100)); void search({ ...lastRequest, maxPricePaise: nearest.soloTotalPaise }); }} className="sw-tap w-full rounded-xl bg-[#FC8019] px-4 py-3 text-sm font-extrabold text-white shadow-sw-card">
                      Raise cap to {formatInr(nearest.soloTotalPaise)} for this search
                    </button>
                  )}
                </>
              )}
            </>
          )}

          {result.status === 'NO_MATCH' && (
            <div className="animate-pop-in rounded-2xl bg-white p-5 text-center shadow-sw-card">
              <div className="text-3xl" aria-hidden="true">🍽️</div>
              <p className="mt-1 text-base font-extrabold text-swiggy-ink">Nothing to show right now</p>
              <p className="mt-1 text-sm text-swiggy-muted">No matching in-stock items, or the restaurant is closed or past its solo-fallback cutoff. Try another dish or diet filter.</p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {CRAVINGS.slice(0, 3).map(([label, query]) => (
                  <button key={label} type="button" onClick={() => ask(query)} className="sw-tap rounded-full border border-black/10 bg-white px-3 py-1.5 text-xs font-bold text-swiggy-ink">{label}</button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {joining && <JoinPoolSheet option={joining} needsConsent={needsConsent} onClose={closeSheet} />}
    </section>
  );
}
