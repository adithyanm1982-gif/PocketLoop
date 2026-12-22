'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ShimmerSkeleton } from '@/components/swiggy-ui/ShimmerSkeleton';

/** The weekly budget lives in the Pocket hub; this keeps old links and bookmarks working. */
export default function PlanPage() {
  const router = useRouter();
  useEffect(() => { router.replace('/wallet'); }, [router]);

  return (
    <div className="space-y-4 pt-4">
      <Link href="/wallet" replace className="sg-card sg-card-hover sg-stagger-1 sg-press block min-h-[44px] p-5">
        <span className="block text-[10px] font-extrabold uppercase tracking-[.16em] text-[var(--swiggy-orange-ink)]">Moved</span>
        <span className="sg-heading mt-1 block text-base">Your budget is now in Swiggy Pocket</span>
        <span className="mt-2 inline-flex min-h-[44px] items-center text-sm font-bold text-[var(--swiggy-orange-ink)]">Open Swiggy Pocket <span aria-hidden="true" className="ml-1">→</span></span>
      </Link>
      <div role="status" aria-label="Opening your Pocket" className="sg-stagger-2 space-y-3">
        <ShimmerSkeleton variant="row" className="sg-card p-3" />
        <ShimmerSkeleton variant="row" className="sg-card p-3" />
      </div>
    </div>
  );
}
