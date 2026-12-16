'use client';
import { useScreenContext } from '@/components/AssistantPageContext';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useMe } from '@/components/MeProvider';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { DishThumbnail } from '@/components/DishThumbnail';
import { OPEN_POCKETLOOP_ASSISTANT_EVENT } from '@/components/GlobalAssistant';
import { apiFetch, errorMessage, formatInr } from '@/lib/api';
import type { ActiveDropResponse, AgentOption, AgentSearchResponse, BudgetDto, DropDto, PoolSnapshot, WalletDto } from '@/lib/types';
import { useRouter } from 'next/navigation';

type HomeData = {
  budget: BudgetDto | null;
  wallet: WalletDto | null;
  pool: PoolSnapshot | null;
  drop: DropDto | null;
  food: AgentOption[];
};
type ResourceErrors = Partial<Record<'budget' | 'wallet' | 'pool' | 'drop' | 'food', string>>;
const emptyData: HomeData = { budget: null, wallet: null, pool: null, drop: null, food: [] };

function FoodCard({ option }: { option: AgentOption }) {
  return (
    <Link href="/ask" className="group flex min-w-0 items-center gap-3 rounded-2xl border border-black/[0.04] bg-white p-3 shadow-sw-card transition hover:-translate-y-0.5 hover:shadow-sw-float">
      <DishThumbnail id={option.menuItemId || option.restaurantId} name={option.name} size={76} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-extrabold text-swiggy-ink">{option.name}</span>
        <span className="mt-0.5 block truncate text-xs text-swiggy-muted">{option.restaurantName}</span>
        <span className="mt-2 flex flex-wrap items-center gap-1.5">
          <strong className="text-sm text-swiggy-ink">{formatInr(option.pooledTotalPaise)}</strong>
          {option.veg && <span className="rounded-full bg-swiggy-green-soft px-2 py-0.5 text-[10px] font-bold text-swiggy-green">VEG</span>}
          {option.openPool && <span className="rounded-full bg-swiggy-orange-soft px-2 py-0.5 text-[10px] font-bold text-swiggy-orange-dark">Drop open</span>}
        </span>
      </span>
      <span aria-hidden="true" className="pr-1 text-lg text-swiggy-muted transition group-hover:translate-x-0.5">›</span>
    </Link>
  );
}

function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return <div role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-xs text-red-800"><p>{message}</p><button type="button" onClick={retry} className="mt-2 font-bold underline">Try again</button></div>;
}

function SectionHeading({ eyebrow, title, href, linkText }: { eyebrow: string; title: string; href?: string; linkText?: string }) {
  return <div className="flex items-end justify-between gap-3"><div><p className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange-dark">{eyebrow}</p><h2 className="mt-1 text-lg font-extrabold tracking-tight text-swiggy-ink md:text-xl">{title}</h2></div>{href && <Link href={href} className="shrink-0 text-xs font-bold text-swiggy-orange-dark hover:underline">{linkText ?? 'View all'} <span aria-hidden="true">→</span></Link>}</div>;
}

