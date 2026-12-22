'use client';
import { useEffect, useRef, useState } from 'react';

/** "You will earn N coins after delivery". The number re-triggers a pop when `coins` changes. */
export function CoinPreviewPill({ coins, className = '' }: { coins: number; className?: string }) {
  const [tick, setTick] = useState(0);
  const prev = useRef(coins);
  useEffect(() => { if (prev.current !== coins) { prev.current = coins; setTick((t) => t + 1); } }, [coins]);
  return (
    <span
      className={`sg-root sg-num inline-flex items-center gap-1.5 rounded-full border border-[var(--swiggy-tint-mid)] bg-[var(--swiggy-tint-soft)] px-3 py-1 text-xs font-semibold text-[var(--text-heading)] ${className}`}
      aria-live="polite"
    >
      <span aria-hidden="true" className="inline-block h-3.5 w-3.5 rounded-full bg-[var(--swiggy-amber-accent)] shadow-[inset_0_0_0_2px_rgba(255,255,255,.55)]" />
      You will earn{' '}
      <span key={tick} className={`inline-block font-extrabold text-[var(--swiggy-orange-ink)] ${tick ? 'sg-anim-pop' : ''}`}>{coins}</span>
      {' '}coin{coins === 1 ? '' : 's'} after delivery
    </span>
  );
}
