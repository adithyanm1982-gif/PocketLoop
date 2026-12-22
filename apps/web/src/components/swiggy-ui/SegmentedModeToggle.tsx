'use client';

export type Mode = 'MEALS' | 'ESSENTIALS';

/** Sliding-pill Meals | Essentials toggle. Thumb moves via transform only. */
export function SegmentedModeToggle({ value, onChange, className = '' }: {
  value: Mode; onChange: (m: Mode) => void; className?: string;
}) {
  const essentials = value === 'ESSENTIALS';
  const tab = (m: Mode, label: string, active: boolean) => (
    <button
      type="button" role="tab" aria-selected={active} onClick={() => onChange(m)}
      className={`relative z-10 flex-1 min-h-[44px] rounded-full px-4 py-2 text-sm font-bold transition-colors duration-200 hover:bg-black/[.03] ${active ? 'text-white hover:bg-transparent' : 'text-[var(--text-muted)]'}`}
    >
      <span key={active ? 'on' : 'off'} className={`inline-block ${active ? 'sg-pill-pop' : ''}`}>{label}</span>
    </button>
  );
  return (
    <div role="tablist" aria-label="Order mode" className={`sg-root relative flex w-full max-w-xs rounded-full border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] p-1 ${className}`}>
      <span
        aria-hidden="true"
        className="absolute bottom-1 left-1 top-1 w-[calc(50%-4px)] rounded-full motion-reduce:!transition-none"
        style={{
          background: essentials ? 'var(--instamart-blue)' : 'var(--swiggy-orange-ink)',
          transform: essentials ? 'translateX(100%)' : 'translateX(0)',
          transition: 'transform 380ms cubic-bezier(0.22,1,0.36,1), background-color 200ms',
        }}
      />
      {tab('MEALS', 'Meals', !essentials)}
      {tab('ESSENTIALS', 'Essentials', essentials)}
    </div>
  );
}
