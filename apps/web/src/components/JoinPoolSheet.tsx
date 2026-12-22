'use client';
import { useRobotStore } from '@/lib/robot-store';
import { useScreenContext } from './AssistantPageContext';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { MIN_ORDERS, WINDOW_MIN, type FallbackOption } from '@pocketloop/shared';
import { ApiClientError, apiFetch, errorMessage, formatInr, newIdempotencyKey } from '@/lib/api';
import { POOL_CHANGED_EVENT, rememberPool } from '@/lib/poolMemory';
import type { AgentOption, JoinPoolResult } from '@/lib/types';
import { AttributionBadge } from './AttributionBadge';
import { ConsentBanner } from './ConsentBanner';
import { DishThumbnail } from './DishThumbnail';
import { SimulatedBadge } from './SimulatedBadge';
import { SwiggyButton } from './swiggy-ui';

const FALLBACKS: ReadonlyArray<readonly [FallbackOption, string, string, string]> = [
  ['SOLO', '🛵', 'Auto-Order Solo if Unfilled', 'Never miss dinner: we order it for you at the solo price.'],
  ['CANCEL', '🆓', 'Free Cancel if Unfilled', `₹0 charged if fewer than ${MIN_ORDERS} join.`],
];

const DEFAULT_DELIVERY_PAISE = 3000;
const DEFAULT_PLATFORM_PAISE = 600;

