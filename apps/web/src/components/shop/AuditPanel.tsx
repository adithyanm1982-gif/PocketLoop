'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatIST } from '@pocketloop/shared';
import { SwiggyButton } from '@/components/swiggy-ui';
import { newIdempotencyKey } from '@/lib/api';
import { fetchShopAudits, shopErrorMessage, submitShopAudit, type AuditResponse, type ShopAuditRecord } from '@/lib/shop-api';
import { Empty } from './OrderQueue';
import { catalogSkeleton, useShopCatalog } from './useShopCatalog';

/** Same formula as the server: expected > 0 ? |variance| / expected : (counted > 0 ? 100% : 0). */
const pctOf = (expected: number, counted: number) => (expected > 0 ? (Math.abs(counted - expected) / expected) * 100 : counted > 0 ? 100 : 0);
const fmt = (n: number) => `${Math.round(n * 100) / 100}%`;

function VariancePill({ expected, counted }: { expected: number; counted: number }) {
  const v = counted - expected; const pct = pctOf(expected, counted);
  const cls = v === 0 ? 'bg-[var(--bg-surface-subtle)] text-[var(--text-muted)]'
    : pct > 5 ? 'bg-[#FDECEA] text-[#B3261E]' : pct > 2 ? 'bg-[#FFF4D6] text-[#8A5A00]' : 'bg-[var(--bg-surface-subtle)] text-[var(--text-heading)]';
  return <span className={`sg-num inline-flex min-h-[28px] items-center rounded-full px-2.5 text-[11px] font-extrabold transition-colors duration-200 ${cls}`} aria-label={`Variance ${v} units, ${fmt(pct)}`}>{v === 0 ? '0' : `${v > 0 ? '+' : ''}${v} · ${fmt(pct)}`}</span>;
}

const sum = (m: Record<string, number>) => Object.values(m).reduce((a, n) => a + n, 0);
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : formatIST(iso); };

/** Server rules: flagged = max SKU variance > 2% (amber), severe = > 5% (red). */
function AuditPill({ pct, flagged }: { pct: number; flagged: boolean }) {
  const severe = pct > 5; const warn = flagged || pct > 2;
  const cls = severe ? 'bg-[#FDECEA] text-[#B3261E]' : warn ? 'bg-[#FFF4D6] text-[#8A5A00]' : 'bg-[var(--sg-green-tint)] text-[var(--veg-green-ink)]';
  return <span className={`sg-num inline-flex min-h-[28px] shrink-0 items-center rounded-full px-2.5 text-[11px] font-extrabold ${cls}`}>{severe ? 'Severe' : warn ? 'Flagged' : 'OK'} · {fmt(pct)}</span>;
}

/** Collapsible "Recent Audits" history (GET /shop/audits). Loads lazily on first open and again after each saved audit. */
function RecentAudits({ podId, refreshKey }: { podId: string; refreshKey: number }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ShopAuditRecord[] | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current; setError('');
    try { const r = await fetchShopAudits(podId, 10); if (my === seq.current) setRows(r.audits); }
    catch (e) { if (my === seq.current) { setError(shopErrorMessage(e)); setRows((cur) => cur ?? []); } }
  }, [podId]);
  useEffect(() => { if (open) void load(); }, [open, load, refreshKey]);

  return (
    <section aria-label="Recent audits" className="sg-card mt-3 !rounded-xl px-3">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="recent-audits"
        className="sg-press flex min-h-[44px] w-full items-center gap-2 text-left text-sm font-extrabold text-[var(--text-heading)]">
        <span className="flex-1">Recent Audits</span>
        {rows && rows.length > 0 && <span className="sg-num rounded-full bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[11px] font-bold text-[var(--text-muted)]">{rows.length}</span>}
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0 text-[var(--text-muted)] transition-transform duration-300 motion-reduce:transition-none" style={{ transform: open ? 'rotate(180deg)' : 'none' }}><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div id="recent-audits" className="sg-anim-tab pb-3">
          {rows === null ? (
            <div className="space-y-2" aria-busy="true" aria-label="Loading audits"><div className="sg-shimmer h-12 w-full" /><div className="sg-shimmer h-12 w-full" /></div>
          ) : error ? (
            <p role="alert" className="text-xs font-bold text-[#B3261E]">{error}</p>
          ) : rows.length === 0 ? (
            <p className="py-2 text-xs font-medium text-[var(--text-muted)]">No audits saved for this pod yet.</p>
          ) : (
            <ul className="space-y-2">
              {rows.map((a, i) => {
                const exp = sum(a.expected); const cnt = sum(a.counted); const d = cnt - exp;
                return (
                  <li key={a.id} className={`sg-stagger-${Math.min(i, 5) + 1} rounded-lg bg-[var(--bg-surface-subtle)] p-2.5`}>
                    <div className="flex items-center justify-between gap-2">
                      <time dateTime={a.created_at} className="sg-num text-xs font-bold text-[var(--text-heading)]">{when(a.created_at)}</time>
                      <AuditPill pct={a.variance_pct} flagged={a.flagged} />
                    </div>
                    <dl className="sg-num mt-1.5 grid grid-cols-3 gap-2 text-center text-[11px] text-[var(--text-muted)]">
                      <div><dt>Expected</dt><dd className="text-sm font-extrabold text-[var(--text-heading)]">{exp}</dd></div>
                      <div><dt>Counted</dt><dd className="text-sm font-extrabold text-[var(--text-heading)]">{cnt}</dd></div>
                      <div><dt>Net</dt><dd className={`text-sm font-extrabold ${d === 0 ? 'text-[var(--text-heading)]' : d < 0 ? 'text-[#B3261E]' : 'text-[var(--veg-green-ink)]'}`}>{d > 0 ? '+' : ''}{d}</dd></div>
                    </dl>
                  </li>
                );
              })}
            </ul>
          )}
          <SwiggyButton type="button" variant="ghost" size="compact" onClick={() => void load()} className="mt-2 !min-h-[44px] !px-0 !py-0 !text-[var(--swiggy-orange-ink)]">Refresh history</SwiggyButton>
        </div>
      )}
    </section>
  );
}

