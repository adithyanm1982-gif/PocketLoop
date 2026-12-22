'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, formatInr } from '@/lib/api';
import { cancelPodOrder, forgetPodOrderId, getPodOrder, listMyPodOrders, podErrorMessage, recallPodOrderIds, standalonePodOrder, type PodOrderView } from '@/lib/pod-api';
import { CoinPreviewPill, ShimmerSkeleton, SimulatedBadge, SwiggyButton } from '@/components/swiggy-ui';

/** The student's Essentials orders from GET /pod-orders (newest first). Empty list = nothing rendered. Only an unexpected endpoint failure falls back to the old locally remembered ids (404/403 ids dropped). */
export function usePodOrders() {
  const [orders, setOrders] = useState<PodOrderView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const pendingActions = useRef(0);
  const actionVersion = useRef(0);
  const requestVersion = useRef(0);
  const hasLoaded = useRef(false);
  const load = useCallback(async (initial: boolean) => {
    try {
      return (await listMyPodOrders()).orders;
    } catch (e) {
      // Keep the original remembered-id fallback for the first load only.
      if (!initial) throw e;
      const results = await Promise.all(recallPodOrderIds().map(async (id) => {
        try { return await getPodOrder(id); }
        catch (e) { if (e instanceof ApiClientError && (e.status === 404 || e.status === 403)) forgetPodOrderId(id); return null; }
      }));
      return results.filter((o): o is PodOrderView => !!o);
    }
  }, []);
  const refresh = useCallback(async () => {
    if (!mounted.current || inFlight.current || pendingActions.current > 0) return;
    inFlight.current = true;
    const request = ++requestVersion.current;
    const action = actionVersion.current;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const next = await load(!hasLoaded.current);
      if (!mounted.current || request !== requestVersion.current ||
          action !== actionVersion.current || pendingActions.current > 0) return;
      setOrders(next);
      hasLoaded.current = true;
      setLoaded(true);
    } catch {
      if (mounted.current && request === requestVersion.current &&
          action === actionVersion.current && pendingActions.current === 0) {
        setRefreshError('Could not refresh Essentials orders. Try again.');
      }
      // Never replace previously loaded orders on a failed refresh.
    } finally {
      if (mounted.current && request === requestVersion.current) {
        inFlight.current = false;
        setRefreshing(false);
      }
    }
  }, [load]);
  useEffect(() => {
    mounted.current = true;
    const onFocus = () => { void refresh(); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    void refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted.current = false;
      ++requestVersion.current;
      inFlight.current = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh]);
  const onActionPending = useCallback((pending: boolean) => {
    if (pending) ++actionVersion.current;
    pendingActions.current = Math.max(0, pendingActions.current + (pending ? 1 : -1));
    if (mounted.current) setActionPending(pendingActions.current > 0);
  }, []);
  const replace = useCallback((o: PodOrderView) => {
    if (mounted.current) setOrders((p) => p.map((x) => (x.order.id === o.order.id ? o : x)));
  }, []);
  return { orders, loaded, reload: refresh, replace, refreshing, refreshError, actionPending, onActionPending };
}

