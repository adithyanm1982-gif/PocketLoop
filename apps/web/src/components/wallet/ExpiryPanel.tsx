'use client';
import { useState } from 'react';
import { formatIST } from '@pocketloop/shared';
import { apiFetch, errorMessage } from '@/lib/api';
import type { WalletDto, WalletNotice } from '@/lib/types';

/** Expiring-soon summary + dismissible notice cards (optimistic fade/collapse, rollback on error). */
export function ExpiryPanel({ expiring, notices, onDismissed }: { expiring: WalletDto['expiringSoon']; notices: WalletNotice[]; onDismissed: (id: string) => void }) {
  const [fading, setFading] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const set = (fn: (s: Set<string>) => void) => setFading((p) => { const n = new Set(p); fn(n); return n; });

  async function dismiss(id: string) {
    setError(null); set((s) => s.add(id));
    try {
      await apiFetch<{ id: string; dismissed: true }>(`/wallet/notices/${encodeURIComponent(id)}/dismiss`, { method: 'POST' });
      window.setTimeout(() => { onDismissed(id); set((s) => s.delete(id)); }, 320);
    } catch (e) { set((s) => s.delete(id)); setError(errorMessage(e)); } // rollback: the card fades back in
  }

  if (expiring.total === 0 && notices.length === 0) return null;
  return (
    <section aria-label="Expiring coins" className="sg-root space-y-2">
      {expiring.total > 0 && (
        <div className="sg-card sg-card-hover sg-stagger-3 sg-num !rounded-xl p-3.5">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="text-lg">⏳</span>
            <h3 className="sg-heading flex-1 text-sm">Expiring soon</h3>
            <span className="rounded-full bg-[var(--swiggy-salt)] px-2.5 py-0.5 text-[11px] font-extrabold text-[var(--swiggy-orange-ink)]">{expiring.total} {expiring.total === 1 ? 'coin' : 'coins'}</span>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <span className="inline-flex min-h-[28px] items-center rounded-full border border-[var(--swiggy-tint-mid)] bg-[var(--swiggy-tint-soft)] px-3 text-xs font-bold text-[var(--text-heading)]">
              <b className="mr-1 text-[var(--swiggy-orange-ink)]">{expiring.within7Days}</b> within 7 days
            </span>
            <span className={`inline-flex min-h-[28px] items-center rounded-full px-3 text-xs font-bold ${expiring.within2Days > 0 ? 'bg-[#FDECEA] text-[#B3261E]' : 'border border-[var(--border-default)] bg-white text-[var(--text-muted)]'}`}>
              <b className="mr-1">{expiring.within2Days}</b> within 2 days
            </span>
          </div>
        </div>
      )}
      {error && <p role="alert" className="rounded-xl bg-red-50 p-2.5 text-xs font-semibold text-[#B3261E]">{error} The notice is still here.</p>}
      {notices.map((n) => {
        const gone = fading.has(n.id);
        return (
          <div key={n.id} className="grid motion-reduce:!transition-none" style={{ gridTemplateRows: gone ? '0fr' : '1fr', transition: 'grid-template-rows 320ms cubic-bezier(0.22,1,0.36,1)' }}>
            <div className="overflow-hidden">
              <article className="sg-card flex items-center gap-2 !rounded-xl p-3 motion-reduce:!transition-none" style={{ opacity: gone ? 0 : 1, transform: gone ? 'translateX(24px)' : 'none', transition: 'opacity 240ms ease-out, transform 320ms cubic-bezier(0.22,1,0.36,1)' }}>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[var(--text-heading)]">{n.text}</p>
                  <p className="sg-num mt-0.5 text-xs text-[var(--text-muted)]">{n.coinsExpiring} {n.coinsExpiring === 1 ? 'coin' : 'coins'} · expires {formatIST(n.expiresAt)}</p>
                </div>
                <button type="button" onClick={() => void dismiss(n.id)} disabled={gone} aria-label="Dismiss notice" className="sg-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-subtle)]">✕</button>
              </article>
            </div>
          </div>
        );
      })}
    </section>
  );
}
