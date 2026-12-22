'use client';
import Link from 'next/link';

export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const code = error.digest?.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 16);
  return (
    <div role="alert" className="mt-4 space-y-3 rounded-2xl border border-[var(--border-subtle,var(--border-default))] bg-[var(--bg-surface)] p-5 text-center">
      <h1 className="type-h2 text-[var(--text-primary)]">This screen didn’t load</h1>
      <p className="type-body text-[var(--text-muted)]">Something went wrong on our side. Try again, or go back home.</p>
      {code ? <p className="type-caption text-[var(--text-muted)]">Error code: {code}</p> : null}
      <div className="flex flex-wrap justify-center gap-2 pt-1">
        <button type="button" onClick={reset} className="inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 text-sm font-bold bg-[#FF5A00] text-white hover:bg-[#FF6A00]">Try again</button>
        <Link href="/" className="inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 text-sm font-bold border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]">Go home</Link>
      </div>
    </div>
  );
}