export function AuditPanel({ podId, onPodPaused }: { podId: string; onPodPaused?: () => void }) {
  const { items, error: loadError, reload } = useShopCatalog(podId);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shake, setShake] = useState(false);
  const [result, setResult] = useState<AuditResponse | null>(null);
  const [savedCount, setSavedCount] = useState(0); // bumps after each saved audit so Recent Audits refetches

  // Pre-fill with expected on_hand; only rows the shopkeeper has not edited follow live refreshes.
  useEffect(() => { if (items) setCounted((c) => Object.fromEntries(items.map((i) => [i.sku_id, c[i.sku_id] ?? String(i.on_hand)]))); }, [items]);

  const valid = !!items?.length && items.every((i) => /^\d+$/.test(counted[i.sku_id] ?? ''));

  async function save() {
    if (!items || busy || !valid) return;
    setBusy(true); setError(''); setResult(null);
    try {
      const r = await submitShopAudit(podId, items.map((i) => ({ sku_id: i.sku_id, qty: Number(counted[i.sku_id]) })), newIdempotencyKey());
      setResult(r);
      setSavedCount((n) => n + 1);
      setCounted({}); // re-prefill from the reconciled on_hand
      await reload();
      if (r.pod_paused) onPodPaused?.();
    } catch (e) { setError(shopErrorMessage(e)); setShake(true); } finally { setBusy(false); }
  }

  if (items === null) return catalogSkeleton;
  if (!podId || !items.length) return <Empty title="No SKUs to audit" body={loadError || 'This pod has no catalog items yet.'} />;

  const maxPct = result ? Math.max(0, ...result.audits.map((a) => a.variance_pct)) : 0;
  return (
    <div>
      {result?.pod_paused && (
        <div role="alert" className="sg-anim-pop mb-3 rounded-xl border border-[#E53935] bg-[#FDECEA] p-3">
          <p className="text-sm font-extrabold text-[#B3261E]">Pod paused after two consecutive &gt;5% variance audits</p>
          <p className="mt-0.5 text-xs font-medium text-[var(--text-heading)]">Students can’t order from this pod until it is reviewed.</p>
        </div>
      )}
      <ul className="space-y-2">
        {items.map((it) => {
          const raw = counted[it.sku_id] ?? String(it.on_hand);
          const ok = /^\d+$/.test(raw);
          return (
            <li key={it.sku_id} className="sg-card sg-card-hover !rounded-xl p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[var(--text-primary)]">{it.name}</p>
                  <span className="sg-num inline-block rounded bg-[var(--instamart-blue-tint)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--instamart-blue)]">{it.sku_id}</span>
                </div>
                <span className="sg-num shrink-0 text-xs font-extrabold text-[var(--text-heading)]">{it.on_hand} expected</span>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <input inputMode="numeric" pattern="[0-9]*" aria-label={`Counted units for ${it.name}`} aria-invalid={!ok} value={raw} disabled={busy}
                  onChange={(e) => { setCounted((c) => ({ ...c, [it.sku_id]: e.target.value.replace(/\D/g, '').slice(0, 5) })); setResult(null); }} onFocus={(e) => e.currentTarget.select()}
                  className={`sg-root sg-num min-h-[44px] w-24 min-w-0 rounded-lg border bg-[var(--bg-surface-subtle)] text-center text-base font-extrabold text-[var(--text-heading)] ${ok ? 'border-[var(--border-default)]' : 'border-[var(--danger-red)]'}`} />
                <span className="text-xs font-medium text-[var(--text-muted)]">counted</span>
                <div className="ml-auto">{ok ? <VariancePill expected={it.on_hand} counted={Number(raw)} /> : <span className="text-[11px] font-bold text-[#B3261E]">Enter a number</span>}</div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="sticky bottom-0 z-floating-bar -mx-3 mt-3 border-t border-[var(--border-default)] bg-white/95 px-3 pb-3 pt-2 backdrop-blur-md">
        <div aria-live="polite" className="empty:hidden">
          {error && <p role="alert" onAnimationEnd={(e) => { if (e.target === e.currentTarget) setShake(false); }} className={`mb-2 text-xs font-bold text-[#B3261E] ${shake ? 'sg-anim-shake' : ''}`}>{error}</p>}
          {result && !result.pod_paused && (
            <div className="sg-anim-pop mb-2 rounded-lg bg-[var(--sg-green-tint)] px-3 py-2 text-xs font-extrabold text-[var(--veg-green-ink)]">
              <span className="sg-num">Audit saved · max variance {fmt(maxPct)}</span>
              {result.flagged && <span className="ml-2 rounded-full bg-[#FFF4D6] px-2 py-0.5 text-[10px] text-[#8A5A00]">Flagged &gt;2%</span>}
            </div>
          )}
          {result?.pod_paused && <p className="sg-num mb-2 text-xs font-extrabold text-[#B3261E]">Audit saved · max variance {fmt(maxPct)}{result.flagged ? ' · Flagged' : ''}</p>}
        </div>
        <SwiggyButton size="touch" className="w-full" disabled={!valid} loading={busy} onClick={() => void save()}>Save Audit</SwiggyButton>
      </div>

      <RecentAudits podId={podId} refreshKey={savedCount} />
    </div>
  );
}
