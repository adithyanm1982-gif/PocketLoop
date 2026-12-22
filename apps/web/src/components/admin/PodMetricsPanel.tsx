'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ShimmerSkeleton, SimulatedBadge, SwiggyButton } from '@/components/swiggy-ui';
import { adminPodErrorMessage, fetchPodMetrics, isAdminAccessError, type MetricLabel, type PodMetricsParams, type PodMetricsResponse, type RatioMetric } from '@/lib/admin-pod-api';
import { formatIstTime, formatInr } from '@/lib/api';
import type { PodDto } from '@/lib/pod-api';
import { field, LabelPill, outlineBtn, sectionCard } from './adminUi';

const MAX_PAISE = 10_000_000;
const DEFAULT_BENCHMARK = '5000'; // ₹50 solo rider cost
const DEFAULT_RIDER = '1500'; // ₹15 rider share
const paiseOk = (s: string) => /^\d+$/.test(s) && Number(s) <= MAX_PAISE;
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const secText = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);
const rupeeHint = (s: string) => (paiseOk(s) ? `= ${formatInr(Number(s))}` : 'whole paise, 0 to 10,000,000');

function Card({ title, label, wide, children, foot }: { title: string; label: MetricLabel; wide?: boolean; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className={`sg-root sg-card sg-card-hover sg-anim-fade space-y-1.5 !rounded-xl p-3 ${wide ? 'col-span-2' : ''}`}>
      <div className="flex items-start justify-between gap-1.5">
        <h3 className="text-xs font-bold leading-tight text-[var(--text-muted)]">{title}</h3>
        <LabelPill label={label} />
      </div>
      {children}
      {foot && <p className="text-[11px] leading-snug text-[var(--text-muted)]">{foot}</p>}
    </div>
  );
}
const Big = ({ children }: { children: ReactNode }) => <p className="sg-num text-2xl font-extrabold text-[var(--text-heading)]">{children}</p>;

/** Rate card: "—" + "no <unit> yet" when the denominator is 0 (server returns a safe 0 there). */
function RateCard({ title, m, unit }: { title: string; m: RatioMetric; unit: string }) {
  const none = m.denominator === 0;
  return (
    <Card title={title} label={m.label} foot={none ? `No ${unit} yet` : `${m.numerator.toLocaleString('en-IN')} of ${m.denominator.toLocaleString('en-IN')} ${unit}`}>
      <Big>{none ? '—' : pct(m.value)}</Big>
    </Card>
  );
}

