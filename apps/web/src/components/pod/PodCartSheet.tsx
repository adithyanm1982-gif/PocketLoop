'use client';
import { FulfilmentBadge, type Fulfilment } from '@/components/FulfilmentBadge';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ATTACHABLE_POOL_STATES, POD_COIN_MAX_PER_ORDER, POD_MIN_BASKET_PAISE } from '@pocketloop/shared';
import { apiFetch, formatInr, newIdempotencyKey } from '@/lib/api';
import type { PoolSnapshot } from '@/lib/types';
import {
  attachPodOrderToPool, cancelPodOrder, createPodOrder, payPodOrder, rememberPodOrderId, podErrorCode, podErrorMessage, stockDeficits,
  type PodOrderView, type PodPayResult,
} from '@/lib/pod-api';
import { CoinPreviewPill, SimulatedBadge, SwiggyButton } from '@/components/swiggy-ui';
import { AddStepper } from './AddStepper';
import type { CartLine, CartTotals } from './podCart';

type Step = 'cart' | 'quoted' | 'paid';

export function PodCartSheet({ podId, lines, totals, onClose, onQty, onPaid, onStockProblem, fulfilment }: {
  fulfilment?: Fulfilment;
  podId: string; lines: CartLine[]; totals: CartTotals; onClose: () => void;
  onQty: (skuId: string, qty: number) => void; onPaid: () => void;
  onStockProblem: (deficits: { skuId: string; available: number }[]) => void;
}) {
  const [step, setStep] = useState<Step>('cart');
  const [quote, setQuote] = useState<PodOrderView | null>(null);
  const [paid, setPaid] = useState<PodPayResult | null>(null);
  const [attached, setAttached] = useState(false);
  const [pool, setPool] = useState<PoolSnapshot | null | undefined>(undefined); // undefined = still loading
  const [busy, setBusy] = useState<null | 'quote' | 'pay' | 'attach' | 'cancel'>(null);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [copied, setCopied] = useState(false);
  const payKey = useRef<string>(newIdempotencyKey());
  const attachKey = useRef<string>(newIdempotencyKey());
  const closeRef = useRef<HTMLButtonElement>(null);

  const fail = useCallback((e: unknown) => { setError(podErrorMessage(e)); setShake((n) => n + 1); }, []);

  const dismiss = useCallback(() => {
    if (step === 'quoted' && quote) void cancelPodOrder(quote.order.id).catch(() => undefined); // free, best-effort
    onClose();
  }, [step, quote, onClose]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dismiss]);

  useEffect(() => {
    if (step !== 'paid') return;
    let live = true;
    apiFetch<{ pool: PoolSnapshot | null }>('/pools/active', { skipAuthRedirect: true }).then((r) => live && setPool(r.pool), () => live && setPool(null));
    return () => { live = false; };
  }, [step]);

  async function doQuote() {
    if (busy) return;
    setBusy('quote'); setError(null);
    try {
      const q = await createPodOrder({ pod_id: podId, items: lines.map((l) => ({ sku_id: l.item.sku_id, qty: l.qty })) });
      payKey.current = newIdempotencyKey(); setQuote(q); setStep('quoted');
    } catch (e) {
      fail(e);
      const d = stockDeficits(e);
      if (d.length) onStockProblem(d.map((x) => ({ skuId: x.skuId, available: x.available })));
    } finally { setBusy(null); }
  }

  async function doPay() {
    if (busy || !quote) return;
    setBusy('pay'); setError(null);
    try { const r = await payPodOrder(quote.order.id, payKey.current); setPaid(r); rememberPodOrderId(r.order.id); setStep('paid'); onPaid(); }
    catch (e) { fail(e); } finally { setBusy(null); }
  }

  async function doBackToCart() {
    if (busy || !quote) return;
    setBusy('cancel'); setError(null);
    try { await cancelPodOrder(quote.order.id); setQuote(null); setStep('cart'); }
    catch (e) { fail(e); } finally { setBusy(null); }
  }

  async function doAttach() {
    if (busy || !paid || !pool) return;
    setBusy('attach'); setError(null);
    try { await attachPodOrderToPool(paid.order.id, pool.poolId, attachKey.current); setAttached(true); }
    catch (e) {
      fail(e);
      if (podErrorCode(e) === 'POOL_NOT_ATTACHABLE') setPool((p) => (p ? { ...p, state: 'LOCKED' } : p));
    } finally { setBusy(null); }
  }

  async function copyCode() {
    if (!paid?.pickupCode) return;
    try { await navigator.clipboard.writeText(paid.pickupCode); } catch { /* clipboard blocked: the code is still on screen */ }
    setCopied(true); window.setTimeout(() => setCopied(false), 1800);
  }

  useEffect(() => { if (step === 'cart' && lines.length === 0) onClose(); }, [step, lines.length, onClose]);

  const view = quote ?? paid;
  const coins = view ? view.coinPreview.coins : totals.coins;
  const attachable = !!pool && (ATTACHABLE_POOL_STATES as readonly string[]).includes(pool.state);
  const title = step === 'paid' ? 'Order confirmed' : step === 'quoted' ? 'Review & pay' : 'Your Essentials cart';

  return (
    <div className="sg-root fixed inset-0 z-backdrop flex items-end justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close cart" tabIndex={-1} onClick={dismiss} className="sg-anim-fade absolute inset-0 bg-black/50 backdrop-blur-[2px]" />
      <div className="sg-anim-sheet relative z-sheet flex max-h-[88dvh] w-full max-w-[430px] flex-col rounded-t-[var(--radius-sheet)] bg-white shadow-[0_-20px_60px_-20px_rgba(40,44,63,0.35)]">
        <div className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-[var(--border-default)]" aria-hidden="true" />
        <header className="sticky top-0 flex items-center gap-2 border-b border-[var(--border-default)] bg-white px-4 pb-3 pt-2">
          <h2 className="sg-heading min-w-0 flex-1 truncate text-base">{title}</h2>
          <SimulatedBadge />
          <button ref={closeRef} type="button" onClick={dismiss} aria-label="Close" className="sg-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-subtle)]">✕</button>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
          {step === 'cart' && (
            <ul className="divide-y divide-[var(--border-default)]">
              {lines.map(({ item, qty }) => (
                <li key={item.sku_id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="sg-heading line-clamp-2 text-sm">{item.name}</p>
                    <p className="sg-num text-xs text-[var(--text-muted)]">{formatInr(item.price_paise)} each</p>
                    {!item.earn_coins && <p className="mt-0.5 text-xs font-medium text-[var(--text-muted)]">No coins on this item</p>}
                  </div>
        <FulfilmentBadge fulfilment={fulfilment} />
                  <div className="w-[132px] shrink-0"><AddStepper qty={qty} max={item.on_hand} name={item.name} onChange={(q) => onQty(item.sku_id, q)} /></div>
                  <p className="sg-num w-14 shrink-0 text-right text-sm font-bold text-[var(--text-heading)]">{formatInr(item.price_paise * qty)}</p>
                </li>
              ))}
            </ul>
          )}

          {step === 'quoted' && quote && (
            <ul className="divide-y divide-[var(--border-default)]">
              {quote.items.map((l) => (
                <li key={l.sku_id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate text-[var(--text-heading)]">{l.name} <span className="sg-num text-[var(--text-muted)]">× {l.qty}</span></span>
                  <span className="sg-num font-bold">{formatInr(l.price_paise * l.qty)}</span>
                </li>
              ))}
            </ul>
          )}

          {step === 'paid' && paid && (
            <>
              <div className="sg-anim-pop rounded-xl border-2 border-dashed border-[var(--swiggy-orange)] bg-[var(--swiggy-tint-soft)] p-4 text-center">
                {paid.pickupCode ? (
                  <>
                    <p className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]">Gate pickup code</p>
                    <button type="button" onClick={copyCode} aria-label={`Pickup code ${paid.pickupCode.split('').join(' ')}. Tap to copy`} className="sg-press mt-1 min-h-[44px] rounded-lg px-4 py-1 hover:bg-white/70">
                      <span className="sg-num text-4xl font-extrabold tracking-[0.3em] text-[var(--text-heading)]">{paid.pickupCode}</span>
                    </button>
                    <p role="status" className="sg-num min-h-[1.25rem] text-xs font-bold text-[var(--veg-green-ink)]">{copied ? 'Copied to clipboard' : 'Tap the code to copy'}</p>
                    <p className="mt-1 text-xs font-semibold text-[var(--text-heading)]">Shown once. Save it for gate pickup.</p>
                  </>
                ) : (
                  <p className="text-sm font-semibold text-[var(--text-heading)]">Payment already confirmed. Your pickup code was shown the first time and can’t be shown again.</p>
                )}
              </div>

              {attached ? (
                <p role="status" className="sg-anim-pop rounded-xl bg-[#E8F7F0] p-3 text-sm font-bold text-[var(--veg-green-ink)]">Added to your drop. It will arrive with your meal at the gate.</p>
              ) : pool === undefined ? (
                <div className="sg-shimmer h-11 w-full rounded-lg" aria-label="Checking your drop" />
              ) : attachable ? (
                <SwiggyButton size="touch" onClick={doAttach} loading={busy === 'attach'} className="!rounded-xl w-full">Add to my drop</SwiggyButton>
              ) : (
                <p className="rounded-xl bg-[var(--bg-surface-subtle)] p-3 text-sm text-[var(--text-heading)]">
                  {pool
                    ? 'Your drop has already locked, so this order can’t join it. Pick up your essentials at the gate with the code above.'
                    : 'You have no open drop right now. Join one from Meals to add this order to it, or pick up at the gate with the code above.'}
                </p>
              )}
            </>
          )}

          {error && <p key={shake} role="alert" className="sg-anim-shake rounded-xl bg-red-50 p-3 text-sm font-semibold text-[#B3261E]">{error}</p>}
        </div>

        {step !== 'paid' && (
          <footer className="space-y-2.5 border-t border-[var(--border-default)] bg-white px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
            {step === 'cart' && (
              <div className="sg-num space-y-1 text-sm">
                <div className="flex justify-between text-[var(--text-muted)]"><span>Coin-eligible items</span><span>{formatInr(totals.eligiblePaise)}</span></div>
                <div className="flex justify-between text-base font-extrabold text-[var(--text-heading)]"><span>Total</span><span>{formatInr(totals.totalPaise)}</span></div>
                <p className={`text-xs font-semibold ${totals.meetsMin ? 'text-[var(--veg-green-ink)]' : 'text-[#B3261E]'}`}>
                  {totals.meetsMin ? 'Minimum basket reached' : `Minimum basket ${formatInr(POD_MIN_BASKET_PAISE)}. Add ${formatInr(totals.shortfallPaise)} more.`}
                </p>
              </div>
            )}
            {step === 'quoted' && quote && (
              <div className="sg-num flex justify-between text-base font-extrabold text-[var(--text-heading)]"><span>Quoted total</span><span>{formatInr(quote.order.total_paise)}</span></div>
            )}
            {coins > 0 ? <CoinPreviewPill coins={coins} /> : <p className="text-xs font-medium text-[var(--text-muted)]">No coins on this basket yet. Each ₹40 of coin-eligible items earns 1.</p>}
            {(step === 'cart' ? totals.coinsCapped : (view?.coinPreview.coins ?? 0) >= POD_COIN_MAX_PER_ORDER) && (
              <p className="text-xs font-semibold text-[var(--text-muted)]">Max {POD_COIN_MAX_PER_ORDER} coins per order reached.</p>
            )}
            {step === 'cart' && <SwiggyButton size="touch" onClick={doQuote} loading={busy === 'quote'} disabled={!totals.meetsMin || totals.count < 1} className="!rounded-xl w-full">Quote &amp; Checkout</SwiggyButton>}
            {step === 'quoted' && (
              <div className="flex gap-2">
                <SwiggyButton variant="ghost" size="compact" onClick={doBackToCart} loading={busy === 'cancel'} className="!rounded-xl min-h-[44px]">Edit cart</SwiggyButton>
                <SwiggyButton size="compact" onClick={doPay} loading={busy === 'pay'} className="!rounded-xl min-h-[44px] flex-1">Confirm &amp; Pay (Simulated)</SwiggyButton>
              </div>
            )}
          </footer>
        )}
        {step === 'paid' && (
          <footer className="space-y-2 border-t border-[var(--border-default)] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
            {(paid?.coinPreview.coins ?? 0) > 0 && <CoinPreviewPill coins={paid!.coinPreview.coins} />}
            <SwiggyButton variant="secondary" size="touch" onClick={onClose} className="!rounded-xl w-full hover:!border-[#FF5A00]">Done</SwiggyButton>
          </footer>
        )}
      </div>
    </div>
  );
}
