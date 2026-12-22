'use client';
import { FulfilmentBadge } from '@/components/FulfilmentBadge';
import { useRobotStore } from '@/lib/robot-store';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMe } from '@/components/MeProvider';
import { formatInr } from '@/lib/api';
import { fetchPodCatalog, fetchPods, podErrorCode, podErrorMessage, type PodCatalogResponse } from '@/lib/pod-api';
import { PoweredByAttribution, ProductCardShell, ShimmerSkeleton, StockPulseBadge, SwiggyButton } from '@/components/swiggy-ui';
import { AddStepper } from './AddStepper';
import { PodCartBar } from './PodCartBar';
import { PodCartSheet } from './PodCartSheet';
import { CATEGORIES, CATEGORY_EMOJI, cartTotals, type CartLine, type PodCart } from './podCart';

type Load = { kind: 'loading' } | { kind: 'empty' } | { kind: 'unavailable' } | { kind: 'error'; message: string } | { kind: 'ready'; data: PodCatalogResponse };

const PRODUCT_IMAGES: Record<string, string> = {
  sku_noodles_4pk: '/food/veg-noodles.jpg',
  sku_cup_noodles: '/food/cup-noodles-masala.jpg',
  sku_poha_cup: '/food/essentials-poha.jpg',
  sku_chips: '/food/essentials-potato-chips.jpg',
  sku_biscuits: '/food/butter-cookies.jpg',
  sku_chikki: '/food/peanut-chikki-pack-of-4.jpg',
  sku_cold_coffee: '/food/cold-coffee.jpg',
  sku_energy_drink: '/food/essentials-energy-drink.jpg',
  sku_water_1l: '/food/essentials-bottled-water.jpg',
  sku_shampoo: '/food/essentials-shampoo-sachets.jpg',
  sku_toothpaste: '/food/essentials-toothpaste.jpg',
  sku_gel_pens: '/food/essentials-gel-pens.jpg',
  sku_highlighters: '/food/essentials-highlighters.jpg',
  sku_desk_lamp: '/food/essentials-desk-lamp.jpg',
  sku_notebook: '/food/essentials-notebook.jpg',
};

function ProductImage({ skuId, category }: { skuId: string; category: string }) {
  const [failed, setFailed] = useState(false);
  const image = PRODUCT_IMAGES[skuId];

  return (
    <div className="relative flex h-full w-full items-center justify-center bg-[var(--instamart-blue-tint)] text-5xl">
      <span aria-hidden="true">{CATEGORY_EMOJI[category] ?? '🛍️'}</span>
      {image && !failed && <img src={image} alt="" aria-hidden="true" loading="lazy" onError={() => setFailed(true)} className="absolute inset-0 h-full w-full object-cover" />}
    </div>
  );
}

function StateCard({ emoji, title, body, action }: { emoji: string; title: string; body: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div role="status" className="sg-root sg-card sg-anim-pop p-6 text-center">
      <div className="text-3xl" aria-hidden="true">{emoji}</div>
      <p className="sg-heading mt-1 text-base">{title}</p>
      <p className="mt-1 text-sm text-[var(--text-muted)]">{body}</p>
      {action && <SwiggyButton variant="secondary" onClick={action.onClick} className="mt-3 min-h-[44px]">{action.label}</SwiggyButton>}
    </div>
  );
}

