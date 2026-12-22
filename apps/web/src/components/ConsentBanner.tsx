import Link from 'next/link';

/** Shown when the student cannot join pools yet (unverified, no pool consent, or no gate). */
export function ConsentBanner({ message = 'Verify your student account, choose a gate and turn on pool consent before joining a pool.' }: { message?: string }) {
  return (
    <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p>{message}</p>
      <Link href="/onboard" className="mt-2 inline-block min-h-[44px] rounded-full bg-swiggy-orange-dark hover:bg-[#FF6A00] px-4 py-1.5 text-xs font-semibold text-white">Finish onboarding</Link>
    </div>
  );
}
