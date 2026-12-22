'use client';

export interface ErrorStateProps { title?: string; message: string; onRetry?: () => void; retryLabel?: string; code?: string; className?: string }

/** Keep only the first line, max 200 chars, so a stack trace or long raw error can never be rendered. */
const plain = (m: string) => {
  const first = ((m ?? '').split('\n')[0] ?? '').trim();
  const safe = /^\s*at\s|Error:.*\bat\b/.test(first) ? '' : first;
  return (safe || 'Something went wrong. Please try again.').slice(0, 200);
};

/** Accessible error view: role="alert", danger-ink accent, optional >=44px retry. Never prints stack traces. */
export function ErrorState({ title = 'Something went wrong', message, onRetry, retryLabel = 'Try again', code, className = '' }: ErrorStateProps) {
  return (
    <div role="alert" className={`sg-root flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-peach-300 bg-white px-4 py-6 text-center ${className}`}>
      <h2 className="text-lg font-extrabold text-[var(--danger-ink)]">{title}</h2>
      <p className="max-w-xs text-sm text-[var(--text-primary)]">{plain(message)}</p>
      {code && <p className="text-[11px] text-[var(--text-muted)]">Code: {code.slice(0, 40)}</p>}
      {onRetry && (
        <button type="button" onClick={onRetry} className="sw-btn sg-press">{retryLabel}</button>
      )}
    </div>
  );
}