export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="space-y-3 bg-[var(--bg-canvas)] pt-4">
      <span className="sr-only">Loading PocketLoop...</span>
      <div aria-hidden="true" className="space-y-3">
        <div className="sg-shimmer h-7 w-2/5" />
        <div className="rounded-2xl border border-[var(--border-subtle,var(--border-default))] bg-[var(--bg-surface)] p-3">
          <div className="sg-shimmer h-36" />
          <div className="sg-shimmer mt-3 h-4 w-3/5" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-2xl border border-[var(--border-subtle,var(--border-default))] bg-[var(--bg-surface)] flex items-center gap-3 p-3">
            <div className="sg-shimmer h-12 w-12 shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="sg-shimmer h-3 w-3/4" />
              <div className="sg-shimmer h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
