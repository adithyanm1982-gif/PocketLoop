'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useMe } from '@/components/MeProvider';
import { bill, useCart, useCartReady } from '@/lib/cart';
import type { Fees } from '@/lib/datasets';

type Phase = 'scan' | 'verifying' | 'paid';

export function CheckoutView({ fees }: { fees: Fees }) {
  const router = useRouter();
  const { me } = useMe();
  const ready = useCartReady();
  const { lines, poolSize, placeOrder } = useCart();
  const { total } = bill(lines, poolSize, fees);
  const [phase, setPhase] = useState<Phase>('scan');
  const [qr, setQr] = useState('');
  const [left, setLeft] = useState(300);

  useEffect(() => {
    if (!total) return;
    setLeft(300);
    void QRCode.toDataURL(`PocketLoop DEMO payment, Rs ${total}. Not a real payment request.`, { width: 440, margin: 1, color: { dark: '#5A2410', light: '#FFFFFF' } }).then(setQr);
  }, [total]);

  useEffect(() => {
    if (phase !== 'scan') return;
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (phase === 'scan') return;
    const t = setTimeout(() => {
      if (phase === 'verifying') setPhase('paid');
      else {
        placeOrder(total, me?.gate ?? 'Main Gate');
        router.push('/drop');
      }
    }, phase === 'verifying' ? 1800 : 1600);
    return () => clearTimeout(t);
  }, [phase, total, me, placeOrder, router]);

  if (!ready) return <div className="sg-shimmer mt-4 h-96 rounded-3xl" />;
  if (!lines.length) {
    return (
      <div className="pl-card mx-auto mt-6 max-w-md p-8 text-center">
        <p className="font-display text-xl font-extrabold">Nothing to pay for</p>
        <Link href="/ask" className="sw-btn mt-4">Find food</Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-4 text-center">
      <h1>Scan to pay</h1>
      <p className="mt-1 text-sm font-semibold text-cocoa-soft">Demo payment. No money moves.</p>

      <div className="pl-card mt-4 p-6">
        <p className="font-display text-4xl font-extrabold text-accent">₹{total}</p>
        {phase === 'paid' ? (
          <div role="status" className="py-12">
            <span className="pl-pop mx-auto grid h-28 w-28 place-items-center rounded-full bg-peach-500 text-6xl text-white shadow-glow">✓</span>
            <p className="mt-5 font-display text-2xl font-extrabold">Payment successful</p>
            <p className="text-sm text-cocoa-soft">Placing your order</p>
          </div>
        ) : (
          <>
            <div className="relative mx-auto mt-4 w-64 overflow-hidden rounded-3xl border-4 border-peach-500 p-3">
              {qr ? <img src={qr} alt="Demo payment QR code" className="w-full" /> : <div className="sg-shimmer aspect-square w-full" />}
              <span aria-hidden="true" className="absolute inset-x-3 h-1 rounded-full bg-peach-500 shadow-glow" style={{ animation: 'scanline 2.2s ease-in-out infinite alternate' }} />
              <style>{'@keyframes scanline { from { top: 5%; } to { top: 94%; } }'}</style>
            </div>
            <p className="mt-3 text-sm font-bold">
              {left > 0 ? `Code expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Code expired'}
            </p>
            {left > 0 ? (
              <button type="button" disabled={phase === 'verifying'} onClick={() => setPhase('verifying')} className="sw-btn mt-4 w-full">
                {phase === 'verifying' ? 'Checking payment…' : "I've paid"}
              </button>
            ) : (
              <button type="button" onClick={() => setLeft(300)} className="sw-btn mt-4 w-full">Get a new code</button>
            )}
          </>
        )}
      </div>
      {phase === 'scan' && <Link href="/cart" className="sw-btn-ghost mt-3">Back to cart</Link>}
    </div>
  );
}