export default function Home() {
  const router = useRouter();
  const { me, loading: profileLoading } = useMe();
  const [data, setData] = useState<HomeData>(emptyData);
  const [errors, setErrors] = useState<ResourceErrors>({});
  const [loading, setLoading] = useState(true);
  const [foodLoading, setFoodLoading] = useState(true);

  useEffect(() => {
    if (profileLoading) return;
    if (!me || !me.verified || !me.poolConsent) router.replace('/onboard');
  }, [profileLoading, me, router]);

  const load = useCallback(async () => {
    if (!me?.id || !me.verified || !me.poolConsent) return;
    setLoading(true);
    setFoodLoading(true);
    setErrors({});
    const [budgetResult, walletResult, poolResult, dropResult] = await Promise.allSettled([
      apiFetch<BudgetDto>('/budget'),
      apiFetch<WalletDto>('/wallet'),
      apiFetch<{ pool: PoolSnapshot | null }>('/pools/active'),
      apiFetch<ActiveDropResponse>('/drops/active'),
    ]);
    const next: HomeData = { ...emptyData };
    const nextErrors: ResourceErrors = {};
    if (budgetResult.status === 'fulfilled') next.budget = budgetResult.value; else nextErrors.budget = errorMessage(budgetResult.reason);
    if (walletResult.status === 'fulfilled') next.wallet = walletResult.value; else nextErrors.wallet = errorMessage(walletResult.reason);
    if (poolResult.status === 'fulfilled') next.pool = poolResult.value.pool; else nextErrors.pool = errorMessage(poolResult.reason);
    if (dropResult.status === 'fulfilled') next.drop = dropResult.value.drop; else nextErrors.drop = errorMessage(dropResult.reason);

    // Show budget, coins and pool now; food ranking can take longer.
    setData({ ...next });
    setErrors({ ...nextErrors });
    setLoading(false);

    try {
      const cap = next.budget?.hasBudget ? next.budget.suggestedMealCapPaise : undefined;
      const found = await apiFetch<AgentSearchResponse>('/agent/search', {
        method: 'POST',
        body: { prompt: 'vegetarian dinner', diet: 'VEG', ...(cap ? { maxPricePaise: cap } : {}) },
      });
      next.food = found.options.slice(0, 3);
    } catch (error) { nextErrors.food = errorMessage(error); }
    setData({ ...next });
    setErrors({ ...nextErrors });
    setFoodLoading(false);
  }, [me?.id, me?.poolConsent, me?.verified]);

  useEffect(() => { if (me?.verified && me.poolConsent) void load(); }, [load, me?.verified, me?.poolConsent]);

  useScreenContext('home', `Home. Dishes shown: ${data.food.map((o) => `${o.name} at ${o.restaurantName} Rs ${o.pooledTotalPaise / 100}`).join('; ') || 'none'}`,
    { id: 'home', label: 'Find affordable veg food', prompt: 'Veg dinner under Rs 150' });

  if (profileLoading || !me?.verified || !me.poolConsent) {
    return <div className="mx-auto max-w-6xl space-y-4 py-5" role="status" aria-label="Loading your PocketLoop home"><div className="animate-shimmer h-40 rounded-3xl" /><div className="animate-shimmer h-36 rounded-3xl" /></div>;
  }

  const remaining = data.budget?.remainingPaise ?? 0;
  const budgetCap = data.budget?.amountPaise ?? 0;
  const spentPct = budgetCap > 0 ? Math.min(100, Math.round((data.budget!.spentPaise / budgetCap) * 100)) : 0;
  const openDrops = data.food.filter((o) => o.openPool && o.openPool.id !== data.pool?.poolId);
  const greeting = me.gate ? `Ready for your next meal, ${me.gate}?` : 'Ready for your next meal?';

  return (
    <div className="mx-auto max-w-6xl space-y-7 py-4">
      <section className="relative isolate overflow-hidden rounded-[1.5rem] bg-[#151923] px-5 py-5 text-white shadow-sw-float">
        <div aria-hidden="true" className="absolute -right-20 -top-28 -z-10 h-72 w-72 rounded-full bg-[#FC8019]/30 blur-3xl" />
        <div aria-hidden="true" className="absolute -bottom-32 right-1/3 -z-10 h-64 w-64 rounded-full bg-[#1BA672]/20 blur-3xl" />
        <div className="max-w-3xl">
          <p className="text-[11px] font-extrabold uppercase tracking-[.2em] text-[#FFC18D]">Good food. Smart spending. Better together.</p>
          <h1 className="mt-2 text-2xl font-black leading-tight tracking-tight">{greeting}</h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/70 md:text-base">Find something you’ll love, make your budget go further, or bring your hostel friends into the same drop.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_POCKETLOOP_ASSISTANT_EVENT))} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-swiggy-orange px-5 py-3 text-sm font-extrabold text-white shadow-lg transition hover:bg-swiggy-orange-dark focus-visible:outline-white">
              <span aria-hidden="true">✦</span> Ask PocketLoop
            </button>
            <Link href="/pool" className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-white/20 bg-white/10 px-5 py-3 text-sm font-bold text-white backdrop-blur transition hover:bg-white/15">Find a campus drop <span aria-hidden="true">→</span></Link>
          </div>
          <p className="mt-4 text-xs text-white/55">Your AI food companion is also one tap away in the Ask AI button.</p>
        </div>
      </section>

      <section aria-labelledby="discovery-title" className="space-y-4">
        <SectionHeading eyebrow="Start with a craving" title="What sounds good?" href="/ask" linkText="Explore food" />
        <div className="grid grid-cols-2 gap-3">
          {[
            ['Veg under ₹150', 'Find a filling vegetarian meal', '🥗', 'from-[#E8F6EE] to-[#F8FCF8]', 'Veg dinner under Rs 150'],
            ['South Indian', 'Idli, dosa and more', '🥞', 'from-[#FFF0E3] to-[#FFF9F2]', 'South Indian'],
            ['Quick bites', 'Something ready soon', '🥪', 'from-[#F1EDFF] to-[#FAF8FF]', 'Quick bites'],
            ['Browse nearby', 'See what’s open at your gate', '📍', 'from-[#E9F5FC] to-[#F7FBFE]', 'food near campus'],
          ].map(([title, sub, emoji, tint, query]) => (
            <Link key={title} href={`/ask?q=${encodeURIComponent(query ?? '')}`} className={`group rounded-2xl border border-black/[0.04] bg-gradient-to-br ${tint} p-4 transition hover:-translate-y-0.5 hover:shadow-sw-card`}>
              <span className="text-2xl" aria-hidden="true">{emoji}</span><span className="mt-3 block text-sm font-extrabold text-swiggy-ink">{title}</span><span className="mt-1 block text-xs leading-relaxed text-swiggy-muted">{sub}</span>
            </Link>
          ))}
        </div>
      </section>

      <div className="grid gap-7">
        <section aria-labelledby="food-title" className="space-y-4">
          <SectionHeading eyebrow="Picked from your campus menu" title="Good things to eat" href="/ask" linkText="See all food" />
          {foodLoading ? <div className="grid gap-3"><div className="animate-shimmer h-28 rounded-2xl" /><div className="animate-shimmer h-28 rounded-2xl" /></div> : errors.food ? <ErrorState message={errors.food} retry={() => void load()} /> : data.food.length ? <><div className="grid gap-3">{data.food.map((option) => <FoodCard key={`${option.restaurantId}:${option.menuItemId}`} option={option} />)}</div><p className="flex items-center gap-2 text-[11px] text-swiggy-muted">Prices from live backend search <SimulatedBadge /></p></> : <div className="rounded-2xl border border-dashed border-black/10 bg-white p-5"><p className="font-bold text-swiggy-ink">No matching dishes right now</p><p className="mt-1 text-sm text-swiggy-muted">Try another craving or check back in a little while.</p><Link href="/ask" className="mt-3 inline-block text-xs font-extrabold text-swiggy-orange-dark">Search all food →</Link></div>}
        </section>

        <section aria-labelledby="budget-title" className="space-y-4">
          <SectionHeading eyebrow="Your week at a glance" title="Food budget" href="/wallet" linkText="Open Pocket" />
          <div className="rounded-3xl bg-white p-5 shadow-sw-card md:p-6">
            {loading ? <div className="animate-shimmer h-28 rounded-xl" /> : errors.budget ? <ErrorState message={errors.budget} retry={() => void load()} /> : data.budget?.hasBudget ? <>
              <div className="flex items-end justify-between gap-3"><div><p className="text-xs font-semibold text-swiggy-muted">Left this week</p><p className="mt-1 text-3xl font-black tracking-tight text-swiggy-ink">{formatInr(remaining)}</p></div><span className="rounded-full bg-swiggy-bg px-3 py-1 text-xs font-bold text-swiggy-muted">{spentPct}% used</span></div>
              <div className="mt-4 h-3 overflow-hidden rounded-full bg-swiggy-bg" role="progressbar" aria-label="Weekly food budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={spentPct}><div className={`h-full rounded-full ${spentPct >= 90 ? 'bg-red-500' : 'bg-swiggy-green'}`} style={{ width: `${spentPct}%` }} /></div>
              <div className="mt-2 flex justify-between text-xs text-swiggy-muted"><span>Spent {formatInr(data.budget.spentPaise)}</span><span>Weekly cap {formatInr(data.budget.amountPaise)}</span></div>
              <p className="mt-4 rounded-xl bg-swiggy-green-soft p-3 text-xs leading-relaxed text-swiggy-ink">Suggested meal cap: <strong>{formatInr(data.budget.suggestedMealCapPaise)}</strong>. Based on tracked Swiggy Food/Instamart orders.</p>
            </> : <>
              <p className="text-sm font-extrabold text-swiggy-ink">Make your food budget work for you</p><p className="mt-1 text-sm leading-relaxed text-swiggy-muted">Set a weekly cap to see what’s left and get meal suggestions that fit.</p><Link href="/wallet" className="mt-4 inline-flex rounded-xl bg-swiggy-orange-soft px-4 py-2.5 text-xs font-extrabold text-swiggy-orange-dark">Set a weekly budget →</Link>
            </>}
          </div>
        </section>
      </div>

      <div className="grid gap-7">
        <section aria-labelledby="activity-title" className="space-y-4">
          <SectionHeading eyebrow="Around your campus" title="Your campus activity" href="/pool" linkText="Open Live Pool" />
          {loading ? <div className="animate-shimmer h-36 rounded-3xl" /> : <div className="grid gap-3">
            {errors.pool ? <div className="rounded-2xl bg-white p-4"><p className="text-xs font-extrabold text-swiggy-ink">Live Pool unavailable</p><ErrorState message={errors.pool} retry={() => void load()} /></div> : data.pool ? (
              <Link href="/pool" className="rounded-2xl bg-white p-5 shadow-sw-card transition hover:shadow-sw-float">
                <div className="flex items-center justify-between gap-2"><span className="text-xs font-extrabold uppercase tracking-wide text-swiggy-green">Live Pool · {data.pool.state}</span><SimulatedBadge /></div>
                <h3 className="mt-3 font-extrabold text-swiggy-ink">{data.pool.restaurantName}</h3>
                <p className="mt-1 text-sm text-swiggy-muted">{data.pool.memberCount}/6 students · {data.pool.neededForMin > 0 ? `${data.pool.neededForMin} more to reach the minimum` : 'Minimum reached'}</p>
                <p className="mt-3 text-xs font-bold text-swiggy-orange-dark">{Math.ceil(data.pool.timeLeftSec / 60)} min left · View pool →</p>
              </Link>
            ) : <div className="rounded-2xl border border-dashed border-black/10 bg-white p-5"><p className="text-xs font-extrabold uppercase tracking-wide text-swiggy-muted">No active pool yet</p><h3 className="mt-2 font-extrabold text-swiggy-ink">Your next meal can be a group order</h3><p className="mt-1 text-sm leading-relaxed text-swiggy-muted">Find a dish and see if a drop is open at your gate.</p><Link href="/ask" className="mt-3 inline-block text-xs font-extrabold text-swiggy-orange-dark">Find food to pool →</Link></div>}
            {errors.drop ? <div className="rounded-2xl bg-white p-4"><p className="text-xs font-extrabold text-swiggy-ink">Campus Drop unavailable</p><ErrorState message={errors.drop} retry={() => void load()} /></div> : data.drop ? (
              <Link href="/drop" className="rounded-2xl bg-[#151923] p-5 text-white shadow-sw-card">
                <div className="flex items-center justify-between gap-2"><span className="text-xs font-extrabold uppercase tracking-wide text-[#FFC18D]">Campus Drop · {data.drop.poolState}</span><SimulatedBadge className="!border-white/20 !bg-white/10 !text-white" /></div>
                <h3 className="mt-3 font-extrabold">{data.drop.restaurantName}</h3>
                <p className="mt-1 text-sm text-white/65">{data.drop.memberState === 'DELIVERED' ? `Delivered · ${data.drop.earnedCoins} coins earned` : data.drop.memberState === 'CANCELLED' ? 'Order marked missing · view refund and drop details' : 'Your drop is active. Follow its progress and pickup details.'}</p>
                <p className="mt-3 text-xs font-bold text-white">Track your drop →</p>
              </Link>
            ) : <div className="rounded-2xl border border-dashed border-black/10 bg-white p-5"><p className="text-xs font-extrabold uppercase tracking-wide text-swiggy-muted">Campus Drop</p><h3 className="mt-2 font-extrabold text-swiggy-ink">Good food travels better together</h3><p className="mt-1 text-sm leading-relaxed text-swiggy-muted">Join a gate drop from a food card when a pool is open.</p><Link href="/pool" className="mt-3 inline-block text-xs font-extrabold text-swiggy-orange-dark">Explore Live Pool →</Link></div>}
            {openDrops.map((option) => <Link key={option.openPool!.id} href="/pool" className="rounded-2xl border border-swiggy-green/10 bg-swiggy-green-soft p-5"><p className="text-xs font-extrabold uppercase tracking-wide text-swiggy-green">Open Campus Drop</p><h3 className="mt-2 font-extrabold text-swiggy-ink">{option.restaurantName}</h3><p className="mt-1 text-sm text-swiggy-muted">{option.openPool!.memberCount}/6 joined · discover this meal</p><span className="mt-3 inline-block text-xs font-bold text-swiggy-green">Explore drop →</span></Link>)}
          </div>}
        </section>

        <section aria-labelledby="rewards-title" className="space-y-4">
          <SectionHeading eyebrow="A little extra for ordering together" title="Coins & rewards" href="/wallet" linkText="View wallet" />
          <div className="rounded-3xl bg-gradient-to-br from-[#321C48] to-[#1D112A] p-5 text-white shadow-sw-card">
            {loading ? <div className="animate-shimmer h-24 rounded-xl" /> : errors.wallet ? <ErrorState message={errors.wallet} retry={() => void load()} /> : <>
              <div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-white/65">Available Dineout coins</span><SimulatedBadge className="!border-white/20 !bg-white/10 !text-white" /></div>
              <p className="mt-2 text-4xl font-black tracking-tight">{data.wallet?.availableCoins ?? 0}<span className="ml-2 text-base font-bold text-white/60">coins</span></p>
              <p className="mt-2 text-xs leading-relaxed text-white/65">Earn coins from qualifying campus drops. 1 coin = ₹1 at eligible Dineout bookings.</p>
              <Link href="/wallet" className="mt-4 inline-flex rounded-xl bg-white/10 px-4 py-2.5 text-xs font-extrabold text-white transition hover:bg-white/15">Explore your rewards →</Link>
            </>}
          </div>
          <Link href="/crew" className="flex items-center justify-between gap-3 rounded-2xl border border-black/[0.04] bg-white p-4 shadow-sw-card"><span><span className="block text-sm font-extrabold text-swiggy-ink">Make a Dineout plan</span><span className="mt-1 block text-xs text-swiggy-muted">Discover a table with your crew</span></span><span className="text-lg text-swiggy-orange">→</span></Link>
        </section>
      </div>

      <section className="rounded-2xl border border-black/[0.04] bg-white p-4 text-xs leading-relaxed text-swiggy-muted shadow-sw-card md:flex md:items-center md:justify-between md:gap-4"><p>Budget totals use tracked Swiggy Food/Instamart orders. External spending is not included.</p><Link href="/wallet" className="mt-2 inline-block font-bold text-swiggy-orange-dark md:mt-0">Manage your Pocket →</Link></section>
    </div>
  );
}
