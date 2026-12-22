'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ShimmerSkeleton, SwiggyButton } from '@/components/swiggy-ui';
import { errorMessage, formatInr, formatIstTime, newIdempotencyKey } from '@/lib/api';
import {
  fetchShopOrders, isScanRejection, isShopAccessError, markShopOrderPacked, scanShopOrderItem, shopErrorMessage,
  type ShopOrder,
} from '@/lib/shop-api';

const PILL: Record<string, string> = {
  PAID: 'bg-[var(--swiggy-salt)] text-[var(--swiggy-orange-ink)]',
  PICKING: 'bg-[var(--instamart-blue-tint)] text-[var(--instamart-blue)]',
  PACKED: 'bg-[#E8F7F0] text-[var(--veg-green-ink)]',
};
const EASE = 'ease-[cubic-bezier(0.22,1,0.36,1)]';
const field = 'sg-root min-h-[44px] min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-white px-3 text-sm font-semibold text-[var(--text-primary)] placeholder:font-medium placeholder:text-[var(--text-muted)]';

function PackedBadge() {
  return (
    <span role="status" className="sg-anim-pop inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-[#E8F7F0] px-3 text-xs font-extrabold text-[var(--veg-green-ink)]">
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      Packed · Ready for rider
    </span>
  );
}

function OrderCard({ order, onUpdate }: { order: ShopOrder; onUpdate: (o: ShopOrder) => void }) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [shake, setShake] = useState(false);
  const done = order.total_units > 0 && order.scanned_units >= order.total_units;
  const scannable = order.state === 'PAID' || order.state === 'PICKING';
  const packed = order.state === 'PACKED';
  const pct = order.total_units ? Math.min(1, order.scanned_units / order.total_units) : 0;

  async function scan(value: string, mode: 'sku_id' | 'code', key: string) {
    if (busyKey) return;
    setBusyKey(key); setError(''); setOk('');
    try {
      const r = await scanShopOrderItem(order.id, value, newIdempotencyKey(), mode);
      onUpdate(r.order);
      const line = r.order.items.find((i) => i.sku_id === r.scan.sku_id);
      setOk(`Scanned ${line?.name ?? r.scan.sku_id} · ${r.scan.scanned}/${r.scan.qty}`);
      if (mode === 'code') setCode('');
    } catch (e) {
      setError(shopErrorMessage(e));
      if (isScanRejection(e)) setShake(true); // rejected scan: shake, nothing advances
    } finally { setBusyKey(null); }
  }
  function submitCode(e: FormEvent) { e.preventDefault(); if (code.trim()) void scan(code, 'code', 'manual'); }
  async function pack() {
    if (busyKey) return;
    setBusyKey('pack'); setError(''); setOk('');
    try { onUpdate((await markShopOrderPacked(order.id)).order); } catch (e) { setError(shopErrorMessage(e)); setShake(true); } finally { setBusyKey(null); }
  }

  return (
    <li
      onAnimationEnd={() => setShake(false)}
      className={`sg-card sg-card-hover min-w-0 !rounded-xl p-3 ${shake ? 'sg-anim-shake' : ''} ${error ? '!border-[var(--danger-red)]' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="sg-num truncate text-[15px] font-extrabold text-[var(--text-heading)]">#{order.id.slice(-6).toUpperCase()}</p>
          <p className="sg-num text-[11px] font-medium text-[var(--text-muted)]">
            {formatIstTime(order.created_at)}
            {order.picking_at ? ` · picking ${formatIstTime(order.picking_at)}` : ''}
            {order.packed_at ? ` · packed ${formatIstTime(order.packed_at)}` : ''}
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-extrabold tracking-wide ${PILL[order.state] ?? 'bg-[var(--bg-surface-subtle)] text-[var(--text-muted)]'}`}>{order.state}</span>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-surface-subtle)]" role="progressbar" aria-valuemin={0} aria-valuemax={order.total_units} aria-valuenow={order.scanned_units} aria-label="Units scanned">
          <div style={{ transform: `scaleX(${pct})` }} className={`h-full origin-left rounded-full transition-transform duration-500 motion-reduce:transition-none ${EASE} ${done || packed ? 'bg-[var(--veg-green)]' : 'bg-[var(--swiggy-orange)]'}`} />
        </div>
        <span className="sg-num shrink-0 text-xs font-extrabold text-[var(--text-heading)]">{order.scanned_units}/{order.total_units} units</span>
        <span className="sg-num shrink-0 text-xs font-bold text-[var(--text-muted)]">{formatInr(order.total_paise)}</span>
      </div>

      <ul className="mt-3 divide-y divide-[var(--border-default)]">
        {order.items.map((l) => {
          const full = l.scanned >= l.qty;
          return (
            <li key={l.sku_id} className="flex min-h-[52px] items-center gap-2 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-[var(--text-primary)]">{l.name}</p>
                <span className="sg-num inline-block rounded bg-[var(--instamart-blue-tint)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--instamart-blue)]">{l.sku_id}</span>
              </div>
              <span className={`sg-num shrink-0 text-sm font-extrabold ${full ? 'text-[var(--veg-green-ink)]' : 'text-[var(--text-heading)]'}`}>{l.scanned}/{l.qty}</span>
              {scannable && (
                <SwiggyButton variant="secondary" className="min-h-[44px] shrink-0 !px-3" disabled={full || (!!busyKey && busyKey !== l.sku_id)} loading={busyKey === l.sku_id} onClick={() => void scan(l.sku_id, 'sku_id', l.sku_id)} aria-label={`Scan one unit of ${l.name}`}>
                  {full ? 'Done' : 'Scan +1'}
                </SwiggyButton>
              )}
            </li>
          );
        })}
      </ul>

      {scannable && (
        <form onSubmit={submitCode} className="mt-2 flex items-center gap-2">
          <input value={code} onChange={(e) => { setCode(e.target.value); if (error) setError(''); }} maxLength={64} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="Type SKU / code" aria-label="Manual SKU or code" className={field} />
          <SwiggyButton type="submit" className="min-h-[44px] shrink-0" disabled={!code.trim() || (!!busyKey && busyKey !== 'manual')} loading={busyKey === 'manual'}>Scan</SwiggyButton>
        </form>
      )}

      <div aria-live="polite" className="mt-2 empty:hidden">
        {error && <p role="alert" className="sg-anim-fade text-xs font-bold text-[var(--danger-red)]">{error}</p>}
        {!error && ok && <p className="sg-anim-fade text-xs font-bold text-[var(--veg-green-ink)]">{ok}</p>}
      </div>

      {(packed || done) && <div className="mt-2 flex flex-wrap items-center gap-2"><PackedBadge /></div>}
      {order.state === 'PICKING' && done && (
        <SwiggyButton className="mt-2 min-h-[44px] w-full" loading={busyKey === 'pack'} onClick={() => void pack()}>Mark Packed</SwiggyButton>
      )}
    </li>
  );
}

