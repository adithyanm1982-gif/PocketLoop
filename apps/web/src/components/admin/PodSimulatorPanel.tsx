'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { ShimmerSkeleton, SimulatedBadge, SwiggyButton } from '@/components/swiggy-ui';
import {
  adminPodErrorMessage, deliverPodOrder, handoffPodOrder, injectPodVariance, refundPodOrder, runExpiryNudgeNow, seedPodsAdmin,
} from '@/lib/admin-pod-api';
import { newIdempotencyKey } from '@/lib/api';
import type { PodDto } from '@/lib/pod-api';
import { Feedback, field, outlineBtn, sectionCard, type Msg } from './adminUi';

type Props = {
  pods: PodDto[] | null; podsError: string; selectedPodId: string; onSelectPod: (id: string) => void;
  /** Re-fetch GET /pods (after seeding). */ onReloadPods: () => void;
  /** Tell the metrics panel its numbers may have changed. */ onChanged: () => void;
};
const MAX_QTY = 100000;

export function PodSimulatorPanel({ pods, podsError, selectedPodId, onSelectPod, onReloadPods, onChanged }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [orderId, setOrderId] = useState('');
  const [qty, setQty] = useState('2');
  const [sku, setSku] = useState('');
  const [msgs, setMsgs] = useState<Record<string, Msg | null>>({});
  const seq = useRef(0);
  const say = (k: string, ok: boolean, text: string) => setMsgs((m) => ({ ...m, [k]: { ok, text, n: ++seq.current } }));

  /** One action at a time; success and failure both land in that section's message. */
  async function run(section: string, key: string, fn: () => Promise<string>, refresh = true) {
    if (busy) return;
    setBusy(key); setMsgs((m) => ({ ...m, [section]: null }));
    try { say(section, true, await fn()); if (refresh) onChanged(); } catch (e) { say(section, false, adminPodErrorMessage(e, key === 'handoff' || key === 'deliver' || key === 'refund' ? key : undefined)); }
    setBusy(null);
  }

  const id = orderId.trim();
  const qtyNum = /^\d+$/.test(qty) ? Number(qty) : NaN;
  const qtyOk = Number.isInteger(qtyNum) && qtyNum >= 1 && qtyNum <= MAX_QTY;
  const step = (d: number) => setQty(String(Math.min(MAX_QTY, Math.max(1, (Number.isInteger(qtyNum) ? qtyNum : 2) + d))));
  const noPods = pods !== null && pods.length === 0;

  return (
    <section aria-label="Essentials Pod Simulator" className="space-y-3">
      <div className={sectionCard}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="sg-heading text-base">Essentials Pod Simulator</h2>
          <SimulatedBadge />
        </div>
        <p className="text-xs text-[var(--text-muted)]">Demo controls only. No real stock, riders, orders or money move.</p>
        {pods === null && !podsError && <ShimmerSkeleton variant="line" className="h-11" />}
        {podsError && (
          <div className="space-y-2">
            <p role="alert" className="rounded-lg bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#B3261E]">{podsError}</p>
            <button type="button" className={`${outlineBtn} border-[var(--border-default)] text-[var(--text-heading)]`} onClick={onReloadPods}>Retry</button>
          </div>
        )}
        {noPods && <p className="rounded-lg bg-[var(--bg-surface-subtle)] px-3 py-2 text-sm text-[var(--text-heading)]">No pods yet. Tap “Seed Pods” below to create the simulated campus pods.</p>}
        {!!pods?.length && (
          <label className="block space-y-1 text-xs font-bold text-[var(--text-muted)]">Pod
            <select aria-label="Pod" className={field} value={selectedPodId} onChange={(e) => onSelectPod(e.target.value)}>
              {pods.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.status}</option>)}
            </select>
          </label>
        )}
      </div>

      <div className={sectionCard}>
        <h3 className="sg-heading text-sm">1 · Seed Pods</h3>
        <p className="text-xs text-[var(--text-muted)]">Idempotent: a second tap adds nothing.</p>
        <SwiggyButton className="min-h-[44px] w-full" loading={busy === 'seed'} disabled={!!busy && busy !== 'seed'}
          onClick={() => void run('seed', 'seed', async () => {
            const r = await seedPodsAdmin(); onReloadPods();
            const s = r.seeded;
            return s.pods + s.skus + s.moves === 0 ? 'Nothing new to seed: pods already exist.' : `Seeded ${s.pods} pods, ${s.skus} SKUs, ${s.moves} stock moves.`;
          })}>Seed Pods</SwiggyButton>
        <Feedback msg={msgs.seed ?? null} />
      </div>

      <div className={sectionCard}>
        <h3 className="sg-heading text-sm">2 · Order State Simulator</h3>
        <input aria-label="Pod order ID" className={field} value={orderId} onChange={(e) => setOrderId(e.target.value)} placeholder="Paste pod order ID"
          autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} />
        <div className="grid grid-cols-3 gap-2">
          <SwiggyButton variant="secondary" className="min-h-[44px] !px-2" disabled={!id || (!!busy && busy !== 'handoff')} loading={busy === 'handoff'}
            onClick={() => void run('order', 'handoff', async () => { const r = await handoffPodOrder(id); return r.replayed ? 'Already handed to rider (no change).' : 'Handed to rider: PACKED → HANDED_TO_RIDER.'; })}>Handoff</SwiggyButton>
          <SwiggyButton className="min-h-[44px] !px-2" disabled={!id || (!!busy && busy !== 'deliver')} loading={busy === 'deliver'}
            onClick={() => void run('order', 'deliver', async () => {
              const r = await deliverPodOrder(id);
              return r.replayed ? 'Already delivered: no extra coins granted.' : `Delivered. ${r.coins.granted} coin${r.coins.granted === 1 ? '' : 's'} granted.`;
            })}>Deliver</SwiggyButton>
          <button type="button" className={`${outlineBtn} border-[#B3261E] text-[#B3261E] hover:bg-[#FDECEA] !px-2`} disabled={!id || !!busy} aria-busy={busy === 'refund' || undefined}
            onClick={() => void run('order', 'refund', async () => {
              const r = await refundPodOrder(id);
              return r.reversal.replayed ? 'Already refunded: nothing more reversed.' : r.reversal.reversed === 0 ? 'Refunded. No coins had been granted to reverse.' : `Refunded. ${r.reversal.reversed} coins reversed.`;
            })}>{busy === 'refund' ? '…' : 'Refund'}</button>
        </div>
        <p className="text-[11px] text-[var(--text-muted)]">Handoff needs PACKED · Deliver needs HANDED_TO_RIDER (grants coins once) · Refund needs DELIVERED (reverses coins).</p>
        <Feedback msg={msgs.order ?? null} />
      </div>

      <div className={sectionCard}>
        <h3 className="sg-heading text-sm">3 · Inject Shrink Variance</h3>
        <input aria-label="SKU id (optional)" className={field} value={sku} onChange={(e) => setSku(e.target.value)} placeholder="SKU id (optional, default: first in stock)"
          autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Decrease quantity" className={`${outlineBtn} w-11 border-[var(--border-default)] !px-0 text-lg`} onClick={() => step(-1)} disabled={!!busy}>−</button>
          <input aria-label="Units to drop" inputMode="numeric" className={`${field} sg-num text-center`} value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          <button type="button" aria-label="Increase quantity" className={`${outlineBtn} w-11 border-[var(--border-default)] !px-0 text-lg`} onClick={() => step(1)} disabled={!!busy}>+</button>
        </div>
        <button type="button" className={`${outlineBtn} w-full border-[#8A5A00] text-[#8A5A00] hover:bg-[#FFF4D6]`} disabled={!selectedPodId || !qtyOk || !!busy} aria-busy={busy === 'inject' || undefined}
          onClick={() => void run('inject', 'inject', async () => {
            const r = await injectPodVariance(selectedPodId, { ...(sku.trim() ? { sku_id: sku.trim() } : {}), drop_qty: qtyNum, key: newIdempotencyKey().slice(0, 64) });
            if (r.injected_delta === 0) return `Nothing removed from ${r.sku_id}: it has ${r.on_hand} on hand.`;
            return `Removed ${-r.injected_delta} of ${r.sku_id}. On hand now ${r.on_hand}. Run Audit in /shop to see the shrink.`;
          })}>{busy === 'inject' ? 'Injecting…' : 'Inject Variance'}</button>
        {!selectedPodId && <p className="text-[11px] text-[var(--text-muted)]">Select a pod first.</p>}
        {!qtyOk && <p className="text-[11px] text-[#B3261E]">Enter a whole number from 1 to {MAX_QTY.toLocaleString('en-IN')}.</p>}
        <p className="text-xs text-[var(--text-muted)]">Drops are capped at the SKU’s current stock. Then open <Link href="/shop" className="font-bold text-[var(--swiggy-orange-ink)] underline">/shop</Link> and run an Audit.</p>
        <Feedback msg={msgs.inject ?? null} />
      </div>

      <div className={sectionCard}>
        <h3 className="sg-heading text-sm">4 · Run Expiry Nudge</h3>
        <SwiggyButton variant="secondary" className="min-h-[44px] w-full" loading={busy === 'nudge'} disabled={!!busy && busy !== 'nudge'}
          onClick={() => void run('nudge', 'nudge', async () => {
            const r = await runExpiryNudgeNow();
            return r.created === 0 ? `No new notices. ${r.considered} expiring grants considered.` : `Created ${r.created} notice${r.created === 1 ? '' : 's'} from ${r.considered} expiring grants.`;
          }, false)}>Run Expiry Nudge</SwiggyButton>
        <Feedback msg={msgs.nudge ?? null} />
      </div>
    </section>
  );
}