function Metrics({ d, pods }: { d: PodMetricsResponse; pods: PodDto[] }) {
  const nameOf = (id: string) => pods.find((p) => p.id === id)?.name ?? id;
  const { pool, essentials } = d.coinsBySource;
  const total = pool + essentials;
  const c = d.podCostPerOrderPaise;
  const noOrders = d.podOrdersPerDay.totalOrders === 0;
  const delta = c.deltaVsBenchmarkPaise;
  const sh = d.shrinkagePct;
  return (
    <div className="grid grid-cols-2 gap-2">
      <RateCard title="Attach Rate" m={d.attachRate} unit="orders attached to a pool" />

      <Card title="Coins by Source" label={d.coinsBySource.label} wide foot={total === 0 ? 'No coins issued yet' : undefined}>
        <div role="img" aria-label={`Pool ${pool} coins, Essentials ${essentials} coins`} className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--bg-surface-subtle)]">
          {total > 0 && <>
            <div className="h-full bg-[var(--swiggy-orange)] transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(pool / total) * 100}%` }} />
            <div className="h-full bg-[var(--instamart-blue)] transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(essentials / total) * 100}%` }} />
          </>}
        </div>
        <div className="sg-num flex justify-between text-sm font-bold text-[var(--text-heading)]">
          <span><span aria-hidden="true" className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--swiggy-orange)]" />Pool {pool.toLocaleString('en-IN')}</span>
          <span><span aria-hidden="true" className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--instamart-blue)]" />Essentials {essentials.toLocaleString('en-IN')}</span>
        </div>
      </Card>

      <RateCard title="Redemption Rate" m={d.redemptionRate} unit="coins issued" />
      <RateCard title="Expiry Rate" m={d.expiryRate} unit="coins issued" />
      <p className="sg-root col-span-2 -mt-0.5 text-[11px] text-[var(--text-muted)]">Scope: {d.scope.coinsScope} (coins ledger is platform-wide)</p>

      <Card title="Pod Orders / Day" label={d.podOrdersPerDay.label}
        foot={`${d.podOrdersPerDay.totalOrders.toLocaleString('en-IN')} orders over ${d.podOrdersPerDay.observedDays} day${d.podOrdersPerDay.observedDays === 1 ? '' : 's'}`}>
        <Big>{d.podOrdersPerDay.total.toLocaleString('en-IN')}</Big>
        {d.podOrdersPerDay.perPod.length > 1 && (
          <ul className="sg-num space-y-0.5 text-[11px] text-[var(--text-heading)]">
            {d.podOrdersPerDay.perPod.map((p) => <li key={p.pod_id} className="flex justify-between gap-1"><span className="truncate">{nameOf(p.pod_id)}</span><b>{p.ordersPerDay}</b></li>)}
          </ul>
        )}
      </Card>

      <Card title="Avg Pick Time" label={d.avgPickTimeSec.label}
        foot={d.avgPickTimeSec.value === null ? 'Needs orders with picking and packed times' : `${d.avgPickTimeSec.sampleSize} order${d.avgPickTimeSec.sampleSize === 1 ? '' : 's'} sampled`}>
        {d.avgPickTimeSec.value === null ? <p className="text-lg font-extrabold text-[var(--text-muted)]">no data</p> : <Big>{secText(d.avgPickTimeSec.value)}</Big>}
      </Card>

      <RateCard title="Stockout Rate" m={d.stockoutRate} unit="quote attempts hit out-of-stock" />

      <Card title="Shrinkage" label={sh.label}
        foot={sh.receivedValuePaise === 0 ? 'No stock received yet' : `${formatInr(sh.shrinkLossPaise)} lost of ${formatInr(sh.receivedValuePaise)} received`}>
        <Big>{sh.receivedValuePaise === 0 ? '—' : `${sh.value}%`}</Big>
      </Card>

      <Card title="Pod Cost per Order vs Benchmark" label={c.label} wide>
        {noOrders ? (
          <><Big>—</Big><p className="text-[11px] text-[var(--text-muted)]">No orders yet, so there is no per-order cost. Benchmark is {formatInr(c.benchmarkPaise)}.</p></>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Big>{formatInr(c.total)}</Big>
              <span className={`sg-num inline-flex min-h-[28px] items-center rounded-full px-2.5 text-[11px] font-extrabold ${delta > 0 ? 'bg-[#FDECEA] text-[#B3261E]' : delta < 0 ? 'bg-[#E6F4EE] text-[var(--veg-green-ink)]' : 'bg-[var(--bg-surface-subtle)] text-[var(--text-heading)]'}`}>
                {delta === 0 ? 'On benchmark' : `${formatInr(Math.abs(delta))} ${delta > 0 ? 'above' : 'below'} ${formatInr(c.benchmarkPaise)}`}
              </span>
            </div>
            <dl className="sg-num grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-heading)]">
              {([['Pick fee', c.breakdown.pickFeePaise], ['Shelf fee / order', c.breakdown.shelfFeePerOrderPaise], ['Rider share', c.breakdown.riderSharePaise], ['Shrink loss / order', c.breakdown.shrinkLossPerOrderPaise]] as const).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-1"><dt className="text-[var(--text-muted)]">{k}</dt><dd className="font-bold">{formatInr(v)}</dd></div>
              ))}
            </dl>
          </>
        )}
      </Card>

      <Card title="Shop Payout (display only)" label={d.shopPayoutDisplay.label} wide foot={`Pick fee × delivered + monthly shelf fee − shrink above the ${d.assumptions.shrinkAllowancePct}% allowance. Not a real payment.`}>
        {d.shopPayoutDisplay.perPod.length === 0 && <p className="text-sm text-[var(--text-muted)]">No pods yet.</p>}
        <ul className="space-y-2">
          {d.shopPayoutDisplay.perPod.map((p) => (
            <li key={p.pod_id} className="sg-num rounded-lg bg-[var(--bg-surface-subtle)] p-2">
              <div className="flex items-baseline justify-between gap-2"><span className="truncate text-sm font-bold text-[var(--text-heading)]">{nameOf(p.pod_id)}</span><span className="text-lg font-extrabold text-[var(--text-heading)]">{formatInr(p.payoutPaise)}</span></div>
              <p className="text-[11px] text-[var(--text-muted)]">{formatInr(p.pickFeePaise)} × {p.deliveredOrders} delivered + {formatInr(p.shelfFeeMonthPaise)} shelf − {formatInr(p.shrinkPenaltyAboveAllowancePaise)} shrink penalty (shrink {p.shrinkagePct}%)</p>
            </li>
          ))}
        </ul>
      </Card>

      <p className="sg-root col-span-2 text-[11px] text-[var(--text-muted)]">
        {d.scope.pod_id ? 'Pod-filtered' : 'All pods'} · {d.scope.observedDays} observed day{d.scope.observedDays === 1 ? '' : 's'} · updated {formatIstTime(d.generatedAt)}
      </p>
    </div>
  );
}

function MetricsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading metrics" className="grid grid-cols-2 gap-2">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className={`sg-card sg-stagger-${i + 1} space-y-2 !rounded-xl p-3 ${i === 1 ? 'col-span-2' : ''}`}>
          <ShimmerSkeleton variant="line" className="!w-2/3" /><ShimmerSkeleton variant="line" className="!h-6 !w-1/2" /><ShimmerSkeleton variant="line" className="!w-3/4" />
        </div>
      ))}
    </div>
  );
}

export function PodMetricsPanel({ pods, refreshKey }: { pods: PodDto[] | null; refreshKey: number }) {
  const [podId, setPodId] = useState('');
  const [bench, setBench] = useState(DEFAULT_BENCHMARK);
  const [rider, setRider] = useState(DEFAULT_RIDER);
  const [applied, setApplied] = useState<PodMetricsParams>({ benchmark_paise: Number(DEFAULT_BENCHMARK), rider_share_paise: Number(DEFAULT_RIDER) });
  const [data, setData] = useState<PodMetricsResponse | null>(null);
  const [error, setError] = useState<{ text: string; access: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback(async (params: PodMetricsParams) => {
    const mine = ++seq.current; // a slower, older response must never overwrite a newer one
    setLoading(true); setError(null);
    try { const r = await fetchPodMetrics(params); if (mine === seq.current) setData(r); }
    catch (e) { if (mine === seq.current) setError({ text: adminPodErrorMessage(e), access: isAdminAccessError(e) }); }
    if (mine === seq.current) setLoading(false);
  }, []);
  useEffect(() => { void load(applied); }, [load, applied, refreshKey]);

  const valid = paiseOk(bench) && paiseOk(rider);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const next = { ...(podId ? { pod_id: podId } : {}), benchmark_paise: Number(bench), rider_share_paise: Number(rider) };
    if (JSON.stringify(next) === JSON.stringify(applied)) void load(applied); else setApplied(next); // unchanged filters: just refetch
  }
  function pickPod(id: string) {
    setPodId(id);
    if (valid) setApplied({ ...(id ? { pod_id: id } : {}), benchmark_paise: Number(bench), rider_share_paise: Number(rider) });
  }

  return (
    <section aria-label="Swiggy-view pod metrics" className="space-y-3">
      <form onSubmit={submit} className={sectionCard}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="sg-heading text-base">Swiggy-view Metrics</h2>
          <SimulatedBadge />
        </div>
        <label className="block space-y-1 text-xs font-bold text-[var(--text-muted)]">Pod
          <select aria-label="Metrics pod filter" className={field} value={podId} onChange={(e) => pickPod(e.target.value)}>
            <option value="">All pods</option>
            {pods?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block space-y-1 text-xs font-bold text-[var(--text-muted)]">Benchmark (paise)
            <input aria-label="Benchmark paise" inputMode="numeric" className={`${field} sg-num ${paiseOk(bench) ? '' : '!border-[#B3261E]'}`} value={bench} onChange={(e) => setBench(e.target.value.trim())} />
            <span className={`sg-num block text-[11px] font-medium ${paiseOk(bench) ? 'text-[var(--text-muted)]' : 'text-[#B3261E]'}`}>{rupeeHint(bench)}</span>
          </label>
          <label className="block space-y-1 text-xs font-bold text-[var(--text-muted)]">Rider share (paise)
            <input aria-label="Rider share paise" inputMode="numeric" className={`${field} sg-num ${paiseOk(rider) ? '' : '!border-[#B3261E]'}`} value={rider} onChange={(e) => setRider(e.target.value.trim())} />
            <span className={`sg-num block text-[11px] font-medium ${paiseOk(rider) ? 'text-[var(--text-muted)]' : 'text-[#B3261E]'}`}>{rupeeHint(rider)}</span>
          </label>
        </div>
        <SwiggyButton type="submit" className="min-h-[44px] w-full" loading={loading && !!data} disabled={!valid || (loading && !data)}>Refresh</SwiggyButton>
      </form>

      {error ? (
        <div role="alert" className={`${sectionCard} sg-anim-shake`}>
          <p className="text-sm font-semibold text-[#B3261E]">{error.access ? 'Sign in as the demo admin to see metrics.' : error.text}</p>
          {error.access && <p className="text-xs text-[var(--text-muted)]">{error.text}</p>}
          <button type="button" className={`${outlineBtn} w-full border-[var(--swiggy-orange-ink)] text-[var(--swiggy-orange-ink)]`} onClick={() => void load(applied)}>Retry</button>
        </div>
      ) : !data ? <MetricsSkeleton /> : (
        <div className={loading ? 'opacity-60 transition-opacity motion-reduce:transition-none' : 'transition-opacity motion-reduce:transition-none'}><Metrics d={data} pods={pods ?? []} /></div>
      )}
    </section>
  );
}
