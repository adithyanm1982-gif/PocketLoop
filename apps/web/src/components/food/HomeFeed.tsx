'use client';
import Link from 'next/link';
import { useEffect, useState, type PointerEvent } from 'react';
import { MAX_ORDERS } from '@pocketloop/shared';
import { EssentialsCatalog } from '@/components/pod';
import { useMe } from '@/components/MeProvider';
import { Icon } from '@/components/Icon';
import { apiFetch } from '@/lib/api';
import type { BudgetCombo, CatalogVenue } from '@/lib/catalog-api';
import type { PoolSnapshot } from '@/lib/types';
import { Photo } from './Photo';

const CRAVINGS = ['Chicken Dum Biryani', 'Masala Dosa', 'Idli Sambar', 'Chicken Shawarma Roll', 'Margherita Pizza', 'Chicken Burger', 'Chocolate Brownie', 'Cold Coffee', 'Gobi Manchurian', 'Chicken Mandi Full', 'Veg Noodles', 'Samosa Chaat'];
const FILTERS = ['All', 'Under ₹130', 'Pure Veg', 'South Indian', 'Biryani', 'Cakes', 'Pizza', 'Coffee'];
const ask = (q: string) => `/ask?q=${encodeURIComponent(q)}`;

function tilt(e: PointerEvent<HTMLElement>) {
  if (e.pointerType !== 'mouse') return;
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--rx', `${((r.top + r.height / 2 - e.clientY) / r.height) * 9}deg`);
  el.style.setProperty('--ry', `${((e.clientX - r.left - r.width / 2) / r.width) * 9}deg`);
}
function untilt(e: PointerEvent<HTMLElement>) {
  e.currentTarget.style.removeProperty('--rx');
  e.currentTarget.style.removeProperty('--ry');
}
const tiltProps = { onPointerMove: tilt, onPointerLeave: untilt };

/** One seat per pool member around a shared plate. */
function RoundTable({ taken }: { taken: number }) {
  return (
    <div role="img" aria-label={`${taken} of ${MAX_ORDERS} seats taken in the live pool`} className="relative mx-auto aspect-square w-full max-w-[320px]">
      <div className="absolute inset-[13%] rounded-full border-[10px] border-white bg-peach-200 shadow-sw-float" />
      <div className="pl-spin-slow absolute inset-[21%]">
        <Photo name="South Indian Meals" className="h-full w-full rounded-full" />
      </div>
      {Array.from({ length: MAX_ORDERS }, (_, i) => {
        const angle = (i / MAX_ORDERS) * 2 * Math.PI - Math.PI / 2;
        const filled = i < taken;
        return (
          <span key={`${i}-${filled}`} style={{ left: `${50 + 42 * Math.cos(angle)}%`, top: `${50 + 42 * Math.sin(angle)}%`, animationDelay: `${i * 90}ms` }}
            className={`pl-pop absolute -ml-6 -mt-6 grid h-12 w-12 place-items-center rounded-full border-4 border-white shadow-card ${filled ? 'bg-gradient-to-br from-peach-400 to-mango text-cocoa' : 'bg-peach-50 text-peach-500'}`}>
            <Icon name={filled ? 'pool' : 'plus'} />
          </span>
        );
      })}
    </div>
  );
}

function Heading({ title, note }: { title: string; note?: string }) {
  return (
    <div className="mb-4 mt-10 flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-2xl font-extrabold md:text-3xl">{title}</h2>
      {note && <span className="text-sm font-bold text-cocoa-soft">{note}</span>}
    </div>
  );
}

function VegMark({ veg }: { veg: boolean }) {
  return (
    <span role="img" aria-label={veg ? 'Vegetarian' : 'Non-vegetarian'} className={`grid h-4 w-4 shrink-0 place-items-center rounded border-2 ${veg ? 'border-[var(--veg-green)]' : 'border-[var(--nonveg-red)]'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${veg ? 'bg-[var(--veg-green)]' : 'bg-[var(--nonveg-red)]'}`} />
    </span>
  );
}

