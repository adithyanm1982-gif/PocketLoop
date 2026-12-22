import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="mt-4 space-y-3 rounded-2xl border border-[var(--border-subtle,var(--border-default))] bg-[var(--bg-surface)] p-5 text-center">
      <p className="numeric type-display text-[var(--text-heading)]">404</p>
      <h1 className="type-h2 text-[var(--text-primary)]">We couldn’t find that page</h1>
      <p className="type-body text-[var(--text-muted)]">The link may be old or mistyped. Ask Swiggy for food, or head home.</p>
      <div className="flex flex-wrap justify-center gap-2 pt-1">
        <Link href="/ask" className="inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 text-sm font-bold bg-[#FF5A00] text-white hover:bg-[#FF6A00]">Ask Swiggy</Link>
        <Link href="/" className="inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 text-sm font-bold border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]">Go home</Link>
      </div>
    </div>
  );
}
