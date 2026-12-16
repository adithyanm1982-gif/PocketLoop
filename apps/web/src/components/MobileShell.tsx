'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useMe } from './MeProvider';
import { GlobalAssistant } from './GlobalAssistant';
import { SimulatorDrawer } from './SimulatorDrawer';
import { ToolInspectorDrawer } from './ToolInspectorDrawer';

const ICONS = {
  swiggy: 'M11 4a7 7 0 105 11.9l4 4 1.4-1.4-4-4A7 7 0 0011 4zm0 2a5 5 0 110 10 5 5 0 010-10z',
  pool: 'M8 11a3 3 0 100-6 3 3 0 000 6zM16 11a3 3 0 100-6 3 3 0 000 6zM2 19c0-3 2.7-5 6-5s6 2 6 5M14 14.3c.6-.2 1.3-.3 2-.3 3.3 0 6 2 6 5',
  drop: 'M5 8l7-4 7 4v8l-7 4-7-4zM5 8l7 4 7-4M12 12v8',
  pocket: 'M3 7h16a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2zM3 7l11-3v3M17 14h2',
} as const;

/** Unified 4-tab Swiggy-style navigation. */
const TABS = [
  { href: '/ask', label: 'Swiggy', icon: ICONS.swiggy },
  { href: '/pool', label: 'Live Pool', icon: ICONS.pool },
  { href: '/drop', label: 'Gate Drop', icon: ICONS.drop },
  { href: '/wallet', label: 'Pocket', icon: ICONS.pocket },
] as const;

export function MobileShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? '/';
  const { me } = useMe();
  const active = (href: string) => path === href || path.startsWith(`${href}/`);
  return (
    <div className="relative flex min-h-dvh w-full items-center justify-center overflow-hidden bg-[#E9EAF0] md:p-8">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 hidden bg-[radial-gradient(ellipse_at_50%_48%,rgba(255,255,255,.9),transparent_55%)] md:block" />
      <div className="relative flex h-dvh w-full min-w-0 flex-col overflow-hidden bg-[#F0F0F5] md:h-[min(900px,calc(100dvh-64px))] md:w-[min(430px,calc(100vw-64px))] md:rounded-[2rem] md:border md:border-white/80 md:shadow-[0_28px_90px_rgba(25,31,45,.22)]">
      <header className="z-40 flex shrink-0 items-center gap-2 border-b border-black/[0.06] bg-white/95 px-3 pb-2.5 pt-[max(.75rem,env(safe-area-inset-top))] backdrop-blur-md">
        <Link href="/onboard" className="sw-tap flex min-w-0 items-center gap-2" aria-label="Delivery location. Change on onboarding">
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0 text-[#FC8019]">
            <path fill="currentColor" fillRule="evenodd" d="M12 2a7 7 0 00-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 00-7-7zm0 9.5A2.5 2.5 0 1112 6.5a2.5 2.5 0 010 5z" />
          </svg>
          <span className="min-w-0 leading-tight">
            <span className="flex items-center gap-1 text-[15px] font-extrabold text-[#02060C]">
              <span className="truncate">{me?.gate ?? 'Main Gate'}</span>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0 text-[#02060C]"><path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </span>
            <span className="block truncate text-[11px] font-medium text-[#686B78]">Hostel Block · Campus Drop</span>
          </span>
        </Link>
        <nav aria-label="Shortcuts" className="ml-auto flex shrink-0 items-center gap-1.5">
          <Link
            href="/crew"
            className={`sw-tap inline-flex items-center rounded-full bg-[#1E112A] px-2.5 py-1 text-[11px] font-bold text-[#E6B86A] ${active('/crew') ? 'ring-2 ring-[#E6B86A]/60' : ''}`}
          >
            Dineout
          </Link>
          <Link href="/" className="sw-tap inline-flex items-center rounded-full bg-[#FC8019] px-2.5 py-1 text-[11px] font-bold text-white" aria-label="SWIGGY · PocketLoop home">
            PocketLoop
          </Link>
          <ToolInspectorDrawer />
        </nav>
      </header>

      <SimulatorDrawer />

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-24">{children}</main>

      <nav aria-label="Primary" className="z-40 shrink-0 border-t border-black/[0.05] bg-white/95 pb-[max(.625rem,env(safe-area-inset-bottom))] shadow-sw-nav backdrop-blur-md">
        <ul className="grid grid-cols-4">
          {TABS.map((t) => {
            const on = active(t.href);
            return (
              <li key={t.href} className="relative">
                {on && <span aria-hidden="true" className="absolute left-1/2 top-0 h-[3px] w-8 -translate-x-1/2 rounded-b-full bg-[#FC8019]" />}
                <Link
                  href={t.href}
                  aria-current={on ? 'page' : undefined}
                  className={`sw-tap flex flex-col items-center gap-0.5 pb-2.5 pt-3 text-[11px] ${on ? 'font-extrabold text-[#FC8019]' : 'font-semibold text-[#686B78]'}`}
                >
                  <svg width="22" height="22" viewBox="0 0 24 24" fill={on && t.href === '/ask' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={t.icon} /></svg>
                  {t.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <GlobalAssistant />
      </div>
    </div>
  );
}