export function EssentialsCatalog() {
  const { me, loading: meLoading } = useMe();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('All');
  const [cart, setCart] = useState<PodCart>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const gate = me?.gate ?? undefined;

  const loadCatalog = useCallback(async (quiet = false) => {
    if (!quiet) setLoad({ kind: 'loading' });
    try {
      const { pods } = await fetchPods(gate);
      const pod = pods[0];
      if (!pod) { setLoad({ kind: 'empty' }); return; }
      setLoad({ kind: 'ready', data: await fetchPodCatalog(pod.id) });
    } catch (e) {
      const code = podErrorCode(e);
      setLoad(code === 'POD_NOT_FOUND' || code === 'POD_PAUSED' ? { kind: 'unavailable' } : { kind: 'error', message: podErrorMessage(e) });
    }
  }, [gate]);

  useEffect(() => { if (!meLoading) void loadCatalog(); }, [meLoading, loadCatalog]);

  const items = load.kind === 'ready' ? load.data.items : null;

  // Clamp the cart to live stock whenever the catalog refreshes.
  useEffect(() => {
    if (!items) return;
    setCart((c) => {
      const next: PodCart = {};
      for (const it of items) { const q = Math.min(c[it.sku_id] ?? 0, it.on_hand); if (q > 0) next[it.sku_id] = q; }
      return JSON.stringify(next) === JSON.stringify(c) ? c : next;
    });
  }, [items]);

  const setQty = useCallback((skuId: string, qty: number) => {
    const stock = items?.find((i) => i.sku_id === skuId)?.on_hand ?? 0;
    if (Math.min(qty, stock) > (cart[skuId] ?? 0)) useRobotStore.getState().triggerDance();
    setCart((c) => {
    const next = { ...c };
    if (qty <= 0) delete next[skuId]; else next[skuId] = qty;
    return next;
    });
  }, [cart, items]);

  const lines: CartLine[] = useMemo(() => (items ?? []).flatMap((item) => (cart[item.sku_id] ? [{ item, qty: cart[item.sku_id]! }] : [])), [items, cart]);
  const totals = useMemo(() => cartTotals(lines), [lines]);
  const visible = useMemo(() => (items ?? []).filter((i) => category === 'All' || i.category === category), [items, category]);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const onStockProblem = useCallback((d: { skuId: string; available: number }[]) => {
    setCart((c) => { const n = { ...c }; for (const x of d) { if (x.available <= 0) delete n[x.skuId]; else if (n[x.skuId]) n[x.skuId] = Math.min(n[x.skuId]!, x.available); } return n; });
    void loadCatalog(true);
  }, [loadCatalog]);
  const onPaid = useCallback(() => { setCart({}); void loadCatalog(true); }, [loadCatalog]);

  if (load.kind === 'loading' || meLoading) {
    return (
      <div className="space-y-3" aria-busy="true">
        <p role="status" className="sr-only">Loading Essentials</p>
        <ShimmerSkeleton variant="row" className="rounded-xl border border-[var(--border-default)] p-3" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className={`sg-stagger-${i + 1}`}><ShimmerSkeleton /></div>)}</div>
      </div>
    );
  }
  if (load.kind === 'empty') return <StateCard emoji="🛒" title="No Essentials pod at this gate yet" body={`We don’t have an Essentials pod serving ${gate ?? 'your gate'} right now. You can switch gates in Onboarding, or check back soon.`} action={{ label: 'Try again', onClick: () => void loadCatalog() }} />;
  if (load.kind === 'unavailable') return <StateCard emoji="⏸️" title="This pod is paused" body="The pod is paused for a stock check. Please check back soon." action={{ label: 'Refresh', onClick: () => void loadCatalog() }} />;
  if (load.kind === 'error') return <StateCard emoji="⚠️" title="Couldn’t load Essentials" body={load.message} action={{ label: 'Retry', onClick: () => void loadCatalog() }} />;

  const { pod } = load.data;
  return (
    <div className="space-y-3">
      <div className="sg-root sg-card sg-stagger-1 !bg-[var(--instamart-blue-tint)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="sg-heading min-w-0 flex-1 truncate text-sm">{pod.shop_name.replace(/\s*\(simulated\)/gi, '')}</p>
        </div>
        <FulfilmentBadge fulfilment={load.kind === 'ready' ? load.data.fulfilment : undefined} />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-[var(--border-default)] bg-white px-2.5 py-1 text-xs font-bold text-[var(--text-heading)]">📍 {pod.gate}</span>
          <PoweredByAttribution brand="instamart" />
        </div>
      </div>

      <div role="tablist" aria-label="Categories" className="sg-chips -mx-4 flex gap-2 overflow-x-auto scroll-smooth px-4 py-1">
        {CATEGORIES.map((c) => {
          const on = c === category;
          return (
            <button key={c} type="button" role="tab" aria-selected={on} onClick={() => setCategory(c)}
              className={`sg-press min-h-[44px] shrink-0 rounded-full border px-4 text-sm font-bold transition-[background-color,color,border-color] duration-200 ${on ? 'border-[var(--instamart-blue)] bg-[var(--instamart-blue)] text-white' : 'border-[var(--border-default)] bg-white text-[var(--text-heading)] hover:bg-[var(--bg-surface-subtle)]'}`}>
              {c}
            </button>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <StateCard emoji="🧺" title="Nothing here yet" body="No items in this category right now." />
      ) : (
        <ul key={category} className="sg-anim-tab grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {visible.map((it) => {
            const out = it.on_hand === 0;
            return (
              <li key={it.sku_id} className={`sg-stagger-${Math.min(visible.indexOf(it), 5) + 1} min-w-0`}>
                <ProductCardShell
                  className="h-full" dimmed={out} title={it.name} price={formatInr(it.price_paise)}
                  image={<ProductImage skuId={it.sku_id} category={it.category} />}
                  badge={out
                    ? <span className="inline-flex rounded-full bg-white/95 px-2 py-1 text-xs font-bold text-[var(--text-muted)] shadow-sm">Out of stock</span>
                    : it.low_stock ? <span className="inline-flex rounded-full bg-white/95 px-2 py-1 shadow-sm"><StockPulseBadge state="LOW" label={`Low stock · ${it.on_hand} left`} /></span> : undefined}
                  meta={(
                    <div className="flex flex-wrap items-center gap-1.5">
                      {it.student_tag && <span className="rounded-full bg-[var(--instamart-blue-tint)] px-2 py-0.5 text-[10px] font-bold text-[var(--instamart-blue)]">{it.student_tag}</span>}
                      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${it.earn_coins ? 'bg-[var(--swiggy-tint-soft)] text-[var(--swiggy-orange-ink)]' : 'bg-[var(--bg-surface-subtle)] text-[var(--text-muted)]'}`}>
                        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${it.earn_coins ? 'bg-[var(--swiggy-amber-accent)]' : 'bg-[var(--border-default)]'}`} />
                        {it.earn_coins ? 'Earns coins' : 'No coins'}
                      </span>
                    </div>
                  )}
                  action={out
                    ? <span className="flex min-h-[44px] items-center justify-center rounded-lg bg-[var(--bg-surface-subtle)] text-xs font-bold text-[var(--text-muted)]">Out of stock</span>
                    : <AddStepper qty={cart[it.sku_id] ?? 0} max={it.on_hand} name={it.name} onChange={(q) => setQty(it.sku_id, q)} />}
                />
              </li>
            );
          })}
        </ul>
      )}

      <PodCartBar totals={totals} onOpen={() => setSheetOpen(true)} />
      {sheetOpen && <PodCartSheet fulfilment={load.kind === 'ready' ? load.data.fulfilment : undefined} podId={pod.id} lines={lines} totals={totals} onClose={closeSheet} onQty={setQty} onPaid={onPaid} onStockProblem={onStockProblem} />}
    </div>
  );
}
