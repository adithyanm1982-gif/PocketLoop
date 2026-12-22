'use client';
import Link from 'next/link';
import { bill, useCart, useCartReady } from '@/lib/cart';
import type { Fees } from '@/lib/datasets';
import { Photo } from '@/components/food/Photo';

export function CartView({ fees }: { fees: Fees }) {
  const ready = useCartReady();
  const { lines, poolSize, setQty, setPoolSize } = useCart();
  const b = bill(lines, poolSize, fees);

  if (!ready) return <div className="sg-shimmer mt-4 h-64 rounded-3xl" />;
  if (!lines.length) {
    return (
      <div className="pl-card mx-auto mt-6 max-w-xl p-8 text-center">
        <h1 className="text-2xl font-extrabold">Your cart is empty</h1>
        <Link href="/ask" className="sw-btn mt-4">Find something to eat</Link>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-2xl space-y-4 py-4">
      <h1>Your cart</h1>
      {lines.map((l) => (
        <article key={l.key} className="pl-card flex items-center gap-3 p-3">
          <Photo name={l.name} className="h-20 w-20 shrink-0 rounded-2xl" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-extrabold">{l.name}</p>
            <p className="truncate text-xs text-cocoa-soft">{l.venueName}</p>
            <p className="font-display text-lg font-extrabold">₹{l.price * l.qty}</p>
          </div>
          <div className="flex items-center rounded-full border-2 border-peach-500 font-extrabold text-accent">
            <button type="button" className="h-11 w-10" aria-label={`Remove one ${l.name}`} onClick={() => setQty(l.key, l.qty - 1)}>−</button>
            <span className="min-w-6 text-center">{l.qty}</span>
            <button type="button" className="h-11 w-10" aria-label={`Add one ${l.name}`} onClick={() => setQty(l.key, l.qty + 1)}>+</button>
          </div>
        </article>
      ))}

      <section className="pl-card p-5">
        <h2 className="text-lg font-extrabold">Students sharing delivery</h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {[3, 4, 5, 6].map((n) => <button key={n} type="button" aria-pressed={poolSize === n} onClick={() => setPoolSize(n)} className="pl-chip">{n}</button>)}
        </div>
      </section>

      <section className="pl-card space-y-2 p-5 text-sm font-semibold">
        <p className="flex justify-between"><span>Items</span><span>₹{b.subtotal}</span></p>
        <p className="flex justify-between"><span>Pooled delivery</span><span><s className="mr-2 text-cocoa-soft">₹{b.solo}</s>₹{b.delivery}</span></p>
        <p className="flex justify-between"><span>Platform fee</span><span>₹{b.platform}</span></p>
        <p className="flex justify-between border-t-2 border-dashed border-peach-300 pt-3 font-display text-2xl font-extrabold"><span>To pay</span><span>₹{b.total}</span></p>
      </section>
      <Link href="/checkout" className="sw-btn w-full">Proceed to payment</Link>
    </div>
  );
}