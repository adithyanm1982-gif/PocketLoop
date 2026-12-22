import Link from 'next/link';
import type { ReactNode } from 'react';

const ACTION = 'sg-root sg-press inline-flex min-h-[var(--tap-min)] items-center justify-center rounded-lg bg-[var(--swiggy-orange-ink)] px-4 text-sm font-bold text-white hover:bg-[#FF6A00] active:bg-[#FF5200]';

export interface EmptyStateProps {
  icon?: ReactNode; title: string; description?: string;
  actionLabel?: string; onAction?: () => void; actionHref?: string; compact?: boolean; className?: string;
}

/** Friendly "nothing here yet" view. Action renders as a Link (actionHref) or a button (onAction); >=44px tap target. */
export function EmptyState({ icon, title, description, actionLabel, onAction, actionHref, compact = false, className = '' }: EmptyStateProps) {
  const external = !!actionHref && /^https?:\/\//.test(actionHref);
  return (
    <div className={`sg-root flex flex-col items-center text-center ${compact ? 'gap-2 px-3 py-4' : 'gap-3 px-4 py-10'} ${className}`}>
      {icon && <div aria-hidden="true" className={`text-[var(--text-muted)] ${compact ? 'text-2xl' : 'text-4xl'}`}>{icon}</div>}
      <h2 className={`font-extrabold text-[var(--text-heading)] ${compact ? 'text-sm' : 'text-base'}`}>{title}</h2>
      {description && <p className="max-w-xs text-sm text-[var(--text-muted)]">{description}</p>}
      {actionLabel && actionHref && (external
        ? <a href={actionHref} className={ACTION}>{actionLabel}</a>
        : <Link href={actionHref} className={ACTION}>{actionLabel}</Link>)}
      {actionLabel && !actionHref && onAction && <button type="button" onClick={onAction} className={ACTION}>{actionLabel}</button>}
    </div>
  );
}
