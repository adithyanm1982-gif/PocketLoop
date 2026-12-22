'use client';
import { useState } from 'react';
import { SimulatedBadge } from '@/components/swiggy-ui';
import type { WalletDto } from '@/lib/types';

// Locked values from the PocketLoop business model (1 coin = ₹1).
const WEEKLY_CAP = 40, EXPIRY_DAYS = 30, MIN_BILL = 500, BILL_SHARE = 0.15, TABLE_MAX = 200;

const EARN = [
  { icon: '🍛', title: 'Food pool, 3–4 orders', coins: 5 },
  { icon: '🎉', title: 'Food pool, 5+ orders', coins: 10 },
  { icon: '🛍️', title: 'Essentials, on your own', coins: 4 },
  { icon: '🤝', title: 'Essentials, pooled 3+', coins: 6 },
];

export function WalletHero({ wallet }: { wallet: WalletDto }) {
  const [bill, setBill] = useState(750);
  const coins = wallet.availableCoins;
  const limit = bill >= MIN_BILL ? Math.min(Math.floor(bill * BILL_SHARE), TABLE_MAX) : 0;
  const yours = Math.min(limit, Math.max(0, coins));

  return (
    <div className="space-y-3">
      <div className="rounded-3xl p-5 text-white shadow-xl" style={{ background: 'linear-gradient(145deg, #7A2E12, #3D1608)' }}>
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-extrabold" style={{ color: '#FFD27A' }}>🪙 PocketLoop coins</p>
          <SimulatedBadge />
        </div>
        <p className="mt-3 font-display text-6xl font-extrabold" style={{ color: coins < 0 ? '#FCA5A5' : '#FFD27A' }}>{coins}</p>
        <p className="text-sm text-white">available to use, worth ₹{Math.max(0, coins)} at weekend Dineout</p>
        <div className="mt-4 flex flex-wrap gap-2 text-xs font-bold">
          <span className="rounded-full bg-white/15 px-3 py-1">{wallet.reservedCoins} reserved</span>
          <span className="rounded-full bg-white/15 px-3 py-1">{wallet.expiringSoonCoins} expiring in 7 days</span>
          <span className="rounded-full bg-white/15 px-3 py-1">1 coin = ₹1</span>
        </div>
      </div>

      <div className="rounded-2xl border border-peach-200 bg-peach-50 p-4">
        <h3 className="text-sm font-extrabold">How you earn</h3>
        <ul className="mt-3 grid grid-cols-2 gap-2">
          {EARN.map((e) => (
            <li key={e.title} className="rounded-xl bg-white p-3">
              <span aria-hidden="true" className="text-xl">{e.icon}</span>
              <p className="font-display text-xl font-extrabold text-accent">+{e.coins} coins</p>
              <p className="text-xs font-semibold text-cocoa-soft">{e.title}</p>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-cocoa-soft">
          Up to {WEEKLY_CAP} coins a week. Coins last {EXPIRY_DAYS} days, with reminders 7 days and 2 days before they expire.
        </p>
      </div>

      <div className="rounded-2xl border border-peach-200 bg-white p-4">
        <h3 className="text-sm font-extrabold">Weekend table calculator</h3>
        <label className="mt-2 block text-xs font-bold text-cocoa-soft">
          Table bill: ₹{bill}
          <input type="range" min={300} max={2000} step={50} value={bill} onChange={(e) => setBill(Number(e.target.value))} className="mt-2 w-full accent-[#FF5200]" />
        </label>
        {limit === 0 ? (
          <p className="mt-2 text-sm font-bold">Coins can be used on bills of ₹{MIN_BILL} or more.</p>
        ) : (
          <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
            {[['Table limit', `${limit} coins`], ['You can add', `${yours} coins`], ['Bill after yours', `₹${bill - yours}`]].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-peach-100 p-2">
                <dt className="text-[11px] font-bold text-cocoa-soft">{label}</dt>
                <dd className="font-display text-lg font-extrabold">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="mt-3 text-xs text-cocoa-soft">A table can use up to 15% of the bill, at most {TABLE_MAX} coins. Your crew can pool coins to reach the limit.</p>
      </div>
    </div>
  );
}