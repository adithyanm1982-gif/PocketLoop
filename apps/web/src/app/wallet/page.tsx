'use client';
import { BudgetSplit } from '@/components/BudgetSplit';
import { useScreenContext } from '@/components/AssistantPageContext';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  COINS_TIER_LARGE, COINS_TIER_SMALL, COIN_EXPIRY_DAYS, LATE_AFTER_MIN, LATE_BONUS, MIN_BILL_PAISE, TABLE_CAP,
  formatIST, type CoinEntryKind,
} from '@pocketloop/shared';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { ExpiryPanel, SourceSplitBar, WalletHero, WeekendOutingCta, WeeklyCapMeter } from '@/components/wallet';
import { ShimmerSkeleton, SwiggyButton } from '@/components/swiggy-ui';
import { apiFetch, errorMessage, formatInr, rupeesToPaise } from '@/lib/api';
import type { BudgetDto, WalletDto, WalletEntry } from '@/lib/types';
import { fetchCatalogDeals } from '@/lib/catalog-api';

// Display-only projections: never retain catalog IDs or redemption eligibility.
type SampleTemplate = { title: string; total: string; split: string; notes: string };
type SampleOffer = { title: string; terms: string };
const displayText = (value: unknown, limit: number): string =>
  typeof value === 'string' ? value.trim().slice(0, limit) : '';
const displayRupees = (value: unknown): string =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000
    ? formatInr(Math.round(value * 100)) : '';

type View = 'all' | 'budget' | 'coins';
const VIEWS: { id: View; label: string }[] = [
  { id: 'all', label: 'All Overview' },
  { id: 'budget', label: 'Weekly Budget' },
  { id: 'coins', label: 'Weekend Coins' },
];

const PRESETS = [750, 1000, 1500] as const;
const MAX_PAISE = 10_000_000; // ₹1,00,000

const dayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' });
/** IST Monday "YYYY-MM-DD" -> "14 Dec – 20 Dec". Pure calendar arithmetic, no timezone drift. */
function weekLabel(weekStart: string): string {
  const start = new Date(`${weekStart}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return weekStart;
  return `${dayFmt.format(start)} – ${dayFmt.format(new Date(start.getTime() + 6 * 86_400_000))}`;
}

/** The API sends no reference key, so each entry is described by its kind. */
const KINDS: Record<CoinEntryKind, { label: string; chip: string; dot: string }> = {
  DROP: { label: 'Pool drop reward', chip: 'bg-[var(--sg-green-tint)] text-[var(--veg-green-ink)]', dot: 'bg-[var(--veg-green-ink)]' },
  LATE: { label: 'Late delivery bonus', chip: 'bg-swiggy-orange-soft text-swiggy-orange-dark', dot: 'bg-swiggy-orange' },
  RESERVED: { label: 'Held for a Drop Crew booking', chip: 'bg-dineout-gold/20 text-dineout-plum', dot: 'bg-[#8A5300]' },
  USED: { label: 'Spent at Dineout', chip: 'bg-dineout-plum text-dineout-gold', dot: 'bg-dineout-plum' },
  RELEASED: { label: 'Booking hold returned', chip: 'bg-swiggy-canvas text-swiggy-ink', dot: 'bg-swiggy-muted' },
  REVERSAL: { label: 'Reversed after an order refund', chip: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
  pod_purchase: { label: 'Essentials Pod', chip: 'bg-[var(--instamart-blue-tint)] text-[var(--instamart-blue)]', dot: 'bg-[var(--instamart-blue)]' },
};

const RULES = [
  `3–4 delivered orders in a pool: ${COINS_TIER_SMALL} coins`,
  `5 or more delivered orders: ${COINS_TIER_LARGE} coins`,
  `More than ${LATE_AFTER_MIN} min late: ${LATE_BONUS} bonus coins`,
  `Coins expire after ${COIN_EXPIRY_DAYS} days, and the earliest expiry is spent first`,
  `Up to ${TABLE_CAP} coins per Dineout table, on bills of ${formatInr(MIN_BILL_PAISE)} or more`,
  'No cash-out',
];

const card = 'sg-card p-5';
const alertBox = 'rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800';

/** Loads one endpoint with its own loading/error state, so one failing card never blanks the other. */
function useResource<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await apiFetch<T>(path));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, [path]);
  useEffect(() => { void load(); }, [load]);
  return { data, setData, busy, error, load };
}

function LoadState({ error, label, retry }: { error: string | null; label: string; retry: () => void }) {
  if (error) {
    return (
      <div role="alert" className={`mt-3 ${alertBox}`}>
        <p>{error}</p>
        <SwiggyButton variant="ghost" size="compact" type="button" onClick={retry} className="mt-1 min-h-[44px] !text-red-800 underline">Try again</SwiggyButton>
      </div>
    );
  }
  return (
    <div role="status" className="mt-3 space-y-2">
      <span className="sr-only">{label}</span>
      <ShimmerSkeleton variant="row" />
      <ShimmerSkeleton variant="line" />
      <ShimmerSkeleton variant="line" className="!h-14 !rounded-xl" />
    </div>
  );
}

function BudgetSection({ budget, error, retry, onSaved }: {
  budget: BudgetDto | null; error: string | null; retry: () => void; onSaved: (b: BudgetDto) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const paise = rupeesToPaise(amount);
  const valid = paise !== null && paise >= 100 && paise <= MAX_PAISE;
  const invalid = amount.trim() !== '' && !valid;
  const open = !!budget && (editing || !budget.hasBudget);

  const has = !!budget?.hasBudget;
  const pct = budget && budget.amountPaise > 0 ? Math.min(100, Math.round((budget.spentPaise / budget.amountPaise) * 100)) : 0;
  const over = has && budget!.spentPaise >= budget!.amountPaise;
  const warm = pct >= 80;

  function toggle() {
    if (!editing && budget?.hasBudget) setAmount(String(budget.amountPaise / 100));
    setSaved(false);
    setSaveError(null);
    setEditing(!editing);
  }

  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      onSaved(await apiFetch<BudgetDto>('/budget', { method: 'PUT', body: { amountPaise: paise } }));
      setSaved(true);
      setEditing(false);
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="budget-h" className={`sg-stagger-2 ${card}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 id="budget-h" className="text-base font-extrabold">Weekly Budget</h2>
          {budget && <p className="text-xs text-swiggy-muted">{weekLabel(budget.weekStart)}, Monday to Sunday (IST)</p>}
        </div>
        {has && (
          <SwiggyButton variant="ghost" size="compact" type="button" onClick={toggle} aria-expanded={open} aria-controls="budget-form" className="min-h-[44px] shrink-0 !text-[#FF5A00] hover:!text-[#FF6A00]">
            {editing ? 'Close' : 'Edit Weekly Cap'}
          </SwiggyButton>
        )}
      </div>

      {!budget ? <LoadState error={error} label="Loading your budget…" retry={retry} /> : (
        <>
          {error && <p role="alert" className={`mt-3 ${alertBox}`}>{error} Showing the last loaded figures.</p>}
          {has ? (
            <>
              <p className="mt-4 text-xs font-semibold text-swiggy-muted">Remaining</p>
              <p className="text-4xl font-extrabold tabular-nums tracking-tight">{formatInr(budget.remainingPaise)}</p>
              <div className="mt-3 h-3 overflow-hidden rounded-full bg-swiggy-canvas" role="progressbar" aria-label="Weekly budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <div className={`h-full rounded-full transition-[width] duration-700 motion-reduce:transition-none ${warm ? 'bg-[var(--swiggy-orange-ink)]' : 'bg-[var(--veg-green-ink)]'}`} style={{ width: `${pct}%` }} />
              </div>
              <div className="mt-2 flex justify-between text-xs tabular-nums">
                <span className="text-swiggy-muted">Spent <b className="text-swiggy-ink">{formatInr(budget.spentPaise)}</b></span>
                <span className="text-swiggy-muted">Weekly Cap <b className="text-swiggy-ink">{formatInr(budget.amountPaise)}</b></span>
              </div>
              <BudgetSplit budget={budget} />
              {over && !budget.overBudget && <p role="status" className="mt-2 text-xs font-bold text-swiggy-orange-dark">You have used up this week’s cap.</p>}
              <p className="mt-3 inline-flex rounded-full tabular-nums bg-swiggy-orange-soft px-3 py-1.5 text-xs font-bold text-swiggy-orange-dark">
                Suggested Per-Meal Cap: {formatInr(budget.suggestedMealCapPaise)}
              </p>
              <p className="mt-1.5 text-xs text-swiggy-muted">Your remaining budget split over the dinners left this week. Ask uses it when you don’t type a price.</p>
            </>
          ) : (
            <p className="mt-3 text-sm text-swiggy-muted">No cap set for this week. Set one to get a suggested per-meal cap.</p>
          )}

          {open && (
            <form id="budget-form" className="sg-anim-pop mt-4 rounded-xl bg-[var(--bg-surface-subtle)] p-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <label htmlFor="cap" className="block text-xs font-bold">Weekly cap in rupees</label>
              <div className="mt-2 flex gap-2">
                <input id="cap" inputMode="decimal" autoComplete="off" placeholder="1000" value={amount}
                  onChange={(e) => setAmount(e.target.value)} aria-invalid={invalid} aria-describedby={invalid ? 'cap-err' : undefined}
                  className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-base tabular-nums" />
                <SwiggyButton size="touch" type="submit" disabled={!valid || saving} className="!rounded-xl">{saving ? 'Saving…' : 'Save cap'}</SwiggyButton>
              </div>
              <div className="mt-2 flex gap-2">
                {PRESETS.map((p) => (
                  <SwiggyButton variant="ghost" size="compact" key={p} type="button" aria-pressed={paise === p * 100} onClick={() => setAmount(String(p))}
                    className={`min-h-[44px] !rounded-full border tabular-nums ${paise === p * 100 ? 'border-[#FF5A00] !bg-swiggy-orange-soft !text-[#FF5A00]' : 'border-stone-300 !bg-white'}`}>
                    {formatInr(p * 100)}
                  </SwiggyButton>
                ))}
              </div>
              {invalid && <p id="cap-err" role="alert" className="mt-2 text-xs text-red-700">Enter an amount from ₹1 to ₹1,00,000, with up to 2 decimals.</p>}
              {saveError && <p role="alert" className="mt-2 text-xs text-red-700">{saveError}</p>}
            </form>
          )}
          {saved && <p role="status" className="mt-2 text-xs font-bold text-[var(--veg-green-ink)]">Weekly cap saved.</p>}
          <p className="mt-3 border-t border-black/[0.06] pt-3 text-xs text-swiggy-muted">
            Spent counts this week’s orders. Cancelled and refunded orders are excluded.
          </p>
        </>
      )}
    </section>
  );
}

