'use client';

/** Swiggy-style ADD that morphs into a − qty + stepper. Every hit area is >= 44px; qty is capped at `max`. */
export function AddStepper({ qty, max, name, onChange }: { qty: number; max: number; name: string; onChange: (q: number) => void }) {
  if (qty <= 0) {
    return (
      <button
        type="button" onClick={() => onChange(1)} disabled={max <= 0} aria-label={`Add ${name}`}
        className="sg-root sg-press sg-anim-pop sg-sheen min-h-[44px] w-full rounded-lg border border-[var(--swiggy-orange)] bg-white text-sm font-extrabold uppercase tracking-wide text-[var(--swiggy-orange-ink)] hover:bg-[var(--swiggy-salt)] disabled:opacity-50"
      >
        ADD
      </button>
    );
  }
  const btn = 'sg-press flex min-h-[44px] w-11 shrink-0 items-center justify-center text-lg font-extrabold text-white disabled:opacity-40';
  return (
    <div role="group" aria-label={`${name} quantity`} className="sg-root sg-anim-pop flex min-h-[44px] w-full items-center justify-between overflow-hidden rounded-lg bg-[var(--swiggy-orange-ink)]">
      <button type="button" className={btn} aria-label={`Remove one ${name}`} onClick={() => onChange(qty - 1)}>−</button>
      <span key={qty} aria-live="polite" className="sg-num sg-anim-pop text-sm font-extrabold text-white">{qty}</span>
      <button type="button" className={btn} aria-label={`Add one more ${name}`} disabled={qty >= max} onClick={() => onChange(Math.min(max, qty + 1))}>+</button>
    </div>
  );
}
