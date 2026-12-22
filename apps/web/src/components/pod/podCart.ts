import { POD_COIN_MAX_PER_ORDER, POD_COIN_RATE_PAISE, POD_MIN_BASKET_PAISE } from '@pocketloop/shared';
import type { PodCatalogItem } from '@/lib/pod-api';

/** sku_id -> qty (only qty >= 1 kept). */
export type PodCart = Record<string, number>;

export interface CartLine { item: PodCatalogItem; qty: number }
export interface CartTotals { count: number; totalPaise: number; eligiblePaise: number; coins: number; coinsCapped: boolean; shortfallPaise: number; meetsMin: boolean; progress: number }

/** Mirrors the server's coinPreview(): floor(eligible / Rs 40), max 10. The server stays authoritative at quote time. */
export function cartTotals(lines: CartLine[]): CartTotals {
  let count = 0, totalPaise = 0, eligiblePaise = 0;
  for (const { item, qty } of lines) {
    count += qty; totalPaise += item.price_paise * qty;
    if (item.earn_coins) eligiblePaise += item.price_paise * qty;
  }
  const raw = Math.floor(eligiblePaise / POD_COIN_RATE_PAISE);
  const shortfallPaise = Math.max(0, POD_MIN_BASKET_PAISE - totalPaise);
  return {
    count, totalPaise, eligiblePaise, coins: Math.min(raw, POD_COIN_MAX_PER_ORDER), coinsCapped: raw >= POD_COIN_MAX_PER_ORDER,
    shortfallPaise, meetsMin: shortfallPaise === 0, progress: Math.min(1, totalPaise / POD_MIN_BASKET_PAISE),
  };
}

export const CATEGORY_EMOJI: Record<string, string> = { 'Instant Food': '🍜', Snacks: '🍿', Beverages: '🥤', Stationery: '✏️', 'Personal Care': '🧴' };
export const CATEGORIES = ['All', 'Instant Food', 'Snacks', 'Beverages', 'Stationery', 'Personal Care'] as const;