const STATUS: Record<string, { label: string; cls: string }> = {
  QUOTED: { label: 'Awaiting payment', cls: 'bg-[var(--bg-surface-subtle)] text-[var(--text-muted)]' },
  PAID: { label: 'Paid', cls: 'bg-[var(--instamart-blue-tint)] text-[var(--instamart-blue)]' },
  PICKING: { label: 'Picking', cls: 'bg-[var(--instamart-blue-tint)] text-[var(--instamart-blue)]' },
  PACKED: { label: 'Packed', cls: 'bg-[var(--instamart-blue-tint)] text-[var(--instamart-blue)]' },
  HANDED_TO_RIDER: { label: 'With rider', cls: 'bg-[var(--instamart-blue-tint)] text-[var(--instamart-blue)]' },
  DELIVERED: { label: 'Delivered', cls: 'bg-[#E8F7F0] text-[var(--veg-green-ink)]' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-red-50 text-[#B3261E]' },
};

function PodOrderCard({ o, defaultOpen }: { o: PodOrderView; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const st = STATUS[o.state] ?? STATUS.PAID!;
  const count = o.items.reduce((n, i) => n + i.qty, 0);
  const coins = o.coinPreview.coins;
  return (
    <article className="sg-root sg-card-hover overflow-hidden rounded-xl border border-[var(--instamart-blue-mid)] bg-[var(--instamart-blue-tint)] [box-shadow:var(--sg-shadow-card)]">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="sg-press flex min-h-[44px] w-full items-center gap-3 p-3 text-left">
        <div className="min-w-0 flex-1">
          <p className="sg-heading truncate text-sm">Essentials order</p>
          <p className="sg-num text-xs text-[var(--text-muted)]">{count} {count === 1 ? 'item' : 'items'} · {formatInr(o.order.total_paise)}</p>
        </div>
        <span className={`sg-num shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold ${st.cls}`}>{st.label}</span>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" className="shrink-0 text-[var(--text-muted)] motion-reduce:!transition-none" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 250ms cubic-bezier(0.22,1,0.36,1)' }}><path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="sg-anim-tab space-y-2 border-t border-[#7BD3FE]/60 bg-white p-3">
          <ul className="space-y-1 text-sm">
            {o.items.map((i) => (
              <li key={i.sku_id} className="flex justify-between gap-3"><span className="min-w-0 truncate text-[var(--text-heading)]">{i.name} <span className="sg-num text-[var(--text-muted)]">× {i.qty}</span></span><span className="sg-num font-semibold">{formatInr(i.price_paise * i.qty)}</span></li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            {o.state === 'CANCELLED' ? null : o.state === 'DELIVERED'
              ? <span className="sg-num inline-flex rounded-full bg-[#E8F7F0] px-3 py-1 text-xs font-bold text-[var(--veg-green-ink)]">{coins > 0 ? `Earned ${coins} ${coins === 1 ? 'coin' : 'coins'}` : 'No coins on this order'}</span>
              : coins > 0 ? <CoinPreviewPill coins={coins} /> : <span className="text-xs text-[var(--text-muted)]">No coin-eligible items</span>}
            <span className="text-xs text-[var(--text-muted)]">{o.pool_id ? 'Attached to your drop' : 'Gate pickup'}</span>
            <SimulatedBadge />
          </div>
        </div>
      )}
    </article>
  );
}

/** Amber action card shown when an attached pool went UNFILLED. */
function ChoiceBanner({ o, onUpdated, onActionPending }: { o: PodOrderView; onUpdated: (v: PodOrderView) => void; onActionPending: (pending: boolean) => void }) {
  const [busy, setBusy] = useState<null | 'keep' | 'cancel'>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const actionInFlight = useRef(false);
  async function run(kind: 'keep' | 'cancel') {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    onActionPending(true);
    setBusy(kind); setError(null);
    try {
      const v = kind === 'keep' ? await standalonePodOrder(o.order.id) : await cancelPodOrder(o.order.id);
      setDone(kind === 'keep' ? 'Kept as a standalone order. Pick it up at the gate.' : 'Order cancelled. Your payment is refunded.');
      onUpdated(v);
    } catch (e) { setError(podErrorMessage(e)); setShake((n) => n + 1); } finally { actionInFlight.current = false; onActionPending(false); setBusy(null); }
  }
  if (done) return <p role="status" className="sg-anim-pop rounded-xl bg-[#E8F7F0] p-3 text-sm font-bold text-[var(--veg-green-ink)]">{done}</p>;
  return (
    <div role="alert" className="sg-root sg-anim-pop rounded-xl border-2 border-[#8A5300] bg-[#FFF4D6] p-4 [box-shadow:0_10px_28px_-14px_rgba(242,184,75,0.7)]">
      <p className="text-xs font-extrabold uppercase tracking-wide text-[#8A5300]">Your drop didn’t fill</p>
      <p className="sg-heading mt-0.5 text-base">What should we do with your Essentials order?</p>
      <p className="sg-num mt-0.5 text-sm text-[var(--text-heading)]">{o.items.reduce((n, i) => n + i.qty, 0)} items · {formatInr(o.order.total_paise)}</p>
      {error && <p key={shake} className="sg-anim-shake mt-2 rounded-lg bg-white p-2 text-sm font-semibold text-[#B3261E]">{error}</p>}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <SwiggyButton size="touch" onClick={() => void run('keep')} loading={busy === 'keep'} disabled={!!busy} className="min-h-[44px] flex-1 !rounded-xl">Keep as standalone</SwiggyButton>
        <SwiggyButton variant="secondary" size="touch" onClick={() => void run('cancel')} loading={busy === 'cancel'} disabled={!!busy} className="min-h-[44px] flex-1 !rounded-xl">Cancel &amp; refund</SwiggyButton>
      </div>
    </div>
  );
}

export function PodOrdersSection({ orders, loaded, onUpdated, nested, onRefresh, refreshing, refreshError, actionPending, onActionPending }: { orders: PodOrderView[]; loaded: boolean; onUpdated: (v: PodOrderView) => void; nested: boolean; onRefresh: () => Promise<void>; refreshing: boolean; refreshError: string | null; actionPending: boolean; onActionPending: (pending: boolean) => void }) {
  if (!loaded) return <div role="status" aria-label="Loading Essentials orders"><ShimmerSkeleton variant="row" className="sg-card p-3" /></div>;
  if (orders.length === 0 && !refreshError) return null;
  const awaiting = orders.filter((o) => o.awaitingStudentChoice);
  return (
    <section aria-label="Essentials orders" className="space-y-2">
      {awaiting.map((o) => <ChoiceBanner key={o.order.id} o={o} onUpdated={onUpdated} onActionPending={onActionPending} />)}
      <div className="flex items-center justify-between gap-2">
        <h2 className={`sg-root sg-heading text-sm ${nested ? 'ml-3 border-l-2 border-[var(--instamart-blue)] pl-2' : ''}`}>Essentials with your drop</h2>
        <SwiggyButton variant="ghost" size="compact" onClick={() => void onRefresh()} loading={refreshing} disabled={refreshing || actionPending} aria-label="Refresh Essentials orders" className="min-h-[44px] shrink-0 !rounded-xl">
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </SwiggyButton>
      </div>
      {refreshError && <p role="status" className="text-xs text-[var(--text-muted)]">{refreshError}</p>}
      <div className={`space-y-2 ${nested ? 'ml-3 border-l-2 border-[var(--instamart-blue-mid)] pl-2' : ''}`}>
        {orders.map((o, i) => <div key={o.order.id} className={`sg-stagger-${Math.min(i + 2, 6)}`}><PodOrderCard o={o} defaultOpen={i === 0 && o.state !== 'CANCELLED'} /></div>)}
      </div>
    </section>
  );
}

export function EssentialsEmptyLink() {
  return <Link href="/ask?mode=essentials" className="sg-press inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[var(--instamart-blue)] px-4 text-sm font-bold text-white hover:bg-[#0041D1]">Shop Essentials</Link>;
}
