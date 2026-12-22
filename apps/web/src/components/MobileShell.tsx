'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useMe } from './MeProvider';
import { GlobalAssistant } from './GlobalAssistant';
import { SimulatorDrawer } from './SimulatorDrawer';
import { ToolInspectorDrawer } from './ToolInspectorDrawer';
import { OfflineBanner } from './swiggy-ui/OfflineBanner';
import { Icon, type IconName } from './Icon';
import { Photo } from './food/Photo';

const NAV: [string, string, IconName][] = [
  ['/', 'Discover', 'home'], ['/ask', 'Ask AI', 'spark'], ['/pool', 'Pool', 'pool'], ['/drop', 'Gate drop', 'scooter'], ['/wallet', 'Pocket', 'wallet'],
];
const MORE: [string, string, IconName][] = [
  ['/crew', 'Dineout', 'table'], ['/plan', 'Weekly plan', 'calendar'], ['/onboard', 'Onboarding', 'cap'], ['/shop', 'Shop console', 'store'], ['/admin', 'Demo admin', 'tools'],
];
const BANNERS: Record<string, [title: string, sub: string, photoA: string, photoB: string]> = {
  '/ask': ['What are you craving?', 'Search every dish around campus', 'Chicken Dum Biryani', 'Cold Coffee'],
  '/pool': ['Share the table, split the fee', 'Join a hostel pool and pay less for delivery', 'Chicken Mandi Full', 'Samosa Chaat'],
  '/drop': ['Your food is on the move', 'Track the gate drop and collect with your OTP', 'Masala Dosa', 'Idli Sambar'],
  '/wallet': ['Your food pocket', 'Weekly budget and weekend coins', 'Chocolate Brownie', 'Cold Coffee'],
  '/crew': ['Weekend with your crew', 'Dineout tables and group treats', 'Al Faham Chicken Full', 'Margherita Pizza'],
  '/plan': ['A tasty week, planned', 'Eat well inside your budget', 'South Indian Meals', 'Veg Noodles'],
  '/onboard': ['Pull up a chair', 'Set up your campus profile', 'Idli Sambar', 'Veg Puff'],
  '/shop': ['Pod shop counter', 'Orders, stock and receiving', 'Veg Puff', 'Samosa Chaat'],
  '/admin': ['Demo control room', 'Drive the simulation', 'Chicken Shawarma Plate', 'Gobi Manchurian'],
};

