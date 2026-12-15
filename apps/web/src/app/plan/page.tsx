'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** The weekly budget lives in the Pocket hub; this keeps old links and bookmarks working. */
export default function PlanPage() {
  const router = useRouter();
  useEffect(() => { router.replace('/wallet'); }, [router]);

  return (
    <div className="pt-4">
      <Link href="/wallet" replace className="sw-tap animate-fade-slide block rounded-2xl bg-white p-5 shadow-sw-card">
        <span className="block text-base font-extrabold">Your budget is now in Swiggy Pocket</span>
        <span className="mt-1 block text-sm font-bold text-swiggy-orange-dark">Open Swiggy Pocket</span>
      </Link>
    </div>
  );
}
