import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type SwiggyButtonVariant = 'primary' | 'secondary' | 'ghost' | 'dineout' | 'pod';
export type SwiggyButtonSize = 'default' | 'compact' | 'touch';

const V: Record<SwiggyButtonVariant, string> = {
  primary: 'bg-[var(--swiggy-orange-ink)] text-white hover:bg-[#FF6A00] active:bg-[#FF5200] hover:shadow-[0_10px_24px_-10px_rgba(191,59,0,.55)]',
  secondary: 'border border-[var(--swiggy-orange)] bg-white text-[var(--swiggy-orange-ink)] hover:bg-[var(--swiggy-salt)]',
  ghost: 'bg-transparent text-[var(--text-heading)] hover:bg-[var(--bg-surface-subtle)]',
  dineout: 'bg-[var(--dineout-mint)] text-[var(--dineout-deep)] hover:bg-[var(--dineout-mint-bright)]',
  /** Instamart / pod blue: white text 5.85:1 (rest), 8.13:1 (hover #003FCC), active #0033AD. */
  pod: 'bg-[#0050FF] text-white hover:bg-[#003FCC] active:bg-[#0033AD] disabled:shadow-none focus-visible:[outline:var(--focus-ring-pod)] focus-visible:[outline-offset:var(--focus-ring-offset)]',
};

/** default = original padding/text (unchanged); compact = chips/bars; touch = standalone CTA with 44px minimum height. */
const SIZE: Record<SwiggyButtonSize, string> = {
  default: 'px-4 py-2.5 text-sm',
  compact: 'px-3 py-1.5 text-xs',
  touch: 'min-h-[var(--tap-min)] px-4 py-2.5 text-sm',
};

export function SwiggyButton({ variant = 'primary', size = 'default', loading = false, disabled, children, className = '', ...rest }: {
  variant?: SwiggyButtonVariant; size?: SwiggyButtonSize; loading?: boolean; children?: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`sg-root sg-press sg-sheen inline-flex items-center justify-center gap-2 rounded-lg font-bold transition-[background-color,box-shadow] duration-200 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none ${SIZE[size]} ${V[variant]} ${className}`}
    >
      {loading && <span aria-hidden="true" className="sg-spin h-4 w-4 rounded-full border-2 border-current border-t-transparent" />}
      {children}
    </button>
  );
}
