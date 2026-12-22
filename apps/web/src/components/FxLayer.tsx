'use client';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

const CARDS = 'article, h2, .pl-card, .sg-card, .sw-card, [class*="rounded-2xl"], [class*="rounded-3xl"]';
const EASE = 'cubic-bezier(.22,1,.36,1)';
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** App-wide motion: page slide, scroll reveal, auto-sliding photo rows and click ripples. */
export function FxLayer() {
  const path = usePathname();

  useEffect(() => {
    const main = document.getElementById('main-content');
    if (!main || calm()) return;
    main.scrollTop = 0;
    main.firstElementChild?.animate(
      [{ opacity: 0, transform: 'translateX(48px)' }, { opacity: 1, transform: 'none' }],
      { duration: 500, easing: EASE },
    );

    const seen = new WeakSet<Element>();
    const io = new IntersectionObserver((entries) => {
      entries.filter((e) => e.isIntersecting).forEach((e, i) => {
        io.unobserve(e.target);
        const side = e.boundingClientRect.width < window.innerWidth * 0.6 ? (i % 2 ? 30 : -30) : 0;
        e.target.animate(
          [{ opacity: 0, translate: `${side}px 40px` }, { opacity: 1, translate: '0px 0px' }],
          { duration: 600, delay: Math.min(i, 8) * 70, easing: EASE, fill: 'backwards' },
        );
      });
    }, { threshold: 0.08 });

    const scan = () => main.querySelectorAll(CARDS).forEach((el) => {
      if (seen.has(el) || el.closest('[role="dialog"]') || el.parentElement?.closest(CARDS)) return;
      seen.add(el);
      io.observe(el);
    });
    scan();
    const mo = new MutationObserver(scan); // content that loads later
    mo.observe(main, { childList: true, subtree: true });
    return () => { io.disconnect(); mo.disconnect(); };
  }, [path]);

  useEffect(() => {
    if (calm()) return;

    const slide = window.setInterval(() => {
      document.querySelectorAll<HTMLElement>('#main-content .overflow-x-auto').forEach((row) => {
        if (!row.querySelector('img') || row.matches(':hover, :focus-within')) return;
        const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 8;
        row.scrollTo({ left: end ? 0 : row.scrollLeft + 160, behavior: 'smooth' });
      });
    }, 2800);

    const ripple = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest('button, summary, .sw-btn, .pl-chip, nav a')) return;
      const dot = document.createElement('span');
      dot.className = 'fx-ripple';
      dot.style.left = `${e.clientX}px`;
      dot.style.top = `${e.clientY}px`;
      document.body.appendChild(dot);
      dot.animate([{ transform: 'scale(.3)', opacity: 1 }, { transform: 'scale(6)', opacity: 0 }], { duration: 550, easing: 'ease-out' })
        .onfinish = () => dot.remove();
    };
    document.addEventListener('pointerdown', ripple);

    return () => {
      window.clearInterval(slide);
      document.removeEventListener('pointerdown', ripple);
    };
  }, []);

  return null;
}