function LedgerRow({ e }: { e: WalletEntry }) {
  const kind = KINDS[e.kind];
  const credit = e.amount > 0;
  const expired = credit && e.expiresAt !== null && Date.parse(e.expiresAt) <= Date.now();
  return (
    <li className="relative pb-4 pl-5 last:pb-0">
      <span aria-hidden="true" className={`absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${kind.dot}`} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold">{kind.label}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-swiggy-muted">
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${kind.chip}`}>{e.kind}</span>
            {formatIST(e.createdAt)}
          </p>
          {e.expiresAt && (
            <p className={`text-xs ${expired ? 'font-bold text-red-700' : 'text-swiggy-muted'}`}>{expired ? 'Expired' : 'Expires'} {formatIST(e.expiresAt)}</p>
          )}
        </div>
        <p className={`text-lg font-extrabold tabular-nums ${credit ? 'text-[var(--veg-green-ink)]' : 'text-swiggy-ink'}`}>{credit ? '+' : ''}{e.amount}</p>
      </div>
    </li>
  );
}

function CoinsSection({ wallet, error, retry, onNoticeDismissed }: { wallet: WalletDto | null; error: string | null; retry: () => void; onNoticeDismissed: (id: string) => void }) {
  return (
    <section aria-labelledby="coins-h" className={`sg-stagger-3 ${card}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 id="coins-h" className="text-base font-extrabold">Weekend Dineout Coins</h2>
        <SimulatedBadge />
      </div>

      {!wallet ? <LoadState error={error} label="Loading your coins…" retry={retry} /> : (
        <>
          {error && <p role="alert" className={`mt-3 ${alertBox}`}>{error} Showing the last loaded coins.</p>}
          <div className="mt-3 space-y-3">
            <WalletHero wallet={wallet} />
            <WeekendOutingCta show={wallet.showWeekendOutingCta} />
            <ExpiryPanel expiring={wallet.expiringSoon} notices={wallet.expiryNotices} onDismissed={onNoticeDismissed} />
            <WeeklyCapMeter cap={wallet.weeklyCap} />
            <SourceSplitBar split={wallet.sourceSplit} />
          </div>

          {wallet.availableCoins < 0 && (
            <p role="alert" className={`mt-3 ${alertBox}`}>
              Redemptions are suspended. An order was refunded after its coins were spent, so your balance is negative until new coins cover it.
            </p>
          )}

          <Link href="/crew" className="sg-press sg-sheen mt-3 flex min-h-[44px] items-center justify-center rounded-xl bg-[#0F7A55] px-4 py-3 text-center text-sm font-extrabold text-white">
            Redeem with Drop Crew at Dineout →
          </Link>

          <div className="mt-5 flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-extrabold">Append-Only FIFO Coin Ledger</h3>
            <span className="shrink-0 text-[11px] text-swiggy-muted">Newest first</span>
          </div>

          {wallet.entries.length === 0 ? (
            <div className="mt-3 rounded-xl border border-dashed border-[var(--border-hairline)] p-5 text-center">
              <p className="font-bold">No coins yet</p>
              <p className="mt-1 text-sm text-swiggy-muted">Pool a weekday hostel dinner. Coins arrive after it is delivered.</p>
              <Link href="/ask" className="sw-btn sg-press mt-3 min-h-[44px] !bg-[#FF5A00] hover:!bg-[#FF6A00]">Find a dinner to pool</Link>
            </div>
          ) : (
            <ol className="ml-1.5 mt-3 border-l-2 border-[var(--border-default)]">
              {wallet.entries.map((e) => <LedgerRow key={e.id} e={e} />)}
            </ol>
          )}

          <details className="mt-4 border-t border-black/[0.06] pt-3">
            <summary className="cursor-pointer text-sm font-bold">How weekend coins work</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-swiggy-muted">
              {RULES.map((r) => <li key={r}>{r}</li>)}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}

export default function WalletPage() {
  const [view, setView] = useState<View>('all');
  const [sampleTemplates, setSampleTemplates] = useState<SampleTemplate[]>([]);
  const [sampleOffers, setSampleOffers] = useState<SampleOffer[]>([]);
  useEffect(() => {
    let cancelled = false;
    void fetchCatalogDeals({ section: 'all' }).then((deals) => {
      if (cancelled) return;
      const templates = (Array.isArray(deals.weeklyBudgetTemplates) ? deals.weeklyBudgetTemplates : []).slice(0, 3).map((t) => ({
        title: displayText(t.name, 72),
        total: displayRupees(t.weeklyBudgetINR),
        split: [
          displayRupees(t.allocation?.foodOrdersINR) && `Food ${displayRupees(t.allocation?.foodOrdersINR)}`,
          displayRupees(t.allocation?.bakeryAndDessertOnlyINR) && `Bakery & dessert ${displayRupees(t.allocation?.bakeryAndDessertOnlyINR)}`,
        ].filter(Boolean).join(' · '),
        notes: displayText(t.projectionNotes, 180),
      })).filter((t) => t.title);
      const offers = (Array.isArray(deals.coupons) ? deals.coupons : []).slice(0, 3).map((c) => ({
        title: displayText(c.title, 72), terms: displayText(c.termsShort, 140),
      })).filter((c) => c.title);
      setSampleTemplates(templates);
      setSampleOffers(offers);
    }).catch(() => { /* Optional samples stay hidden when unavailable. */ });
    return () => { cancelled = true; };
  }, []);
  const budget = useResource<BudgetDto>('/budget');
  const wallet = useResource<WalletDto>('/wallet');
  const busy = budget.busy || wallet.busy;

  const b = budget.data;
  const w = wallet.data;
  useScreenContext('wallet', [
    'Pocket',
    b?.hasBudget ? `weekly budget Rs ${b.amountPaise / 100}, spent Rs ${b.spentPaise / 100}, remaining Rs ${b.remainingPaise / 100}` : '',
    w ? `coins available ${w.availableCoins}, reserved ${w.reservedCoins}, expiring soon ${w.expiringSoonCoins}` : '',
  ].filter(Boolean).join(', '), b?.hasBudget
    ? { id: 'budget', label: `Rs ${b.remainingPaise / 100} left this week. Review budget?`, prompt: 'What is my budget?' }
    : w ? { id: 'coins', label: `You have ${w.availableCoins} coins`, prompt: 'Check my coin balance' } : undefined);

  return (
    <div className="space-y-3 pt-4">
      <header className="sg-card sg-stagger-1 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-sm font-extrabold tracking-[0.12em]">SWIGGY POCKET · CAMPUS</h1>
          <SimulatedBadge />
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <p className="rounded-full bg-[var(--sg-green-tint)] px-3 py-1 text-xs font-bold tabular-nums text-[var(--veg-green-ink)]">1 Coin = ₹1 at Dineout</p>
          <SwiggyButton variant="ghost" size="compact" type="button" disabled={busy} onClick={() => { void budget.load(); void wallet.load(); }} className="min-h-[44px] !text-[#FF5A00] hover:!text-[#FF6A00]">
            {busy ? 'Refreshing…' : 'Refresh'}
          </SwiggyButton>
        </div>
        <div role="group" aria-label="Show" className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-surface-subtle)] p-1">
          {VIEWS.map((v) => (
            <SwiggyButton variant="ghost" size="compact" key={v.id} type="button" aria-pressed={view === v.id} onClick={() => setView(v.id)}
              className={`min-h-[44px] !px-1 !text-[11px] ${view === v.id ? 'sg-pill-pop !bg-[#FF5A00] !text-white hover:!bg-[#FF6A00]' : '!text-[var(--text-muted)]'}`}>
              {v.label}
            </SwiggyButton>
          ))}
        </div>
      </header>

      {/* Hidden rather than unmounted, so a half-typed cap survives switching tabs. */}
      <div hidden={view === 'coins'}>
        <BudgetSection budget={budget.data} error={budget.error} retry={() => void budget.load()} onSaved={budget.setData} />
      </div>
      <div hidden={view === 'budget'}>
        <CoinsSection wallet={wallet.data} error={wallet.error} retry={() => void wallet.load()} onNoticeDismissed={(id) => wallet.setData((w) => (w ? { ...w, expiryNotices: w.expiryNotices.filter((n) => n.id !== id) } : w))} />
      </div>
      {(sampleTemplates.length > 0 || sampleOffers.length > 0) && (
        <aside aria-label="Catalog samples" className="min-w-0 space-y-5 px-4 py-3">
          <p className="text-xs text-swiggy-muted">For inspiration only — not live redemptions or guaranteed discounts.</p>
          {sampleTemplates.length > 0 && (
            <section aria-labelledby="sample-budgets-h">
              <h2 id="sample-budgets-h" className="text-sm font-extrabold">Sample budget templates</h2>
              <ul className="mt-2 divide-y divide-black/10">
                {sampleTemplates.map((t, index) => (
                  <li key={index} className="min-w-0 space-y-1 py-3 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-sm font-bold">{t.title}</h3>
                      {t.total && <span className="text-sm font-bold tabular-nums">{t.total} / week</span>}
                    </div>
                    {t.split && <p className="text-xs tabular-nums text-swiggy-ink">{t.split}</p>}
                    {t.notes && <p className="text-xs text-swiggy-muted">{t.notes}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {sampleOffers.length > 0 && (
            <section aria-labelledby="sample-offers-h">
              <h2 id="sample-offers-h" className="text-sm font-extrabold">Sample campus offers</h2>
              <ul className="mt-2 flex flex-wrap gap-2">
                {sampleOffers.map((offer, index) => (
                  <li key={index} className="min-w-0 max-w-full rounded-xl bg-swiggy-orange-soft px-3 py-2 [overflow-wrap:anywhere]">
                    <p className="text-xs font-bold text-[#FF5A00]">{offer.title}</p>
                    {offer.terms && <p className="mt-1 text-xs text-swiggy-ink">{offer.terms}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      )}
    </div>
  );
}
