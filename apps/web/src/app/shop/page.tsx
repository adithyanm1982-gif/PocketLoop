'use client';
import { StockAlerts } from '@/components/shop/StockAlerts';
import { useCallback, useEffect, useState } from 'react';
import { SimulatedBadge } from '@/components/swiggy-ui';
import { Empty, OrderQueue } from '@/components/shop/OrderQueue';
import { ReceiveStockPanel } from '@/components/shop/ReceiveStockPanel';
import { AuditPanel } from '@/components/shop/AuditPanel';
import { StaffTokenBar } from '@/components/shop/StaffTokenBar';
import { errorMessage } from '@/lib/api';
import { fetchPods, type PodDto } from '@/lib/pod-api';

const TABS = [{ id: 'orders', label: 'Orders' }, { id: 'receive', label: 'Receive' }, { id: 'audit', label: 'Audit' }] as const;
type TabId = (typeof TABS)[number]['id'];

export default function ShopPage() {
  const [tab, setTab] = useState<TabId>('orders');
  const [pods, setPods] = useState<PodDto[] | null>(null);
  const [podId, setPodId] = useState('');
  const [podError, setPodError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [authKey, setAuthKey] = useState(0); // bumped when the staff token changes: reload pods + remount panels
  const [loading, setLoading] = useState(false);
  const onLoadingChange = useCallback((b: boolean) => setLoading(b), []);

  const loadPods = useCallback(() =>
    fetchPods().then((r) => { setPods(r.pods); setPodId((cur) => cur || r.pods[0]?.id || ''); }).catch((e) => { setPods((cur) => cur ?? []); setPodError(errorMessage(e)); }), []);
  useEffect(() => { void loadPods(); }, [loadPods, authKey]);
  const onTokenChange = useCallback(() => { setPodError(''); setAuthKey((k) => k + 1); }, []);

  function onTabKey(e: React.KeyboardEvent, i: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const n = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]!;
    setTab(n.id); document.getElementById(`shop-tab-${n.id}`)?.focus();
  }

  return (
    <div className="sg-root min-w-0 bg-white pb-6">
      <header className="sg-sticky-header z-section-header space-y-2 px-3 pb-0 pt-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex min-h-[32px] min-w-0 items-center truncate rounded-full bg-[var(--instamart-blue-tint)] px-3 text-xs font-extrabold text-[var(--instamart-blue)]">Essentials Pod Console</span>
          <SimulatedBadge className="shrink-0" />
          <button type="button" onClick={() => setRefreshKey((k) => k + 1)} aria-label="Refresh orders" className="sg-press ml-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border-default)] bg-white text-[var(--text-heading)]">
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className={loading ? 'sg-spin' : ''}><path d="M20 12a8 8 0 11-2.6-5.9M20 4v5h-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
        <StaffTokenBar onChange={onTokenChange} />
        {pods && pods.length > 0 && (
          <label className="block">
            <span className="sr-only">Partner pod</span>
            <select value={podId} onChange={(e) => setPodId(e.target.value)} className="sg-root min-h-[44px] w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-3 text-sm font-bold text-[var(--text-heading)]">
              {pods.map((p) => <option key={p.id} value={p.id}>{p.shop_name} · {p.gate}{p.status === 'PAUSED' ? ' (paused)' : ''}</option>)}
            </select>
          </label>
        )}
        <div role="tablist" aria-label="Console sections" className="flex">
          {TABS.map((t, i) => (
            <button key={t.id} id={`shop-tab-${t.id}`} role="tab" type="button" aria-selected={tab === t.id} aria-controls={`shop-panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)} onKeyDown={(e) => onTabKey(e, i)}
              className={`sg-press relative min-h-[44px] flex-1 text-sm font-extrabold transition-colors duration-200 ${tab === t.id ? 'text-[var(--swiggy-orange-ink)]' : 'text-[var(--text-muted)]'}`}>
              {t.label}
              <span aria-hidden="true" className={`absolute inset-x-3 bottom-0 h-[3px] origin-center rounded-full bg-[var(--swiggy-orange)] transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${tab === t.id ? 'scale-x-100 opacity-100' : 'scale-x-50 opacity-0'}`} />
            </button>
          ))}
        </div>
      </header>

      <div key={`${tab}-${authKey}`} role="tabpanel" id={`shop-panel-${tab}`} aria-labelledby={`shop-tab-${tab}`} className="sg-anim-tab px-3 pt-3">
        {podId && <StockAlerts key={`${podId}-${tab}`} podId={podId} />}
        {tab === 'orders' && (pods === null
          ? <div className="space-y-3" aria-busy="true" aria-label="Loading pods"><div className="sg-shimmer sg-stagger-1 h-28 w-full rounded-xl" /><div className="sg-shimmer sg-stagger-2 h-28 w-full rounded-xl" /></div>
          : !podId
            ? <Empty title="No pods available" body={podError || 'There is no Essentials Pod to run yet. Seed the demo data and refresh.'} />
            : <OrderQueue podId={podId} refreshKey={refreshKey} onLoadingChange={onLoadingChange} />)}
        {tab === 'receive' && (podId ? <ReceiveStockPanel key={podId} podId={podId} /> : <Empty title="No pod selected" body="Pick a pod to receive stock." />)}
        {tab === 'audit' && (podId ? <AuditPanel key={podId} podId={podId} onPodPaused={() => void loadPods()} /> : <Empty title="No pod selected" body="Pick a pod to audit." />)}
      </div>
    </div>
  );
}
