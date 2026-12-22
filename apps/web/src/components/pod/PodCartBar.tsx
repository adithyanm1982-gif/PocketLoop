'use client';
import { POD_MIN_BASKET_PAISE } from '@pocketloop/shared';
import { formatInr } from '@/lib/api';
import { CoinPreviewPill, SwiggyButton } from '@/components/swiggy-ui';
import type { CartTotals } from './podCart';

/** Sticky thumb-zone bar. Lives inside the scrolling <main>, so it always rests above the bottom nav. */
export function PodCartBar({ totals, onOpen }: { totals: CartTotals; onOpen: () => void }) {
  if (totals.count < 1) return null;
  return (
    <div className="sg-root sticky bottom-0 z-floating-bar -mx-4 px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2">
      <div className="sg-anim-bar rounded-2xl border border-[var(--border-default)] bg-white p-3 shadow-[0_-8px_30px_-12px_rgba(40,44,63,0.25)]">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="sg-num text-xs font-semibold text-[var(--text-muted)]">{totals.count} {totals.count === 1 ? 'item' : 'items'}</p>
            <p key={totals.totalPaise} className="sg-num sg-anim-pop text-lg font-extrabold leading-tight text-[var(--text-heading)]">{formatInr(totals.totalPaise)}</p>
          </div>
          <SwiggyButton size="touch" onClick={onOpen} className="!rounded-xl shrink-0 px-6">View Cart</SwiggyButton>
        </div>
        <div className="mt-2.5" aria-hidden={totals.meetsMin}>
          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-surface-subtle)]" role="progressbar" aria-valuemin={0} aria-valuemax={POD_MIN_BASKET_PAISE / 100} aria-valuenow={Math.min(totals.totalPaise, POD_MIN_BASKET_PAISE) / 100} aria-label="Progress to ₹99 minimum basket">
            <div className="h-full w-full origin-left rounded-full" style={{ background: totals.meetsMin ? 'var(--veg-green)' : 'var(--swiggy-orange)', transform: `scaleX(${totals.progress})`, transition: 'transform 420ms cubic-bezier(0.22,1,0.36,1)' }} />
          </div>
          <p className={`sg-num mt-1.5 text-xs font-semibold ${totals.meetsMin ? 'text-[var(--veg-green-ink)]' : 'text-[var(--text-muted)]'}`} role="status">
            {totals.meetsMin ? 'Minimum basket reached' : `Add ${formatInr(totals.shortfallPaise)} more to checkout`}
          </p>
        </div>
        <div className="mt-2">
          {totals.coins > 0
            ? <CoinPreviewPill coins={totals.coins} />
            : <span className="text-xs font-medium text-[var(--text-muted)]">Add coin-eligible items to earn coins</span>}
        </div>
      </div>
    </div>
  );
}