export function HomeFeed({ venues, combos }: { venues: CatalogVenue[]; combos: BudgetCombo[] }) {
  const { me } = useMe();
  const [mode, setMode] = useState<'Meals' | 'Essentials'>('Meals');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('All');
  const [limit, setLimit] = useState(24);
  const [pool, setPool] = useState<PoolSnapshot | null>(null);

  useEffect(() => {
    apiFetch<{ pool: PoolSnapshot | null }>('/pools/active', { skipAuthRedirect: true }).then((r) => setPool(r.pool), () => setPool(null));
  }, []);

  const term = q.trim().toLowerCase();
  const dishes = venues
    .flatMap((v) => v.menu.map((m) => ({ ...m, venue: v })))
    .filter((d) => {
      const text = `${d.name} ${d.category} ${d.venue.name} ${d.venue.cuisines.join(' ')}`.toLowerCase();
      if (!d.inStock || !text.includes(term)) return false;
      if (filter === 'All') return true;
      if (filter === 'Under ₹130') return d.priceINR < 130;
      if (filter === 'Pure Veg') return d.isVeg;
      if (filter === 'Cakes') return /cake|pastry|brownie/.test(text);
      return text.includes(filter.toLowerCase());
    })
    .sort((a, b) => Number(b.isBestseller) - Number(a.isBestseller));
  const places = venues.filter((v) => dishes.some((d) => d.venueId === v.venueId));

  return (
    <div className="py-4">
      <div role="group" aria-label="Shop type" className="relative grid w-72 grid-cols-2 rounded-full border border-peach-200 bg-white p-1 shadow-card">
        <span aria-hidden="true" className={`absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-gradient-to-r from-peach-400 to-mango shadow-glow transition-transform duration-500 [transition-timing-function:var(--ease-spring)] ${mode === 'Essentials' ? 'translate-x-full' : ''}`} />
        {(['Meals', 'Essentials'] as const).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className="relative min-h-[44px] rounded-full text-sm font-extrabold">{m}</button>
        ))}
      </div>

      {mode === 'Essentials' ? <div className="mt-5"><EssentialsCatalog /></div> : (
        <>
          <section className="relative mt-5 grid items-center gap-8 overflow-hidden rounded-[36px] bg-gradient-to-br from-peach-100 via-white to-[#FFEFC9] p-6 md:grid-cols-2 md:p-10">
            <div>
              <h1 className="text-4xl font-extrabold leading-[1.05] md:text-6xl">Pull up a chair.<br />Split the delivery.</h1>
              <p className="mt-4 max-w-md text-base font-medium text-cocoa-soft">
                Pool with hostel students at {me?.gate ?? 'Main Gate'} for a flat ₹10 off delivery and up to 10 Dineout Coins.
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Link href={pool ? '/pool' : '/ask'} className="sw-btn pl-shine">{pool ? 'Join the live pool' : 'Find a pool'}</Link>
                <Link href="/wallet" className="sw-btn-ghost">Set weekly budget</Link>
              </div>
              <p className="mt-4 text-xs font-semibold text-cocoa-soft">Simulated prototype. No real orders or money.</p>
            </div>
            <div>
              <RoundTable taken={Math.min(pool?.memberCount ?? 0, MAX_ORDERS)} />
              <p className="mt-2 flex items-center justify-center gap-2 text-center text-sm font-extrabold">
                {pool && <span className="relative flex h-2.5 w-2.5"><span className="animate-pulse-ring absolute inset-0 rounded-full bg-peach-500" /><span className="relative h-2.5 w-2.5 rounded-full bg-peach-500" /></span>}
                {pool ? `${pool.restaurantName}: ${pool.memberCount} of ${MAX_ORDERS} seats taken` : 'No pool open yet. Start tonight’s gate drop.'}
              </p>
            </div>
          </section>

          <Heading title="Follow your cravings" />
          <div className="no-scrollbar -mx-4 flex gap-5 overflow-x-auto px-4 py-4">
            {CRAVINGS.map((c) => (
              <button key={c} type="button" onClick={() => setQ(q === c ? '' : c)} aria-pressed={q === c} className="group w-28 shrink-0 text-center text-[13px] font-extrabold leading-tight">
                <span className="mx-auto mb-3 block h-28 w-28 rounded-[46%_54%_50%_50%] bg-peach-200 p-1.5 transition-all duration-500 group-hover:-translate-y-2 group-hover:rotate-6 group-hover:rounded-full group-hover:shadow-glow group-aria-pressed:rounded-full group-aria-pressed:bg-gradient-to-br group-aria-pressed:from-peach-500 group-aria-pressed:to-mango">
                  <Photo name={c} className="h-full w-full rounded-[inherit]" />
                </span>
                {c}
              </button>
            ))}
          </div>

          <div className="sticky top-0 z-section-header -mx-4 bg-peach-50/90 px-4 py-3 backdrop-blur">
            <div className="flex gap-2">
              <label className="relative min-w-0 flex-1">
                <span className="sr-only">Search dishes</span>
                <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-accent" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search biryani, dosa, bakery" className="h-[52px] w-full border-2 border-peach-200 bg-white pl-12 pr-4 text-sm font-semibold placeholder:text-cocoa-soft/70" />
              </label>
              <Link href={ask(q || 'veg dinner under ₹130')} className="sw-btn pl-wiggle"><Icon name="spark" />Ask AI</Link>
            </div>
            <div className="no-scrollbar mt-2 flex gap-2 overflow-x-auto py-1">
              {FILTERS.map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => { setFilter(f); setLimit(24); }} className="pl-chip">{f}</button>)}
            </div>
          </div>

          <Heading title="Popular on campus" note={`${dishes.length} dishes`} />
          {dishes.length === 0 && (
            <div className="pl-card p-8 text-center">
              <p className="font-display text-xl font-extrabold">No dishes match that yet</p>
              <button type="button" onClick={() => { setQ(''); setFilter('All'); }} className="sw-btn mt-4">Clear search and filters</button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 lg:grid-cols-4">
            {dishes.slice(0, limit).map((d) => (
              <article key={`${d.venueId}-${d.itemId}`} {...tiltProps} className="pl-card pl-tilt pl-zoom flex flex-col p-2">
                <div className="relative">
                  <Photo name={d.name} className="h-36 rounded-[20px] md:h-48" />
                  {d.isBestseller && <span className="pl-badge left-2 top-2">Bestseller</span>}
                  <span className="pl-badge bottom-2 right-2 flex items-center gap-1"><Icon name="star" filled className="h-3 w-3 text-peach-500" />{d.venue.rating}</span>
                </div>
                <div className="flex flex-1 flex-col px-2 pb-1 pt-3">
                  <div className="flex items-start gap-2">
                    <VegMark veg={d.isVeg} />
                    <h3 className="line-clamp-2 text-[15px] font-extrabold leading-tight">{d.name}</h3>
                  </div>
                  <p className="mt-1 truncate text-xs font-semibold text-cocoa-soft">{d.venue.name}</p>
                  <div className="mt-auto flex items-center justify-between pt-3">
                    <b className="font-display text-xl">₹{d.priceINR}</b>
                    <Link href={ask(d.name)} aria-label={`Order ${d.name}`} className="sw-btn pl-shine !min-h-[44px] !px-4">Order</Link>
                  </div>
                </div>
              </article>
            ))}
          </div>
          {dishes.length > limit && <button type="button" onClick={() => setLimit(limit + 24)} className="sw-btn-ghost mt-5 w-full">Show more dishes</button>}

          <Heading title="Stalls, cafés and bakeries" note={`${places.length} places`} />
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {places.map((v) => (
              <Link key={v.venueId} href={`/menu/${v.venueId}`} {...tiltProps} className="pl-card pl-tilt pl-zoom pl-shine">
                <div className="pl-awning" aria-hidden="true" />
                <div className="relative mx-3 mt-1">
                  <Photo name={(v.menu.find((m) => m.isBestseller) ?? v.menu[0])?.name ?? v.name} className="h-44 rounded-[20px]" />
                  <span className="pl-badge bottom-2 left-2 flex items-center gap-1"><Icon name="clock" className="h-3 w-3" />{v.estDeliveryTimeMins} mins</span>
                </div>
                <div className="p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate font-display text-lg font-extrabold">{v.name}</p>
                    <span className="flex shrink-0 items-center gap-1 rounded-full bg-peach-100 px-2 py-1 text-xs font-extrabold"><Icon name="star" filled className="h-3 w-3 text-peach-500" />{v.rating}</span>
                  </div>
                  <p className="truncate text-xs font-semibold text-cocoa-soft">{v.cuisines.join(', ')}</p>
                  <p className="text-xs font-semibold text-cocoa-soft">₹{v.costForTwoINR} for two</p>
                  <p className="mt-3 truncate rounded-xl border-2 border-dashed border-peach-300 bg-peach-50 px-3 py-2 text-xs font-extrabold text-accent">{v.activeOfferBanner}</p>
                </div>
              </Link>
            ))}
          </div>

          <Heading title="Student combo coupons" />
          <div className="no-scrollbar -mx-4 flex gap-4 overflow-x-auto px-4 pb-6 pt-3">
            {combos.map((c) => (
              <Link key={c.comboId} href={ask(c.title)} className="group w-56 shrink-0 drop-shadow-md transition hover:-translate-y-2 hover:-rotate-2">
                <div className="pl-ticket pl-zoom overflow-hidden rounded-3xl bg-white">
                  <Photo name={c.items[0]?.name ?? c.title} className="h-32" />
                  <p className="truncate px-4 pt-3 font-display text-base font-extrabold">{c.title}</p>
                  <div className="mx-4 mt-2 flex items-baseline gap-2 border-t-2 border-dashed border-peach-300 py-3">
                    <b className="font-display text-2xl">₹{c.priceINR}</b>
                    <s className="text-xs text-cocoa-soft">₹{c.regularTotalINR}</s>
                    <span className="ml-auto rounded-full bg-peach-200 px-2 py-1 text-[11px] font-extrabold">Save ₹{c.regularTotalINR - c.priceINR}</span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
          <p className="mt-4 text-center text-[11px] text-cocoa-soft">Representative photos from Wikipedia / Wikimedia Commons.</p>
        </>
      )}
    </div>
  );
}