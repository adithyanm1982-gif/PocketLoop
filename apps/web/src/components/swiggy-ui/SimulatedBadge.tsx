import type { HTMLAttributes, ReactNode } from 'react';

/**
 * Canonical pill stamp for every simulated item/metric (components/SimulatedBadge re-exports this).
 * `simulated` = neutral (muted ink on subtle surface, 4.8:1+). `assumption` = untested pilot number (amber ink #8A5300 on #FFF4D6, 5.5:1+).
 * Props are the union of all existing callers: variant, legacy `label`, `children`, `className` (+ optional `title`, span attrs).
 */
export type SimulatedBadgeProps = {
  variant?: 'simulated' | 'assumption';
  /** legacy prop kept for existing callers */ label?: string;
  children?: ReactNode;
  className?: string;
  title?: string;
} & Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'className' | 'title'>;

const TONE = {
  simulated: 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
  assumption: 'border-[#E8C468] bg-[#FFF4D6] text-[var(--amber-ink)]',
} as const;

export function SimulatedBadge({ variant = 'simulated', label: labelProp, children, className = '', title: titleProp, ...rest }: SimulatedBadgeProps) {
  const label = children ?? labelProp ?? (variant === 'assumption' ? 'Assumption' : 'Simulated');
  const title = titleProp ?? (variant === 'assumption'
    ? 'Pilot assumption - not an official Swiggy figure.'
    : 'Simulated for this demo. No real money or stock moves.');
  return (
    <span
      {...rest}
      title={title}
      className={`sg-root inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${TONE[variant]} ${className}`}
    >
      {label}
    </span>
  );
}
