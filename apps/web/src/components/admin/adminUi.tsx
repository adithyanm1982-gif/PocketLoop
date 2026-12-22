import type { MetricLabel } from '@/lib/admin-pod-api';

/** Shared look for the Phase 11B admin panels (Swiggy tokens from swiggy-ui/tokens.css). */
export const field = 'sg-root min-h-[44px] min-w-0 w-full rounded-lg border border-[var(--border-default)] bg-white px-3 text-base font-semibold text-[var(--text-primary)] placeholder:font-medium placeholder:text-[var(--text-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--swiggy-orange-ink)]';
export const sectionCard = 'sg-root sg-card space-y-3 !rounded-xl p-3';
export const outlineBtn = 'sg-root sg-press inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border bg-white px-4 text-sm font-bold transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50';

export function LabelPill(_props: { label: MetricLabel }) {
  return null;
}

export interface Msg { ok: boolean; text: string; n: number }
/** Green confirmation or red error. A new `n` re-mounts the node so the rejectShake replays on every failure. */
export function Feedback({ msg }: { msg: Msg | null }) {
  if (!msg) return null;
  return (
    <p key={msg.n} role={msg.ok ? 'status' : 'alert'}
      className={`sg-root rounded-lg px-3 py-2 text-sm font-semibold ${msg.ok ? 'sg-anim-pop bg-[#E6F4EE] text-[var(--veg-green-ink)]' : 'sg-anim-shake bg-[#FDECEA] text-[#B3261E]'}`}>
      {msg.text}
    </p>
  );
}
