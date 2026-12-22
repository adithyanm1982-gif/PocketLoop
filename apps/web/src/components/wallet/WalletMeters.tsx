'use client';
import { SimulatedBadge } from '@/components/swiggy-ui';
import type { WalletDto } from '@/lib/types';

const EASE = 'cubic-bezier(0.22,1,0.36,1)';

/** Plum and gold coin card: available, reserved and expiring coins. */
export function WalletHero({ wallet }: { wallet: WalletDto }) {
  const neg = wallet.availableCoins < 0;
  return (
    <div className="sg-root sg-stagger-1 rounded-3xl p-5 text-white shadow-xl" style={{ background: 'linear-gradient(150deg, var(--plum-mid), var(--plum))' }}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-extrabold text-[var(--gold)]">PocketLoop coins</p>
        <SimulatedBadge />
      </div>
      <p className={`sg-num mt-3 text-6xl font-extrabold tracking-tight ${neg ? 'text-red-300' : 'text-[var(--gold)]'}`}>{wallet.availableCoins}</p>
      <p className="text-sm text-white/75">available to use</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <span className="sg-num inline-flex min-h-[28px] items-center rounded-full bg-white/15 px-3 text-xs font-bold">{wallet.reservedCoins} reserved</span>
        <span className={`sg-num inline-flex min-h-[28px] items-center rounded-full px-3 text-xs font-bold ${wallet.expiringSoonCoins > 0 ? 'bg-[var(--gold)] text-[var(--plum)]' : 'bg-white/15'}`}>{wallet.expiringSoonCoins} expiring in 7 days</span>
      </div>
    </div>
  );
}

export function WeeklyCapMeter({ cap }: { cap: WalletDto['weeklyCap'] }) {
  const pct = cap.cap > 0 ? Math.min(1, cap.used / cap.cap) : 0;
  return (
    <section aria-label="Weekly coin cap" className="sg-root sg-card sg-stagger-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="sg-heading text-sm">Weekly coin cap</h3>
        <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-bold text-[var(--text-muted)]" title="Pilot assumption, not an official Swiggy figure.">{cap.label}</span>
      </div>
      <div role="progressbar" aria-label="Coins earned this week" aria-valuemin={0} aria-valuemax={cap.cap} aria-valuenow={cap.used} className="mt-3 h-2.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
        <div className="h-full w-full origin-left rounded-full motion-reduce:!transition-none" style={{ background: pct >= 1 ? 'var(--swiggy-orange-ink)' : 'var(--veg-green-ink)', transform: `scaleX(${pct})`, transition: `transform 700ms ${EASE}` }} />
      </div>
      <p className="sg-num mt-2 flex justify-between text-xs text-[var(--text-muted)]">
        <span><b className="text-[var(--text-heading)]">{cap.used}</b> / {cap.cap} coins this week</span>
        <span>{cap.remaining === 0 ? 'Cap reached' : `${cap.remaining} left`}</span>
      </p>
      <p className="mt-1 text-[11px] text-[var(--text-muted)]">Pool and Essentials coins share this cap.</p>
    </section>
  );
}

export function SourceSplitBar({ split }: { split: WalletDto['sourceSplit'] }) {
  const total = split.POOL + split.ESSENTIALS;
  const seg = (n: number) => ({ flexGrow: n, flexBasis: 0, transition: `flex-grow 700ms ${EASE}` });
  return (
    <section aria-label="Where your coins come from" className="sg-root sg-card sg-stagger-5 p-4">
      <h3 className="sg-heading text-sm">Coin sources</h3>
      <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-[var(--bg-subtle)] motion-reduce:[&>*]:!transition-none" role="img" aria-label={`Pool ${split.POOL} coins, Essentials ${split.ESSENTIALS} coins`}>
        {total > 0 && split.POOL > 0 && <div style={{ ...seg(split.POOL), background: 'var(--veg-green-ink)' }} />}
        {total > 0 && split.ESSENTIALS > 0 && <div style={{ ...seg(split.ESSENTIALS), background: 'var(--instamart-blue)' }} />}
      </div>
      {total === 0 ? <p className="mt-2 text-xs text-[var(--text-muted)]">No unspent coins yet.</p> : (
        <ul className="sg-num mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-heading)]">
          <li className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[var(--veg-green-ink)]" />Pool <b>{split.POOL}</b></li>
          <li className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[var(--instamart-blue)]" />Essentials <b>{split.ESSENTIALS}</b></li>
        </ul>
      )}
    </section>
  );
}