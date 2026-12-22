/** Light-grey wave shimmer placeholders. variant: 'card' | 'row' | 'line'. */
export function ShimmerSkeleton({ variant = 'card', className = '' }: { variant?: 'card' | 'row' | 'line'; className?: string }) {
  if (variant === 'line') return <div aria-hidden="true" className={`sg-shimmer h-3 w-full ${className}`} />;
  if (variant === 'row') {
    return (
      <div aria-hidden="true" className={`flex items-center gap-3 ${className}`}>
        <div className="sg-shimmer h-14 w-14 shrink-0 rounded-xl" />
        <div className="flex-1 space-y-2"><div className="sg-shimmer h-3 w-3/4" /><div className="sg-shimmer h-3 w-1/2" /></div>
      </div>
    );
  }
  return (
    <div aria-hidden="true" className={`rounded-xl border border-[var(--border-default)] bg-white p-3 ${className}`}>
      <div className="sg-shimmer aspect-square w-full rounded-lg" />
      <div className="mt-3 space-y-2"><div className="sg-shimmer h-3 w-4/5" /><div className="sg-shimmer h-3 w-2/5" /></div>
    </div>
  );
}
