import type { ReactNode } from 'react';
import { SwiggyButton } from './SwiggyButton';

/** Presentational shell only: caller supplies image, text, price, badge slot and either an ADD handler or a full-width `action` (e.g. a stepper). */
export function ProductCardShell({ image, title, subtitle, meta, price, badge, onAdd, addLabel = 'ADD', addDisabled, action, dimmed, className = '' }: {
  image?: ReactNode; title: string; subtitle?: string; meta?: ReactNode; price: string; badge?: ReactNode;
  onAdd?: () => void; addLabel?: string; addDisabled?: boolean; /** replaces the ADD button; rendered full-width under the price */ action?: ReactNode;
  dimmed?: boolean; className?: string;
}) {
  return (
    <article className={`sg-root sg-card sg-card-hover sg-zoom group relative flex flex-col overflow-hidden !rounded-xl ${className}`}>
      <div className={`relative aspect-square overflow-hidden bg-[var(--bg-surface-subtle)] ${dimmed ? 'opacity-60' : ''}`}>
        <div className="sg-zoom-target h-full w-full">{image}</div>
      </div>
      {badge && <div className="absolute left-2 top-2">{badge}</div>}
      <div className="flex flex-1 flex-col gap-1 p-3">
        <h3 className={`sg-heading line-clamp-2 text-sm ${dimmed ? 'opacity-70' : ''}`}>{title}</h3>
        {subtitle && <p className="text-xs text-[var(--text-muted)]">{subtitle}</p>}
        {meta}
        {action ? (
          <div className="mt-auto flex flex-col gap-2 pt-2">
            <span className="sg-num text-sm font-bold text-[var(--text-primary)]">{price}</span>
            {action}
          </div>
        ) : (
          <div className="mt-auto flex items-center justify-between pt-2">
            <span className="sg-num text-sm font-bold text-[var(--text-primary)]">{price}</span>
            <SwiggyButton variant="secondary" onClick={onAdd} disabled={addDisabled} className="!rounded-lg !px-4 !py-1 !text-xs uppercase">{addLabel}</SwiggyButton>
          </div>
        )}
      </div>
    </article>
  );
}
