'use client';
import { useState } from 'react';
import { AddButton } from '@/components/cart/AddButton';
import type { BudgetCombo, CatalogVenue, Coupon } from '@/lib/catalog-api';
import type { Fees } from '@/lib/datasets';
import { Photo } from './Photo';

const SKIP = new Set(['veg', 'non', 'nonveg', 'food', 'meal', 'meals', 'breakfast', 'lunch', 'dinner', 'snacks', 'late', 'night', 'near', 'campus', 'for', 'me', 'a', 'i', 'want', 'some', 'under', 'quick', 'bites']);
const IDEAS = ['veg dinner under 130', 'chicken biryani', 'breakfast under 80', 'eggless cake', 'late night snacks'];

export function AskClient({ initial, venues, combos }: { initial: string; venues: CatalogVenue[]; combos: BudgetCombo[]; coupons: Coupon[]; fees: Fees }) {
  const [text, setText] = useState(initial);
  const [q, setQ] = useState(initial);

  const query = q.toLowerCase();
  const max = Number(query.match(/(?:under|below|within|less than)\s*(?:rs\.?|₹|inr)?\s*(\d+)/)?.[1] ?? Infinity);
  const nonVeg = /non[\s-]?veg/.test(query);
  const veg = !nonVeg && /\bveg\b/.test(query);
  const meal = /late.?night/.test(query) ? 'LATE_NIGHT' : ['breakfast', 'lunch', 'dinner', 'snacks'].find((m) => query.includes(m))?.toUpperCase();
  const words = query
    .replace(/(under|below|within|less than)\s*(rs\.?|₹|inr)?\s*\d+/, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !SKIP.has(w));
  const has = (s: string) => words.every((w) => s.toLowerCase().includes(w));

  const dishes = venues
    .flatMap((venue) => venue.menu.map((item) => ({ item, venue })))
    .filter(({ item, venue }) =>
      item.inStock && item.priceINR <= max && (!veg || item.isVeg) && (!nonVeg || !item.isVeg) &&
      (!meal || item.mealTime.includes(meal)) && has(`${item.name} ${item.category} ${venue.name} ${item.tags.join(' ')}`))
    .sort((a, b) => Number(b.item.isBestseller) - Number(a.item.isBestseller) || b.venue.rating - a.venue.rating);
  const matched = combos.filter((c) => c.priceINR <= max && (!meal || c.mealTime === meal) && has(`${c.title} ${c.items.map((i) => i.name).join(' ')}`));

  return (
    <div className="space-y-5 py-4">
      <h1>What sounds good today?</h1>
      <div className="flex gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setQ(text)} aria-label="Ask for food" placeholder="veg dinner under ₹130" className="h-14 min-w-0 flex-1 border-2 border-peach-200 bg-white px-5 text-sm font-semibold" />
        <button type="button" onClick={() => setQ(text)} className="sw-btn">Search</button>
      </div>
      <div className="no-scrollbar flex gap-2 overflow-x-auto py-1">
        {IDEAS.map((i) => <button key={i} type="button" aria-pressed={q === i} onClick={() => { setText(i); setQ(i); }} className="pl-chip">{i}</button>)}
      </div>

      {matched.length > 0 && (
        <section>
          <h2 className="mb-3 text-xl font-extrabold">Combo ideas</h2>
          <div className="no-scrollbar flex gap-4 overflow-x-auto pb-3 pt-2">
            {matched.map((c) => (
              <article key={c.comboId} className="pl-card w-52 shrink-0">
                <Photo name={c.items[0]?.name ?? c.title} className="h-28" />
                <div className="p-3">
                  <p className="text-sm font-extrabold">{c.title}</p>
                  <p className="text-xs text-cocoa-soft">{c.items.map((i) => i.name).join(' + ')}</p>
                  <p className="font-display text-lg font-extrabold">₹{c.priceINR}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <h2 className="text-xl font-extrabold">{dishes.length} dishes found</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {dishes.slice(0, 40).map(({ item, venue }) => (
          <article key={`${venue.venueId}-${item.itemId}`} className="pl-card pl-zoom">
            <Photo name={item.name} className="h-44" />
            <div className="flex items-end justify-between gap-2 p-4">
              <div className="min-w-0">
                <p className={`text-xs font-extrabold ${item.isVeg ? 'text-[var(--veg-green)]' : 'text-[var(--nonveg-red)]'}`}>{item.isVeg ? '● Veg' : '▲ Non-veg'}</p>
                <h3 className="truncate text-base font-extrabold">{item.name}</h3>
                <p className="truncate text-xs text-cocoa-soft">★ {venue.rating} {venue.name}</p>
                <b className="font-display text-xl">₹{item.priceINR}</b>
              </div>
              <AddButton item={item} venue={venue} />
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}