'use client';
import { useMemo, useState } from 'react';
import { StockPulseBadge, SwiggyButton } from '@/components/swiggy-ui';
import { newIdempotencyKey } from '@/lib/api';
import { coverExceeded, receiveShopStock, shopErrorMessage, type CoverOverLine } from '@/lib/shop-api';
import { Empty } from './OrderQueue';
import { catalogSkeleton, useShopCatalog } from './useShopCatalog';

const MAX_QTY = 9999;
const step = 'sg-press inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-white text-lg font-extrabold text-[var(--text-heading)] disabled:opacity-40';
const chip = 'sg-press inline-flex min-h-[44px] items-center rounded-full border border-[var(--instamart-blue)] bg-[var(--instamart-blue-tint)] px-3 text-xs font-extrabold text-[var(--instamart-blue)] disabled:opacity-40';

export function ReceiveStockPanel({ podId }: { podId: string }) {
  const { items, error: loadError, reload } = useShopCatalog(podId);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [over, setOver] = useState<CoverOverLine[]>([]);
  const [ok, setOk] = useState('');
  const [shake, setShake] = useState(false);

  const nameOf = useMemo(() => new Map((items ?? []).map((i) => [i.sku_id, i.name])), [items]);
  const lines = Object.entries(qty).filter(([, q]) => q > 0).map(([sku_id, q]) => ({ sku_id, qty: q }));
  const units = lines.reduce((a, l) => a + l.qty, 0);

  function set(sku: string, v: number) {
    setQty((q) => ({ ...q, [sku]: Math.max(0, Math.min(MAX_QTY, Math.floor(Number.isFinite(v) ? v : 0))) }));
    setOk('');
    if (over.some((o) => o.sku_id === sku)) setOver((o) => o.filter((x) => x.sku_id !== sku)); // inputs are never wiped; only the stale flag clears
  }

  async function submit() {
    if (busy || !lines.length) return;
    setBusy(true); setError(''); setOver([]); setOk('');
    try {
      const r = await receiveShopStock(podId, lines, newIdempotencyKey());
      const added = r.items.reduce((a, i) => a + i.added, 0);
      setOk(`Received ${added} ${added === 1 ? 'unit' : 'units'} across ${r.items.length} ${r.items.length === 1 ? 'item' : 'items'}.`);
      setQty({});
      await reload();
    } catch (e) {
      const o = coverExceeded(e);
      setOver(o);
      setError(o.length ? '' : shopErrorMessage(e));
      setShake(true);
    } finally { setBusy(false); }
  }

  if (items === null) return catalogSkeleton;
  if (!podId || !items.length) return <Empty title="No SKUs to receive" body={loadError || 'This pod has no catalog items yet.'} />;

  return (
    <div>
      <ul className="space-y-2">
        {items.map((it) => {
          const q = qty[it.sku_id] ?? 0;
          const o = over.find((x) => x.sku_id === it.sku_id);
          return (
            <li key={it.sku_id} className={`sg-card sg-card-hover !rounded-xl p-3 ${o ? '!border-[var(--danger-red)]' : ''}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[var(--text-primary)]">{it.name}</p>
                  <span className="sg-num inline-block rounded bg-[var(--instamart-blue-tint)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--instamart-blue)]">{it.sku_id}</span>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="sg-num text-xs font-extrabold text-[var(--text-heading)]">{it.on_hand} on hand</span>
                  {it.low_stock && <StockPulseBadge state="LOW" />}
                  {!it.in_stock && <StockPulseBadge state="PAUSED" label="Out of stock" />}
                </div>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <button type="button" className={step} aria-label={`Decrease ${it.name}`} disabled={q <= 0 || busy} onClick={() => set(it.sku_id, q - 1)}>−</button>
                <input inputMode="numeric" pattern="[0-9]*" aria-label={`Quantity to receive for ${it.name}`} value={q} disabled={busy}
                  onChange={(e) => set(it.sku_id, Number(e.target.value.replace(/\D/g, '')))} onFocus={(e) => e.currentTarget.select()}
                  className="sg-root sg-num min-h-[44px] w-16 min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] text-center text-base font-extrabold text-[var(--text-heading)]" />
                <button type="button" className={step} aria-label={`Increase ${it.name}`} disabled={busy} onClick={() => set(it.sku_id, q + 1)}>+</button>
                <div className="ml-auto flex gap-1.5">
                  <button type="button" className={chip} disabled={busy} onClick={() => set(it.sku_id, q + 6)}>+6</button>
                  <button type="button" className={chip} disabled={busy} onClick={() => set(it.sku_id, q + 12)}>+12</button>
                </div>
              </div>
              {o && <p role="alert" className="sg-anim-fade sg-num mt-2 text-xs font-bold text-[var(--danger-red)]">Over the 3-day cap of {o.max_allowed}: {o.on_hand} on hand + {o.requested} requested. Room left: {o.room}.</p>}
            </li>
          );
        })}
      </ul>

      <div className="sticky bottom-0 z-floating-bar -mx-3 mt-3 border-t border-[var(--border-default)] bg-white/95 px-3 pb-3 pt-2 backdrop-blur-md">
        <div aria-live="polite" className="empty:hidden">
          {over.length > 0 && (
            <div role="alert" onAnimationEnd={(e) => { if (e.target === e.currentTarget) setShake(false); }} className={`mb-2 rounded-lg border border-[var(--danger-red)] bg-[#FDECEA] p-2.5 text-xs font-bold text-[#B3261E] ${shake ? 'sg-anim-shake' : ''}`}>
              <p>Over the 3-day stock cover. Nothing was received.</p>
              <ul className="sg-num mt-1 space-y-0.5 font-semibold">
                {over.map((o) => <li key={o.sku_id}>{nameOf.get(o.sku_id) ?? o.sku_id}: room left {o.room} (max {o.max_allowed}, on hand {o.on_hand})</li>)}
              </ul>
            </div>
          )}
          {error && <p role="alert" onAnimationEnd={(e) => { if (e.target === e.currentTarget) setShake(false); }} className={`mb-2 text-xs font-bold text-[#B3261E] ${shake ? 'sg-anim-shake' : ''}`}>{error}</p>}
          {ok && <p className="sg-anim-pop mb-2 rounded-lg bg-[#E8F7F0] px-3 py-2 text-xs font-extrabold text-[var(--veg-green-ink)]">{ok}</p>}
        </div>
        <SwiggyButton className="min-h-[44px] w-full" disabled={!lines.length} loading={busy} onClick={() => void submit()}>
          <span className="sg-num">{lines.length ? `Receive Stock · ${units} ${units === 1 ? 'unit' : 'units'} · ${lines.length} ${lines.length === 1 ? 'item' : 'items'}` : 'Receive Stock'}</span>
        </SwiggyButton>
      </div>
    </div>
  );
}
