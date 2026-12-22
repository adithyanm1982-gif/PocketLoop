'use client';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { CatalogVenue, MenuItem } from './catalog-api';
import type { Fees } from './datasets';

export interface CartLine {
  key: string; name: string; price: number; veg: boolean; qty: number;
  venueName: string; clusterId: string; feeTierId: string;
}
export interface Order {
  id: string; code: string; lines: CartLine[]; total: number; gate: string; placedAt: number; boostMs: number; collected: boolean;
}
interface CartState {
  lines: CartLine[];
  poolSize: number;
  orders: Order[];
  add: (item: MenuItem, venue: CatalogVenue) => void;
  setQty: (key: string, qty: number) => void;
  setPoolSize: (n: number) => void;
  placeOrder: (total: number, gate: string) => void;
  skipAhead: (id: string, ms: number) => void;
  collect: (id: string) => void;
}

export const lineKey = (venueId: string, itemId: string) => `${venueId}:${itemId}`;

export const useCart = create<CartState>()(
  persist(
    (set) => ({
      lines: [],
      poolSize: 3,
      orders: [],
      add: (item, venue) => set((s) => {
        const key = lineKey(venue.venueId, item.itemId);
        if (s.lines.some((l) => l.key === key)) return { lines: s.lines.map((l) => (l.key === key ? { ...l, qty: l.qty + 1 } : l)) };
        return { lines: [...s.lines, { key, name: item.name, price: item.priceINR, veg: item.isVeg, qty: 1, venueName: venue.name, clusterId: venue.clusterId, feeTierId: venue.feeTierId }] };
      }),
      setQty: (key, qty) => set((s) => ({ lines: qty < 1 ? s.lines.filter((l) => l.key !== key) : s.lines.map((l) => (l.key === key ? { ...l, qty } : l)) })),
      setPoolSize: (poolSize) => set({ poolSize }),
      placeOrder: (total, gate) => set((s) => ({
        lines: [],
        orders: [{ id: `PL-${Date.now().toString(36).toUpperCase()}`, code: String(Math.floor(100000 + Math.random() * 900000)), lines: s.lines, total, gate, placedAt: Date.now(), boostMs: 0, collected: false }, ...s.orders].slice(0, 10),
      })),
      skipAhead: (id, ms) => set((s) => ({ orders: s.orders.map((o) => (o.id === id ? { ...o, boostMs: o.boostMs + ms } : o)) })),
      collect: (id) => set((s) => ({ orders: s.orders.map((o) => (o.id === id ? { ...o, collected: true } : o)) })),
    }),
    { name: 'pocketloop:cart', skipHydration: true },
  ),
);

/** The saved cart is read after mount, so server and first client render match. */
export function useCartReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void Promise.resolve(useCart.persist.rehydrate()).then(() => setReady(true));
  }, []);
  return ready;
}

export function bill(lines: CartLine[], size: number, fees: Fees) {
  const subtotal = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  const tier = lines
    .map((l) => fees.feeTiers.find((t) => t.tierId === l.feeTierId))
    .sort((a, b) => (b?.soloFeeINR ?? 0) - (a?.soloFeeINR ?? 0))[0];
  const delivery = tier?.poolSizePricing.find((p) => p.poolSizeStudents === size)?.pooledPerStudentFeeINR ?? 0;
  const solo = tier?.soloFeeINR ?? 0;
  const platform = lines.length ? fees.platformFeeINRPerStudentOrder : 0;
  return { subtotal, delivery, solo, platform, total: subtotal + delivery + platform };
}