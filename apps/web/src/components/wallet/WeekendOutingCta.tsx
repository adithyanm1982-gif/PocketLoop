import Link from 'next/link';

/** Friday 5 PM IST onwards (server flag). Renders nothing when false. */
export function WeekendOutingCta({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <div className="sg-root sg-card sg-card-hover sg-stagger-2 !rounded-xl !border-[var(--veg-green-ink)] !bg-[var(--sg-green-tint)] p-4">
      <p className="text-xs font-bold uppercase tracking-wide text-[var(--veg-green-ink)]">It’s the weekend</p>
      <p className="sg-heading mt-0.5 text-lg">Plan a weekend outing</p>
      <p className="mt-0.5 text-sm text-[var(--text-muted)]">Put your coins to work at Dineout with your crew.</p>
      <Link href="/crew" className="sg-press sg-sheen mt-3 inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-swiggy-orange-dark px-4 text-sm font-bold text-white hover:bg-[#FF6A00]">Plan a weekend outing</Link>
    </div>
  );
}
