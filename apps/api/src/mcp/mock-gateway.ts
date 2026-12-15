import { readFileSync } from 'node:fs';
import { FOOD_CART_MAX_PAISE } from '@pocketloop/shared';
import { readToolData } from './parser';
import { SwiggyError, type AvailableTools, type InnerGateway, type SwiggyServer } from './types';

type Obj = Record<string, any>;

interface CartLine { menu_item_id: string; name: string; quantity: number; unitPaise: number; variantId?: string; addOnIds: string[] }
interface Cart { restaurantId: string | null; lines: CartLine[]; couponCode: string | null }

const FOOD_TOOLS = [
  'get_addresses', 'search_restaurants', 'search_menu', 'get_restaurant_menu', 'update_food_cart', 'get_food_cart',
  'fetch_food_coupons', 'apply_food_coupon', 'get_payment_options', 'get_food_orders', 'track_food_order',
  'place_food_order', 'check_payment_status',
];
const DINEOUT_TOOLS = [
  'search_restaurants_dineout', 'get_restaurant_details', 'get_available_slots', 'book_table', 'get_booking_status',
];

const TAX_PERCENT = 5;

function loadFixture(name: string): Obj {
  const dir = process.env.FIXTURES_DIR;
  const url = dir ? new URL(`file://${dir.replace(/\/$/, '')}/${name}`) : new URL(`../../../../fixtures/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Obj;
}

/** Build a result in the same two-style shape a real MCP server returns (structuredContent + text block). */
function ok(data: unknown) {
  const env = { success: true, data };
  return { structuredContent: env, content: [{ type: 'text', text: JSON.stringify(env) }] };
}
function fail(code: string, message: string, status = 400) {
  const env = { success: false, error: { code, message, status } };
  return { isError: false, structuredContent: env, content: [{ type: 'text', text: JSON.stringify(env) }] };
}

/**
 * Fixture-backed gateway. Per-user carts and counters are kept in memory.
 * Results go through readToolData exactly like the live gateway, so error and payload handling is identical.
 */
export class MockSwiggyGateway implements InnerGateway {
  private readonly food = loadFixture('food.json');
  private readonly dine = loadFixture('dineout.json');
  private readonly carts = new Map<string, Cart>();
  private readonly counters = new Map<string, number>();
  private readonly orders = new Map<string, { status: string; paymentStatus: string }>();
  private readonly bookings = new Map<string, Obj>();

  availableTools(): AvailableTools {
    return { food: [...FOOD_TOOLS], dineout: [...DINEOUT_TOOLS] };
  }

  async call(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const known = server === 'food' ? FOOD_TOOLS : DINEOUT_TOOLS;
    if (!known.includes(tool)) {
      throw new SwiggyError(`Tool ${tool} is not available on ${server}`, { code: 'TOOL_UNAVAILABLE', status: 404 });
    }
    return readToolData(this.handle(userId, tool, args));
  }

  // ---------- helpers ----------
  private cart(userId: string): Cart {
    let c = this.carts.get(userId);
    if (!c) { c = { restaurantId: null, lines: [], couponCode: null }; this.carts.set(userId, c); }
    return c;
  }
  private next(userId: string, kind: string): string {
    const k = `${userId}:${kind}`;
    const n = (this.counters.get(k) ?? 0) + 1;
    this.counters.set(k, n);
    return String(n).padStart(4, '0');
  }
  private restaurant(id: unknown): Obj | undefined {
    return (this.food.search_restaurants.restaurants as Obj[]).find((r) => r.restaurantId === id);
  }
  private menu(id: string): Obj[] {
    return (this.food.get_restaurant_menu.menus[id] as Obj[] | undefined) ?? [];
  }
  private coupon(code: unknown): Obj | undefined {
    return (this.food.fetch_food_coupons.coupons as Obj[]).find((c) => c.code === code);
  }
  private discountFor(coupon: Obj | undefined, itemTotal: number, delivery: number): number {
    if (!coupon || itemTotal < coupon.minItemTotalPaise) return 0;
    if (coupon.type === 'FLAT') return Math.min(coupon.valuePaise, itemTotal);
    if (coupon.type === 'FREE_DELIVERY') return delivery;
    if (coupon.type === 'PERCENT') return Math.min(Math.floor((itemTotal * coupon.percent) / 100), coupon.maxDiscountPaise);
    return 0;
  }
  private pricing(c: Cart) {
    if (!c.restaurantId || c.lines.length === 0) return { ...this.food.get_food_cart.emptyCart.pricing };
    const r = this.restaurant(c.restaurantId)!;
    const item_total = c.lines.reduce((n, l) => n + l.unitPaise * l.quantity, 0);
    const delivery_fee: number = r.fees.deliveryFeePaise;
    const platform_fee: number = r.fees.platformFeePaise;
    const taxes = Math.round((item_total * TAX_PERCENT) / 100);
    const discount = this.discountFor(this.coupon(c.couponCode), item_total, delivery_fee);
    const to_pay = Math.max(0, item_total + delivery_fee + platform_fee + taxes - discount);
    return { item_total, delivery_fee, platform_fee, taxes, discount, to_pay };
  }
  private cartView(c: Cart) {
    return {
      restaurantId: c.restaurantId,
      items: c.lines.map((l) => ({ ...l })),
      couponCode: c.couponCode,
      cartCapPaise: FOOD_CART_MAX_PAISE,
      pricing: this.pricing(c),
    };
  }

  // ---------- tool handlers ----------
  private handle(userId: string, tool: string, a: Record<string, unknown>) {
    switch (tool) {
      case 'get_addresses':
        return ok(this.food.get_addresses);

      case 'search_restaurants': {
        const q = String(a.query ?? '').toLowerCase();
        let list = this.food.search_restaurants.restaurants as Obj[];
        if (q) list = list.filter((r) => `${r.name} ${r.cuisines.join(' ')}`.toLowerCase().includes(q));
        if (a.veg === true) list = list.filter((r) => r.vegOnly || this.menu(r.restaurantId).some((i) => i.veg));
        return ok({ restaurants: list.map(({ fees: _f, ...r }) => r), count: list.length });
      }

      case 'search_menu': {
        const q = String(a.query ?? '').toLowerCase();
        const max = typeof a.maxPrice === 'number' ? a.maxPrice : Infinity;
        const hits: Obj[] = [];
        for (const r of this.food.search_restaurants.restaurants as Obj[]) {
          if (a.restaurantId && a.restaurantId !== r.restaurantId) continue;
          for (const i of this.menu(r.restaurantId)) {
            if (q && !i.name.toLowerCase().includes(q)) continue;
            if (a.veg === true && !i.veg) continue;
            if (i.pricePaise > max) continue;
            hits.push({ restaurantId: r.restaurantId, restaurantName: r.name, availabilityStatus: r.availabilityStatus, ...i });
          }
        }
        return ok({ items: hits, count: hits.length });
      }

      case 'get_restaurant_menu': {
        const r = this.restaurant(a.restaurantId);
        if (!r) return fail('RESTAURANT_NOT_FOUND', 'No such restaurant.', 404);
        let items = this.menu(r.restaurantId);
        if (a.veg === true) items = items.filter((i) => i.veg);
        const pageSize = Math.max(1, Number(a.pageSize ?? this.food.get_restaurant_menu.defaultPageSize));
        const page = Math.max(1, Number(a.page ?? 1));
        const slice = items.slice((page - 1) * pageSize, page * pageSize);
        const hasMore = page * pageSize < items.length;
        return ok({
          restaurantId: r.restaurantId, availabilityStatus: r.availabilityStatus, items: slice,
          page, pageSize, totalItems: items.length, hasMore, nextPage: hasMore ? page + 1 : null,
        });
      }

      case 'update_food_cart': return this.updateCart(userId, a);

      case 'get_food_cart': return ok(this.cartView(this.cart(userId)));

      case 'fetch_food_coupons': {
        const c = this.cart(userId);
        const itemTotal = this.pricing(c).item_total;
        const coupons = (this.food.fetch_food_coupons.coupons as Obj[]).map((x) => ({ ...x, eligible: itemTotal >= x.minItemTotalPaise }));
        return ok({ coupons });
      }

      case 'apply_food_coupon': {
        const c = this.cart(userId);
        if (!c.restaurantId || c.lines.length === 0) return fail('CART_EMPTY', this.food.apply_food_coupon.errors.CART_EMPTY, 409);
        const code = String(a.couponCode ?? '').toUpperCase();
        const cp = this.coupon(code);
        if (!cp) return fail('COUPON_NOT_FOUND', this.food.apply_food_coupon.errors.COUPON_NOT_FOUND, 404);
        if (this.pricing(c).item_total < cp.minItemTotalPaise) return fail('COUPON_NOT_ELIGIBLE', this.food.apply_food_coupon.errors.COUPON_NOT_ELIGIBLE, 409);
        c.couponCode = code;
        return ok(this.cartView(c));
      }

      case 'get_payment_options': return ok(this.food.get_payment_options);

      case 'get_food_orders': {
        const mine = [...this.orders.entries()].map(([order_id, o]) => ({ order_id, ...o }));
        return ok({ orders: [...this.food.get_food_orders.orders, ...mine] });
      }

      case 'track_food_order': {
        const id = String(a.orderId ?? '');
        const t = this.food.track_food_order.tracking[id];
        if (t) return ok(t);
        const sim = this.orders.get(id);
        if (sim) return ok({ order_id: id, status: sim.status, etaMinutes: 20, timeline: ['PLACED'] });
        return fail(this.food.track_food_order.unknown.code, this.food.track_food_order.unknown.message, 404);
      }

      case 'place_food_order': {
        const c = this.cart(userId);
        if (!c.restaurantId || c.lines.length === 0) return fail('CART_EMPTY', 'Cart is empty.', 409);
        const sim = this.food.place_food_order.simulatedSuccess;
        const order_id = `${sim.order_id_prefix}${this.next(userId, 'order')}`;
        const total = this.pricing(c).to_pay;
        this.orders.set(order_id, { status: sim.status, paymentStatus: sim.paymentStatus });
        this.carts.delete(userId);
        return ok({ order_id, status: sim.status, paymentStatus: sim.paymentStatus, to_pay: total, simulated: true });
      }

      case 'check_payment_status': {
        const id = String(a.orderId ?? '');
        const o = this.orders.get(id);
        if (!o) return fail(this.food.check_payment_status.unknown.code, this.food.check_payment_status.unknown.message, 404);
        o.paymentStatus = this.food.check_payment_status.simulatedStatuses.default;
        return ok({ order_id: id, paymentStatus: o.paymentStatus, simulated: true });
      }

      // ---- dineout ----
      case 'search_restaurants_dineout': {
        const q = String(a.query ?? '').toLowerCase();
        let list = this.dine.search_restaurants_dineout.restaurants as Obj[];
        if (q) list = list.filter((r) => `${r.name} ${r.cuisines.join(' ')}`.toLowerCase().includes(q));
        return ok({ restaurants: list, count: list.length });
      }

      case 'get_restaurant_details': {
        const d = this.dine.get_restaurant_details.details[String(a.restaurantId ?? '')];
        return d ? ok(d) : fail(this.dine.get_restaurant_details.notFound.code, this.dine.get_restaurant_details.notFound.message, 404);
      }

      case 'get_available_slots': {
        const rid = String(a.restaurantId ?? '');
        if (!this.dine.get_restaurant_details.details[rid]) return fail('RESTAURANT_NOT_FOUND', 'No such restaurant.', 404);
        const date = String(a.date ?? '');
        const guests = Number(a.guestCount ?? 2);
        const all = (this.dine.get_available_slots.slotsByRestaurant[rid]?.[date] ?? []) as Obj[];
        const slots = all.filter((s) => s.seatsLeft >= guests);
        return ok({ restaurantId: rid, date, guestCount: guests, slots, empty: slots.length === 0 });
      }

      case 'book_table': {
        const rid = String(a.restaurantId ?? '');
        if (!this.dine.get_restaurant_details.details[rid]) return fail('RESTAURANT_NOT_FOUND', 'No such restaurant.', 404);
        const sim = this.dine.book_table.simulatedSuccess;
        const booking_id = `${sim.booking_id_prefix}${this.next(userId, 'booking')}`;
        const rec = { booking_id, restaurantId: rid, date: a.date ?? null, slotId: a.slotId ?? null, guestCount: a.guestCount ?? 2, status: sim.status, simulated: true };
        this.bookings.set(booking_id, rec);
        return ok(rec);
      }

      case 'get_booking_status': {
        const b = this.bookings.get(String(a.bookingId ?? ''));
        return b ? ok(b) : fail(this.dine.get_booking_status.unknown.code, this.dine.get_booking_status.unknown.message, 404);
      }

      default:
        return fail('TOOL_UNAVAILABLE', `Unknown tool ${tool}`, 404);
    }
  }

  private updateCart(userId: string, a: Record<string, unknown>) {
    const c = this.cart(userId);
    const rid = String(a.restaurantId ?? '');
    const r = this.restaurant(rid);
    const errs = this.food.update_food_cart.errors;
    if (!r) return fail('RESTAURANT_NOT_FOUND', 'No such restaurant.', 404);
    if (r.availabilityStatus !== 'OPEN') return fail('RESTAURANT_CLOSED', errs.RESTAURANT_CLOSED, 409);
    if (c.restaurantId && c.restaurantId !== rid && c.lines.length > 0 && a.clearExisting !== true) {
      return fail('CART_RESTAURANT_MISMATCH', errs.CART_RESTAURANT_MISMATCH, 409);
    }
    const reqItems = Array.isArray(a.items) ? (a.items as Obj[]) : [];
    const menu = this.menu(rid);
    const lines: CartLine[] = [];
    for (const it of reqItems) {
      const qty = Number(it.quantity ?? 1);
      if (!Number.isInteger(qty) || qty < 0) return fail('INVALID_QUANTITY', 'Quantity must be a non-negative integer.', 400);
      if (qty === 0) continue;
      const m = menu.find((x) => x.menu_item_id === it.menu_item_id);
      if (!m) return fail('ITEM_NOT_FOUND', errs.ITEM_NOT_FOUND, 404);
      if (!m.inStock) return fail('ITEM_OUT_OF_STOCK', errs.ITEM_OUT_OF_STOCK, 409);
      let unit: number = m.pricePaise;
      const variantId = typeof it.variantId === 'string' ? it.variantId : undefined;
      if (variantId) {
        const v = (m.variants as Obj[]).find((x) => x.variant_id === variantId);
        if (!v) return fail('ITEM_NOT_FOUND', errs.ITEM_NOT_FOUND, 404);
        unit += v.priceDeltaPaise;
      }
      const addOnIds = Array.isArray(it.addOnIds) ? (it.addOnIds as string[]) : [];
      for (const id of addOnIds) {
        const ao = (m.addOns as Obj[]).find((x) => x.addon_id === id);
        if (!ao) return fail('ITEM_NOT_FOUND', errs.ITEM_NOT_FOUND, 404);
        unit += ao.pricePaise;
      }
      lines.push({ menu_item_id: m.menu_item_id, name: m.name, quantity: qty, unitPaise: unit, variantId, addOnIds });
    }
    const candidate: Cart = { restaurantId: lines.length ? rid : null, lines, couponCode: c.restaurantId === rid ? c.couponCode : null };
    const pricing = this.pricing(candidate.restaurantId ? candidate : { ...candidate, restaurantId: rid });
    if (lines.length && pricing.to_pay > FOOD_CART_MAX_PAISE) {
      return fail('CART_CAP_EXCEEDED', errs.CART_CAP_EXCEEDED, 409); // cart is left unchanged
    }
    // drop a coupon that is no longer eligible
    if (candidate.couponCode && pricing.discount === 0) candidate.couponCode = null;
    this.carts.set(userId, candidate);
    return ok(this.cartView(candidate));
  }
}
