'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useMe } from '@/components/MeProvider';

const CARDS = [
  ['/ask', 'Ask', 'Tell PocketLoop what you feel like eating'],
  ['/pool', 'Pool', 'Join a 15-minute drop at your gate'],
  ['/drop', 'Drop', 'Track your drop and pick-up code'],
  ['/wallet', 'Wallet', 'See your coins and what you can redeem'],
  ['/crew', 'Crew', 'Plan a weekend Dineout with friends'],
  ['/plan', 'Plan', 'Set this week’s food budget'],
] as const;

/** Routes by profile state: not signed in / unverified / no pool consent -> /onboard, otherwise /ask. */
export default function Home() {
  const router = useRouter();
  const { me, loading } = useMe();
  const [stay, setStay] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('stay')) { setStay(true); return; } // "/?stay" keeps the launcher open
    if (loading) return;
    router.replace(me && me.verified && me.poolConsent ? '/ask' : '/onboard');
  }, [loading, me, router]);

  return (
    <div className="pt-6">
      <h1 className="text-3xl font-semibold leading-tight">Order together. Pay less for delivery.</h1>
      <p className="mt-3 text-stone-600">Join a 15-minute pool with 3 to 6 people at your gate and earn coins when the drop arrives.</p>
      {!stay && <p role="status" className="mt-4 text-sm text-stone-500">{loading ? 'Checking your account…' : 'Taking you there…'}</p>}
      <ul className="mt-6 grid grid-cols-2 gap-3">
        {CARDS.map(([href, title, text]) => (
          <li key={href}>
            <Link href={href} className="block h-full rounded-xl border border-stone-200 bg-white p-3 hover:border-swiggy-orange">
              <span className="font-semibold">{title}</span>
              <span className="mt-1 block text-xs text-stone-500">{text}</span>
            </Link>
          </li>
        ))}
      </ul>
      {me === null && !loading && <p className="mt-4 text-sm"><Link href="/onboard" className="font-medium text-swiggy-orange underline">Sign in to get started</Link></p>}
    </div>
  );
}
