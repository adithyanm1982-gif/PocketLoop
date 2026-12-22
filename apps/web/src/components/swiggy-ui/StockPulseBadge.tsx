export type StockState = 'LOW' | 'IN_STOCK' | 'PAUSED' | 'LIVE';
const S: Record<StockState, { label: string; color: string; pulse: boolean }> = {
  LOW: { label: 'Low stock', color: 'var(--swiggy-amber-accent)', pulse: true },
  IN_STOCK: { label: 'In stock', color: 'var(--veg-green)', pulse: false },
  PAUSED: { label: 'Paused', color: 'var(--danger-red)', pulse: false },
  LIVE: { label: 'Live', color: 'var(--instamart-blue)', pulse: true },
};

/** Status dot + label; the pulsing ring is transform/opacity only and is disabled for reduced motion. */
export function StockPulseBadge({ state, label, className = '' }: { state: StockState; label?: string; className?: string }) {
  const s = S[state];
  return (
    <span className={`sg-root inline-flex items-center gap-1.5 text-xs font-bold text-[var(--text-heading)] ${className}`}>
      <span aria-hidden="true" className="relative inline-block h-2 w-2" style={{ color: s.color }}>
        {s.pulse && <span className="sg-pulse-ring" />}
        <span className="absolute inset-0 rounded-full bg-current" />
      </span>
      {label ?? s.label}
    </span>
  );
}
