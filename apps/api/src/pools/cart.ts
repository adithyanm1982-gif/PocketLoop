/** Server-side cart pricing. Client-supplied prices are never trusted. */
import { randomUUID } from 'node:crypto';
import { DELIVERY_DISCOUNT_PAISE, type CartItem } from '@pocketloop/shared';
import type { ManagedSwiggyGateway } from '../mcp/gateway';
import { SwiggyError } from '../mcp/types';
import { PoolError } from './errors';

type Obj = Record<string, any>;
export type LlmGateway = Pick<ManagedSwiggyGateway, 'callAsLlm'>;

export interface ItemRequest { itemId: string; quantity: number }
export interface PricedCart { toPayPaise: number; freeDelivery: boolean; items: CartItem[] }

/** Cart errors that mean the order cannot be placed; everything else (auth, network) propagates. */
const UNAVAILABLE: Record<string, string> = {
  ITEM_OUT_OF_STOCK: 'ITEM_OUT_OF_STOCK',
  ITEM_NOT_FOUND: 'ITEM_OUT_OF_STOCK',
  RESTAURANT_CLOSED: 'RESTAURANT_CLOSED',
  RESTAURANT_NOT_FOUND: 'RESTAURANT_CLOSED',
  CART_CAP_EXCEEDED: 'CART_CAP_EXCEEDED',
};

/** Simulated delivery discount on pooled orders. A cart with free delivery already gets coins only (no discount). */
export const pooledPaise = (soloCartTotalPaise: number, freeDelivery = false): number =>
  freeDelivery ? soloCartTotalPaise : Math.max(0, soloCartTotalPaise - DELIVERY_DISCOUNT_PAISE);

/** A user has one Food cart, so our own rebuilds for that user run one at a time. */
const chains = new Map<string, Promise<unknown>>();
function withCartLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(userId) ?? Promise.resolve()).then(fn, fn);
  const tail = next.catch(() => undefined);
  chains.set(userId, tail);
  void tail.then(() => { if (chains.get(userId) === tail) chains.delete(userId); });
  return next;
}

const totals = (lines: Array<[string, number]>) => {
  const m = new Map<string, number>();
  for (const [id, q] of lines) m.set(id, (m.get(id) ?? 0) + q);
  return JSON.stringify([...m].sort(([a], [b]) => a.localeCompare(b)));
};

export function priceCart(gateway: LlmGateway, userId: string, restaurantId: string, items: ItemRequest[]): Promise<PricedCart> {
  return withCartLock(userId, async () => {
    const corr = randomUUID();
    const call = (tool: string, args: Obj) => gateway.callAsLlm(userId, 'food', tool, args, corr) as Promise<Obj>;
    try {
      await call('update_food_cart', {
        restaurantId, clearExisting: true,
        items: items.map((i) => ({ menu_item_id: i.itemId, quantity: i.quantity })),
      });
      const cart = await call('get_food_cart', {});
      const lines: Obj[] = Array.isArray(cart?.items) ? cart.items : [];
      if (lines.some((l) => l.inStock === false)) throw new PoolError('ITEM_OUT_OF_STOCK');
      const toPay = cart?.pricing?.to_pay;
      const matches =
        cart?.restaurantId === restaurantId &&
        totals(lines.map((l) => [String(l.menu_item_id), Number(l.quantity)])) === totals(items.map((i) => [i.itemId, i.quantity]));
      if (!matches || !Number.isInteger(toPay) || toPay <= 0) throw new PoolError('CART_MISMATCH');
      // Same field fallbacks as agent/search.ts, so the offer shown and the amount charged agree.
      const deliveryFee: unknown = cart.pricing.delivery_fee ?? cart.pricing.delivery_paise ?? cart.pricing.deliveryFee;
      return {
        toPayPaise: toPay as number,
        freeDelivery: deliveryFee === 0,
        items: lines.map((l) => ({
          itemId: String(l.menu_item_id), name: String(l.name), quantity: Number(l.quantity), pricePaise: Number(l.unitPaise ?? l.pricePaise ?? 0),
        })),
      };
    } catch (e) {
      if (e instanceof SwiggyError && UNAVAILABLE[e.code]) throw new PoolError(UNAVAILABLE[e.code]!);
      throw e;
    } finally {
      try { await call('update_food_cart', { restaurantId, clearExisting: true, items: [] }); } catch { /* best-effort cleanup */ }
    }
  });
}
