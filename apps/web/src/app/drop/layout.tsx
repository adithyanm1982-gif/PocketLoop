'use client';
import { LiveOrder } from '@/components/drop/LiveOrder';
import { useCart, useCartReady } from '@/lib/cart';

export default function DropLayout({ children }: { children: React.ReactNode }) {
  const ready = useCartReady();
  const order = useCart((s) => s.orders.find((o) => !o.collected));
  return (
    <>
      {ready && order && <LiveOrder key={order.id} order={order} />}
      {children}
    </>
  );
}