/** Bottom-sheet cart: pre-commit a fallback, then POST /pools/join. Mount only while open. */
export function JoinPoolSheet({ option, needsConsent, onClose }: { option: AgentOption; needsConsent: boolean; onClose: () => void }) {
  const router = useRouter();
  const [fallback, setFallback] = useState<FallbackOption | null>(null);
  const [busy, setBusy] = useState(false);
  useScreenContext('cart', `Join pool sheet open: 1 x ${option.name} at ${option.restaurantName}, pooled total Rs ${option.pooledTotalPaise / 100}, solo Rs ${option.soloTotalPaise / 100}, fallback ${fallback ?? 'not chosen'}`);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [key] = useState(newIdempotencyKey); // one key per sheet, so a retry is replay-safe

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const blocked = needsConsent || error?.code === 'CONSENT_OR_VERIFICATION_REQUIRED' || error?.code === 'GATE_REQUIRED';
  const closed = error?.code === 'SOLO_CUTOFF_PASSED';

  // Itemized bill. Item total comes from the priced cart when present, otherwise it is derived from the solo total.
  const p = option.pricing;
  const delivery = p.delivery_fee ?? (option.freeDeliveryMember ? 0 : DEFAULT_DELIVERY_PAISE);
  const platform = p.platform_fee ?? DEFAULT_PLATFORM_PAISE;
  const taxes = p.taxes ?? 0;
  const poolDiscount = !option.freeDeliveryMember ? Math.max(0, option.soloTotalPaise - option.pooledTotalPaise) : 0;
  const itemTotal = p.item_total ?? Math.max(0, option.soloTotalPaise - delivery - platform - taxes);

  async function join() {
    if (!fallback || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<JoinPoolResult>('/pools/join', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          restaurantId: option.restaurantId,
          // The server re-prices the cart; this price is only there to satisfy the request shape.
          items: [{ itemId: option.menuItemId, name: option.name, quantity: 1, pricePaise: p.item_total ?? option.soloTotalPaise }],
          fallback,
        },
      });
      useRobotStore.getState().triggerDance();
      rememberPool({ poolId: res.poolId, restaurantName: option.restaurantName, itemName: option.name });
      router.push('/pool');
      // Already on /pool means push() is a no-op, so close the sheet and tell the page to reload.
      window.dispatchEvent(new Event(POOL_CHANGED_EVENT));
      onClose();
    } catch (e) {
      setError({ code: e instanceof ApiClientError ? e.code : 'UNKNOWN', message: errorMessage(e) });
      setBusy(false);
    }
  }

  const disabled = !fallback || busy || blocked || closed;

  return (
    <div className="fixed inset-0 z-backdrop flex items-end justify-center" role="dialog" aria-modal="true" aria-label={`Join a pool for ${option.name}`}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} tabIndex={-1} />
      <div className="animate-sheet-up relative z-sheet flex max-h-[92vh] w-full max-w-md flex-col rounded-t-3xl bg-white [box-shadow:0_-12px_40px_-12px_rgba(40,44,63,0.28)]">
        <div className="space-y-4 overflow-y-auto p-4 pb-2">
          <div aria-hidden="true" className="mx-auto h-1.5 w-12 rounded-full bg-black/15" />

          {/* Dish & restaurant header */}
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2">
                <span role="img" aria-label={option.veg ? 'Vegetarian' : 'Non-vegetarian'} className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] ${option.veg ? 'border-[#0F7A55] text-[#0F7A55]' : 'border-swiggy-nonveg text-swiggy-nonveg'}`}>
                  <span className="h-2 w-2 rounded-full bg-current" />
                </span>
                <button ref={closeRef} type="button" onClick={onClose} className="sg-press ml-auto inline-flex min-h-[44px] items-center rounded-full bg-[var(--bg-surface-subtle)] px-4 text-xs font-bold text-[var(--text-muted)]">Close</button>
              </div>
              <h2 className="text-lg font-extrabold leading-snug text-swiggy-ink">{option.name}</h2>
              <p className="text-sm text-swiggy-muted">{option.restaurantName}</p>
              <AttributionBadge provider="swiggy" className="mt-1" />
            </div>
            <DishThumbnail id={option.menuItemId || option.restaurantId} name={option.name} size={80} />
          </div>

          {/* Itemized bill */}
          <dl className="sg-card space-y-2 !bg-[var(--bg-surface-subtle)] p-3.5 text-sm">
            <p className="text-xs font-extrabold uppercase tracking-wide text-swiggy-muted">Bill Details</p>
            <div className="flex justify-between text-swiggy-ink"><dt>Item Total</dt><dd>{formatInr(itemTotal)}</dd></div>
            <div className="flex justify-between text-swiggy-ink">
              <dt>Delivery Fee</dt>
              {option.freeDeliveryMember
                ? <dd className="font-semibold text-[var(--veg-green-ink)]">₹0 Free Delivery</dd>
                : <dd>{formatInr(delivery)}</dd>}
            </div>
            {poolDiscount > 0 && (
              <div className="flex justify-between font-semibold text-[var(--veg-green-ink)]"><dt>Campus Pool Discount</dt><dd>-{formatInr(poolDiscount)}</dd></div>
            )}
            <div className="flex justify-between text-swiggy-ink"><dt>Platform Fee</dt><dd>{formatInr(platform)}</dd></div>
            {taxes > 0 && <div className="flex justify-between text-swiggy-ink"><dt>Taxes</dt><dd>{formatInr(taxes)}</dd></div>}
            <div className="flex items-center justify-between border-t border-dashed border-black/15 pt-2.5 text-base font-extrabold text-swiggy-ink">
              <dt className="flex items-center gap-2">To Pay <SimulatedBadge /></dt>
              <dd>{formatInr(option.pooledTotalPaise)}</dd>
            </div>
          </dl>

          <div role="status" className="flex items-center gap-3 rounded-2xl border border-[#FF5200]/25 bg-[#FFF3ED] p-3">
            <span aria-hidden="true" className="text-xl">⏱</span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-extrabold text-swiggy-orange-dark">{WINDOW_MIN}-minute joining window</p>
              <p className="text-xs text-swiggy-muted">The timer starts when you join. Students can join until it closes; at least {MIN_ORDERS} orders are needed.</p>
            </div>
            <span className="sg-num shrink-0 text-lg font-extrabold text-swiggy-orange-dark">{String(WINDOW_MIN).padStart(2, '0')}:00</span>
          </div>

          {/* Fallback preference cards */}
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-extrabold text-swiggy-ink">If fewer than {MIN_ORDERS} join <span className="font-medium text-swiggy-muted">(required)</span></legend>
            {FALLBACKS.map(([value, icon, title, text]) => {
              const on = fallback === value;
              return (
                <label key={value} className={`sg-press sg-card-hover flex min-h-[44px] cursor-pointer items-center gap-3 rounded-2xl border-2 p-3 ${on ? 'border-[var(--veg-green-ink)] bg-[var(--sg-green-tint)]' : 'border-black/[0.08] bg-white'}`}>
                  <input type="radio" name="fallback" value={value} checked={on} onChange={() => setFallback(value)} className="sr-only" />
                  <span aria-hidden="true" className="text-xl">{icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-swiggy-ink">{title}</span>
                    <span className="block text-xs text-swiggy-muted">{text}</span>
                  </span>
                  <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${on ? 'border-[var(--veg-green-ink)]' : 'border-black/20'}`}>
                    {on && <span className="animate-pop-in h-2.5 w-2.5 rounded-full bg-[var(--veg-green-ink)]" />}
                  </span>
                </label>
              );
            })}
          </fieldset>

          {blocked && <ConsentBanner />}
          {closed && (
            <div role="alert" className="animate-pop-in rounded-2xl bg-[#FFF8E6] p-3 text-sm text-[#8A5300]">
              <p className="font-extrabold">Closed for pooling</p>
              <p>{error?.message} Nothing was charged. <Link href="/ask" onClick={onClose} className="font-bold underline">Pick another restaurant</Link></p>
            </div>
          )}
          {error && !blocked && !closed && (
            <div role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-swiggy-nonveg">
              <p>{error.message}</p>
              {error.code === 'ALREADY_IN_POOL' && <Link href="/pool" className="font-bold underline">Go to my pool</Link>}
            </div>
          )}
        </div>

        {/* Sticky split checkout bar */}
        <div className="flex items-stretch gap-3 border-t border-black/[0.06] bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="flex flex-col justify-center">
            <span className="text-lg font-extrabold leading-none text-swiggy-ink">{formatInr(option.pooledTotalPaise)}</span>
            <span className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-swiggy-muted">To Pay · Pooled</span>
          </div>
          <SwiggyButton
            type="button"
            size="touch"
            onClick={() => void join()}
            disabled={disabled}
            className={`min-w-0 flex-1 !rounded-xl !py-3.5 !font-extrabold hover:!shadow-none ${closed ? '!bg-[var(--text-muted)]' : '!bg-[var(--veg-green-ink)]'}`}
          >
            {closed ? 'Closed for pooling' : busy ? 'Joining…' : !fallback ? 'Pick a fallback' : 'Join Campus Drop →'}
          </SwiggyButton>
        </div>
      </div>
    </div>
  );
}