export function OrderQueue({ podId, refreshKey, onLoadingChange }: { podId: string; refreshKey: number; onLoadingChange?: (b: boolean) => void }) {
  const [orders, setOrders] = useState<ShopOrder[] | null>(null);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const my = ++seq.current;
    onLoadingChange?.(true); setError(''); setDenied(false);
    try {
      const r = await fetchShopOrders(podId, 'PAID,PICKING,PACKED');
      if (my === seq.current) setOrders(r.orders);
    } catch (e) {
      if (my !== seq.current) return;
      setOrders([]);
      if (isShopAccessError(e)) setDenied(true); else setError(errorMessage(e));
    } finally { if (my === seq.current) onLoadingChange?.(false); }
  }, [podId, onLoadingChange]);

  useEffect(() => { setOrders(null); void load(); }, [load, refreshKey]);

  const update = (o: ShopOrder) => setOrders((cur) => cur?.map((x) => (x.id === o.id ? o : x)) ?? cur);

  if (orders === null) return <div className="space-y-3" aria-busy="true" aria-label="Loading orders">{[0, 1].map((i) => (
    <div key={i} className="rounded-xl border border-[var(--border-default)] bg-white p-3"><div className="sg-shimmer h-4 w-1/3" /><div className="sg-shimmer mt-3 h-2 w-full" /><div className="mt-3 space-y-2"><ShimmerSkeleton variant="line" /><ShimmerSkeleton variant="line" className="w-2/3" /></div><div className="sg-shimmer mt-3 h-11 w-full" /></div>
  ))}</div>;

  if (denied) return <Empty title="Demo admin access needed" body="Sign in as the demo admin (mock mode or ALLOW_DEMO_ADMIN) to see this pod’s order queue." />;
  if (error) return <div role="alert" className="sg-anim-fade rounded-xl border border-[var(--danger-red)] bg-white p-3 text-sm font-bold text-[var(--danger-red)]">{error}</div>;
  if (!orders.length) return <Empty title="No orders to pick" body="Paid, picking and packed orders for this pod will show up here." />;
  return <ul className="space-y-3">{orders.map((o) => <OrderCard key={o.id} order={o} onUpdate={update} />)}</ul>;
}

export function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="sg-anim-fade rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-4 py-8 text-center">
      <p className="text-sm font-extrabold text-[var(--text-heading)]">{title}</p>
      <p className="mx-auto mt-1 max-w-[280px] text-xs font-medium text-[var(--text-muted)]">{body}</p>
    </div>
  );
}