export function MobileShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? '/';
  const { me } = useMe();
  const on = (href: string) => (href === '/' ? path === '/' || path.startsWith('/menu') : path.startsWith(href));
  const banner = BANNERS[path];

  return (
    <div className="app-frame relative flex h-dvh w-full flex-col overflow-hidden">
      <header className="relative z-shell-nav shrink-0 bg-white/90 pt-[var(--safe-top)] backdrop-blur">
        <div className="mx-auto flex h-[var(--header-h)] max-w-[1200px] items-center gap-2 px-3">
          <Link href="/" aria-label="PocketLoop home" className="pl-wiggle flex items-center gap-2">
            <span className="grid h-11 w-11 place-items-center rounded-[16px_16px_16px_4px] bg-gradient-to-br from-peach-400 to-mango text-cocoa shadow-glow">
              <Icon name="bowl" className="h-6 w-6" />
            </span>
            <span className="hidden font-display text-2xl font-extrabold text-cocoa sm:block">PocketLoop</span>
          </Link>
          <Link href="/onboard" className="flex min-h-[44px] max-w-[9rem] items-center gap-1 rounded-full bg-peach-100 px-3 text-xs font-extrabold transition hover:bg-peach-200">
            <Icon name="pin" className="h-4 w-4 shrink-0 text-accent" />
            <span className="truncate">{me?.gate ?? 'Main Gate'}</span>
          </Link>

          <nav aria-label="Primary" className="mx-auto hidden gap-1 rounded-full border border-peach-200 bg-white p-1 lg:flex">
            {NAV.map(([href, label, icon]) => (
              <Link key={href} href={href} aria-current={on(href) ? 'page' : undefined}
                className="pl-wiggle flex min-h-[44px] items-center gap-2 rounded-full px-4 text-sm font-extrabold text-cocoa-soft transition hover:bg-peach-100 aria-[current=page]:bg-gradient-to-r aria-[current=page]:from-peach-400 aria-[current=page]:to-mango aria-[current=page]:text-cocoa aria-[current=page]:shadow-glow">
                <Icon name={icon} />{label}
              </Link>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2 lg:ml-0">
            <ToolInspectorDrawer />
            <details key={path} className="relative">
              <summary aria-label="More pages" className="grid h-11 w-11 cursor-pointer list-none place-items-center rounded-full bg-peach-100 transition hover:bg-peach-200">
                <Icon name="menu" />
              </summary>
              <div className="pl-pop absolute right-0 top-14 z-sheet w-56 origin-top-right rounded-3xl border border-peach-200 bg-white p-2 shadow-sw-float">
                {MORE.map(([href, label, icon]) => (
                  <Link key={href} href={href} className="pl-wiggle flex items-center gap-3 rounded-2xl px-3 py-3 text-sm font-extrabold transition hover:bg-peach-100">
                    <span className="grid h-9 w-9 place-items-center rounded-full bg-peach-100 text-accent"><Icon name={icon} /></span>
                    {label}
                  </Link>
                ))}
              </div>
            </details>
          </div>
        </div>
        <div className="pl-awning absolute inset-x-0 top-full" aria-hidden="true" />
      </header>

      <SimulatorDrawer />

      <main id="main-content" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overflow-x-clip pb-[calc(var(--bottom-nav-h)+var(--safe-bottom)+var(--robot-fab-clearance))] pt-4">
        <div className="mx-auto max-w-[1200px] px-4">
          <OfflineBanner />
          {banner && (
            <section className="relative mt-3 overflow-hidden rounded-[32px] bg-gradient-to-br from-peach-200 via-peach-100 to-[#FFE9B8] px-5 py-7 md:px-9 md:py-10">
              <div className="relative z-raised max-w-[68%]">
                <p className="font-display text-2xl font-extrabold leading-tight md:text-4xl">{banner[0]}</p>
                <p className="mt-1 text-sm font-semibold text-cocoa-soft">{banner[1]}</p>
              </div>
              <Photo name={banner[2]} className="pl-float !absolute -right-5 -top-4 h-28 w-28 rounded-full border-4 border-white shadow-sw-float md:right-24 md:h-40 md:w-40" />
              <Photo name={banner[3]} className="pl-float !absolute -bottom-6 right-16 h-20 w-20 rounded-full border-4 border-white shadow-sw-float [animation-delay:-2.5s] md:right-6 md:h-28 md:w-28" />
            </section>
          )}
          <div className={banner && path !== '/ask' ? 'mx-auto max-w-3xl' : ''}>{children}</div>
        </div>
      </main>

      <nav aria-label="Mobile" className="absolute inset-x-3 bottom-[calc(10px+var(--safe-bottom))] z-shell-nav grid h-[68px] grid-cols-5 rounded-[28px] border border-peach-200 bg-white/95 shadow-sw-nav backdrop-blur lg:hidden">
        {NAV.map(([href, label, icon]) => (
          <Link key={href} href={href} aria-current={on(href) ? 'page' : undefined} className="group flex flex-col items-center justify-center gap-0.5 text-[11px] font-extrabold text-cocoa-soft aria-[current=page]:text-cocoa">
            <span className="grid h-9 w-11 place-items-center rounded-full transition-all duration-300 group-aria-[current=page]:-translate-y-3 group-aria-[current=page]:h-12 group-aria-[current=page]:w-12 group-aria-[current=page]:bg-gradient-to-br group-aria-[current=page]:from-peach-400 group-aria-[current=page]:to-mango group-aria-[current=page]:shadow-glow">
              <Icon name={icon} />
            </span>
            <span className="group-aria-[current=page]:-mt-2">{label}</span>
          </Link>
        ))}
      </nav>
      <GlobalAssistant />
    </div>
  );
}