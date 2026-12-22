'use client';
import { useEffect, useState } from 'react';
import { clearShopStaffToken, getShopStaffToken, setShopStaffToken } from '@/lib/shop-api';

/** Compact, collapsible staff-token input. The token lives in sessionStorage only and is sent as x-shop-staff-token on /shop/* calls. */
export function StaffTokenBar({ onChange }: { onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [value, setValue] = useState('');

  useEffect(() => { const t = getShopStaffToken(); setSaved(!!t); setValue(t); }, []); // client-only read: keeps SSR markup stable

  function apply() {
    setShopStaffToken(value);
    setSaved(!!value.trim());
    onChange();
  }
  function clear() {
    clearShopStaffToken();
    setValue(''); setSaved(false);
    onChange();
  }

  return (
    <div className="sg-root">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="shop-staff-token"
        className="sg-press flex min-h-[44px] w-full items-center gap-2 rounded-lg px-1 text-left text-xs font-extrabold text-[var(--text-heading)]">
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0 text-[var(--text-muted)]"><path d="M7 11V8a5 5 0 0110 0v3M6 11h12v9H6z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <span className="flex-1">Staff token</span>
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${saved ? 'bg-[var(--sg-green-tint)] text-[var(--veg-green-ink)]' : 'bg-[var(--bg-surface-subtle)] text-[var(--text-muted)]'}`}>
          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${saved ? 'bg-[var(--veg-green-ink)]' : 'bg-[var(--border-default)]'}`} />
          {saved ? 'Set' : 'Not set'}
        </span>
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0 text-[var(--text-muted)] transition-transform duration-300 motion-reduce:transition-none" style={{ transform: open ? 'rotate(180deg)' : 'none' }}><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <form id="shop-staff-token" className="sg-anim-tab flex items-center gap-2 pb-2" onSubmit={(e) => { e.preventDefault(); apply(); }}>
          <label className="min-w-0 flex-1">
            <span className="sr-only">Shop staff token</span>
            <input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Paste staff token"
              className="sg-root min-h-[44px] w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-3 text-sm font-semibold text-[var(--text-heading)] placeholder:font-medium placeholder:text-[var(--text-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--swiggy-orange-ink)]" />
          </label>
          <button type="submit" disabled={!value.trim()} className="sg-press min-h-[44px] shrink-0 rounded-lg bg-swiggy-orange-dark hover:bg-[#FF6A00] px-4 text-xs font-extrabold text-white disabled:opacity-50">Use</button>
          <button type="button" onClick={clear} disabled={!saved && !value} className="sg-press min-h-[44px] shrink-0 rounded-lg border border-[var(--border-default)] bg-white px-4 text-xs font-extrabold text-[var(--text-heading)] disabled:opacity-50">Clear</button>
        </form>
      )}
    </div>
  );
}
