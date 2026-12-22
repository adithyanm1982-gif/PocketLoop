'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCart, useCartReady } from '@/lib/cart';

export function CartBar() {
  const path = usePathname();
  const ready = useCartReady();
  const lines = useCart((s) => s.lines);
  const count = lines.reduce((n, l) => n + l.qty, 0);
  if (!ready || !count || path === '/cart' || path === '/checkout') return null;
  const subtotal = lines.reduce((n, l) => n + l.price * l.qty, 0);
  return (
    <Link href="/cart" key={count} className="sw-btn pl-pop !fixed bottom-[calc(var(--bottom-nav-h)+70px)] left-1/2 z-floating-bar w-[min(90vw,380px)] -translate-x-1/2 !justify-between !bg-peach-500 !py-3 text-white">
      <span>{count} {count === 1 ? 'item' : 'items'}, ₹{subtotal}</span>
      <span>View cart</span>
    </Link>
  );
}