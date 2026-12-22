/* Phase 2 verification: `npm run verify:mcp -w @pocketloop/api` (no network, no real Swiggy). */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createDb } from '../db/client';
import { migrate } from '../db/schema';
import { createSwiggyGateway, RingBuffer, RING_SIZE } from './gateway';
import { LiveSwiggyGateway } from './live-gateway';
import { readToolData } from './parser';
import { redactArgs } from './redact';
import { registerToolRoutes } from './routes';
import { decryptToken, encryptToken } from './token-store';
import { LLM_ALLOWED_TOOLS, SwiggyError } from './types';

type Obj = Record<string, any>;
let passed = 0;
let failed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`, detail ?? ''); }
}
async function rejects(p: Promise<unknown>): Promise<SwiggyError | undefined> {
  try { await p; } catch (e) { return e as SwiggyError; }
  return undefined;
}

async function parserTests() {
  console.log('parser');
  const a = readToolData({ structuredContent: { success: true, data: { x: 1 } } }) as Obj;
  check('structuredContent unwraps data', a.x === 1);
  const b = readToolData({ content: [{ type: 'text', text: JSON.stringify({ success: true, data: { y: 2 } }) }] }) as Obj;
  check('JSON text block unwraps data', b.y === 2);
  const e1 = (() => { try { readToolData({ isError: true, content: [{ type: 'text', text: 'boom' }] }); } catch (e) { return e as SwiggyError; } })();
  check('isError throws SwiggyError', e1 instanceof SwiggyError && e1.message === 'boom');
  const e2 = (() => { try { readToolData({ structuredContent: { success: false, error: { code: 'X', message: 'm', status: 409, retryAfterSec: 7 } } }); } catch (e) { return e as SwiggyError; } })();
  check('structuredContent success:false keeps code/status/retryAfterSec', e2?.code === 'X' && e2.status === 409 && e2.retryAfterSec === 7);
  const e3 = (() => { try { readToolData({ content: [{ type: 'text', text: '{"success":false,"message":"nope"}' }] }); } catch (e) { return e as SwiggyError; } })();
  check('text envelope success:false throws', e3 instanceof SwiggyError && e3.message === 'nope');
}

async function redactTests() {
  console.log('redact');
  const r = redactArgs({
    query: 'dosa', restaurantId: 'rst_1', date: '2026-12-19', guestCount: 4, veg: true, maxPrice: 13000,
    token: 'abc.def.ghi', Authorization: 'Bearer zzz', address: '12 Main Rd', latitude: 13.0004, longitude: 80.2002,
    phone: '+91 98765 43210', items: [{ menu_item_id: 'i' }], addressId: 'addr_main_gate',
  });
  const s = JSON.stringify(r);
  check('safe keys kept', r.query === 'dosa' && r.restaurantId === 'rst_1' && r.date === '2026-12-19' && r.guestCount === 4 && r.veg === true && r.maxPrice === 13000);
  check('token/address/lat/lng/phone/items masked', ['token', 'Authorization', 'address', 'latitude', 'longitude', 'phone', 'items', 'addressId'].every((k) => r[k] === '[REDACTED]'));
  check('no secrets in output', !/abc\.def|Bearer|12 Main|13\.0004|9876/.test(s));
  check('phone inside a safe value is scrubbed', redactArgs({ query: 'call 9876543210 now' }).query === 'call [REDACTED] now');
}

async function mockTests() {
  console.log('mock gateway');
  process.env.SWIGGY_MODE = 'mock';
  process.env.ALLOW_REAL_ORDERS = 'false';
  process.env.ALLOW_REAL_BOOKINGS = 'false';
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  const gw = createSwiggyGateway({ db });
  const u = 'user_a';
  const call = (t: string, a: Obj = {}, s: 'food' | 'dineout' = 'food') => gw.call(u, s, t, a) as Promise<Obj>;

  const addr = await call('get_addresses');
  check('addresses include Main Gate + North Hostel Gate', addr.addresses.some((x: Obj) => x.label === 'Main Gate') && addr.addresses.some((x: Obj) => x.label === 'North Hostel Gate'));
  const rs = await call('search_restaurants');
  const open = rs.restaurants.filter((r: Obj) => r.availabilityStatus === 'OPEN').length;
  check('5+ OPEN and 1 CLOSED restaurant', open >= 5 && rs.restaurants.some((r: Obj) => r.availabilityStatus === 'CLOSED'), open);

  const m1 = await call('get_restaurant_menu', { restaurantId: 'rst_gate1_tiffins' });
  const m2 = await call('get_restaurant_menu', { restaurantId: 'rst_gate1_tiffins', page: 2 });
  check('menu is paginated', m1.items.length === 5 && m1.hasMore === true && m1.nextPage === 2 && m2.page === 2 && m2.hasMore === false);
  check('menu items have required fields', ['menu_item_id', 'name', 'pricePaise', 'veg', 'inStock', 'variants', 'addOns'].every((k) => k in m1.items[0]));

  const c1 = await call('update_food_cart', { restaurantId: 'rst_gate1_tiffins', items: [{ menu_item_id: 'itm_g1_001', quantity: 1 }] });
  check('cheap order totals under Rs 130', Number.isInteger(c1.pricing.to_pay) && c1.pricing.to_pay < 13000, c1.pricing);
  const mism = await rejects(call('update_food_cart', { restaurantId: 'rst_biryani_blvd', items: [{ menu_item_id: 'itm_bb_003', quantity: 1 }] }));
  check('second restaurant rejected (single-restaurant cart)', mism?.code === 'CART_RESTAURANT_MISMATCH' && mism.status === 409);
  const cap = await rejects(call('update_food_cart', { restaurantId: 'rst_gate1_tiffins', items: [{ menu_item_id: 'itm_g1_007', quantity: 1 }] }));
  check('Rs 1,000 cap enforced', cap?.code === 'CART_CAP_EXCEEDED');
  const still = await call('get_food_cart');
  check('cart unchanged after cap rejection', still.items.length === 1 && still.items[0].menu_item_id === 'itm_g1_001');
  const closed = await rejects(call('update_food_cart', { restaurantId: 'rst_midnight_dosa', clearExisting: true, items: [{ menu_item_id: 'itm_md_001', quantity: 1 }] }));
  check('CLOSED restaurant rejected', closed?.code === 'RESTAURANT_CLOSED');
  const oos = await rejects(call('update_food_cart', { restaurantId: 'rst_gate1_tiffins', items: [{ menu_item_id: 'itm_g1_008', quantity: 1 }] }));
  check('out-of-stock item rejected', oos?.code === 'ITEM_OUT_OF_STOCK');
  const other = await gw.call('user_b', 'food', 'get_food_cart', {}) as Obj;
  check('carts are per user', other.items.length === 0 && other.pricing.to_pay === 0);

  await call('update_food_cart', { restaurantId: 'rst_gate1_tiffins', items: [{ menu_item_id: 'itm_g1_006', quantity: 2 }] });
  const coup = await call('fetch_food_coupons');
  const applied = await call('apply_food_coupon', { couponCode: 'FREEDEL' });
  check('coupons list + apply reduces to_pay', coup.coupons.length >= 3 && applied.pricing.discount === applied.pricing.delivery_fee && applied.pricing.to_pay > 0);
  check('payment options + orders + tracking', (await call('get_payment_options')).options.length >= 3 && (await call('get_food_orders')).orders.length >= 2 && (await call('track_food_order', { orderId: 'ORD-DEMO-1002' })).status === 'OUT_FOR_DELIVERY');

  const gated = await rejects(call('place_food_order', {}));
  check('place_food_order blocked by default', gated?.code === 'ORDER_BLOCKED' && gated.status === 403);
  const gatedB = await rejects(call('book_table', { restaurantId: 'dn_cafe_quietude' }, 'dineout'));
  check('book_table blocked by default', gatedB?.code === 'BOOKING_BLOCKED');

  const slots = await call('get_available_slots', { restaurantId: 'dn_cafe_quietude', date: '2026-12-19', guestCount: 4 }, 'dineout');
  const empty1 = await call('get_available_slots', { restaurantId: 'dn_lakeview_grill', date: '2026-12-19' }, 'dineout');
  const empty2 = await call('get_available_slots', { restaurantId: 'dn_cafe_quietude', date: '2026-12-25' }, 'dineout');
  check('dineout: 4+ restaurants with lat/lng', (await call('search_restaurants_dineout', {}, 'dineout')).restaurants.filter((r: Obj) => typeof r.latitude === 'number' && typeof r.longitude === 'number').length >= 4);
  check('slots present + both empty edge cases', slots.slots.length > 0 && empty1.empty === true && empty2.empty === true);

  process.env.ALLOW_REAL_ORDERS = 'true';
  process.env.ALLOW_REAL_BOOKINGS = 'true';
  const placed = await call('place_food_order', {});
  const pay = await call('check_payment_status', { orderId: placed.order_id });
  const booked = await call('book_table', { restaurantId: 'dn_cafe_quietude', date: '2026-12-19', slotId: 'slot_1230', guestCount: 4 }, 'dineout');
  const bs = await call('get_booking_status', { bookingId: booked.booking_id }, 'dineout');
  check('flags on: simulated order + payment + booking', placed.simulated === true && pay.paymentStatus === 'PAID' && booked.simulated === true && bs.status === 'CONFIRMED_SIMULATED');
  process.env.ALLOW_REAL_ORDERS = 'false';
  process.env.ALLOW_REAL_BOOKINGS = 'false';

  console.log('LLM allowlist');
  check('allowlist excludes place_food_order and book_table', !LLM_ALLOWED_TOOLS.has('place_food_order') && !LLM_ALLOWED_TOOLS.has('book_table') && LLM_ALLOWED_TOOLS.size === 11);
  process.env.ALLOW_REAL_ORDERS = 'true';
  const llm = await rejects(gw.callAsLlm(u, 'food', 'place_food_order', {}));
  check('callAsLlm refuses place_food_order even when flag is on', llm?.code === 'TOOL_NOT_ALLOWED');
  process.env.ALLOW_REAL_ORDERS = 'false';

  console.log('logging + inspector routes');
  await gw.call(u, 'food', 'search_restaurants', { query: 'dosa', latitude: 13.0004, longitude: 80.2002, phone: '9876543210', token: 'secret-token-abc', address: '12 Main Rd' }, 'corr-1');
  const rows = await db.query<Obj>('SELECT * FROM tool_log');
  check('tool_log rows written with only allowed columns', rows.length > 10 && Object.keys(rows[0]!).sort().join() === 'correlation_id,created_at,id,ms,server,status,tool');
  check('tool_log has no secrets', !/secret-token|9876543210|12 Main|13\.0004/.test(JSON.stringify(rows)));
  check('blocked + error + ok statuses all logged', ['ok', 'error', 'blocked'].every((s) => rows.some((r) => r.status === s)));
  for (let i = 0; i < 120; i++) await gw.call(u, 'food', 'get_addresses', {});
  check(`ring buffer capped at ${RING_SIZE}`, gw.recentCalls().length === RING_SIZE);
  const rb = new RingBuffer<number>(3); [1, 2, 3, 4].forEach((n) => rb.push(n));
  check('ring buffer drops oldest, lists newest first', rb.list().join() === '4,3,2');

  await gw.call(u, 'food', 'search_restaurants', { query: 'dosa', latitude: 13.0004, longitude: 80.2002, phone: '9876543210', token: 'secret-token-abc', address: '12 Main Rd' }, 'corr-2');
  const app = Fastify();
  registerToolRoutes(app, gw);
  const logsRes = await app.inject('/tools/logs?limit=5');
  const body = logsRes.body;
  const logs = (JSON.parse(body) as Obj).logs as Obj[];
  check('GET /tools/logs shape', logs.length === 5 && ['server', 'tool', 'durationMs', 'status', 'redactedArgs', 'createdAt'].every((k) => k in logs[0]!));
  check('GET /tools/logs free of tokens/addresses/phones/coords', !/secret-token|9876543210|12 Main|13\.0004|80\.2002|Bearer/.test(body));
  check('sensitive args show [REDACTED]', logs[0]!.redactedArgs.phone === '[REDACTED]' && logs[0]!.redactedArgs.latitude === '[REDACTED]' && logs[0]!.redactedArgs.query === 'dosa');
  const st = (await app.inject('/tools/status')).json() as Obj;
  check('GET /tools/status shape', st.mode === 'mock' && st.availableTools.food.includes('get_food_cart') && st.availableTools.dineout.includes('get_available_slots') && st.flags.allowRealOrders === false && st.flags.allowRealBookings === false, st);
  await app.close();
  await db.close();
}

async function liveTests() {
  console.log('live gateway (against a local fake MCP server)');
  const TOKEN = 'test-token-1234567890';
  process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
  check('token encryption round-trips', decryptToken(encryptToken(TOKEN)) === TOKEN && encryptToken(TOKEN) !== encryptToken(TOKEN));

  const sessions = new Map<string, StreamableHTTPServerTransport>();
  let inits = 0;
  const attempts: Record<string, number> = {};
  const auths = new Set<string>();
  let fault: { tool: string; status: number; retryAfter?: number; times: number } | null = null;

  const build = () => {
    const s = new McpServer({ name: 'fake-swiggy', version: '1.0.0' });
    for (const name of ['search_restaurants', 'place_food_order']) {
      s.registerTool(name, { description: name, inputSchema: { query: z.string().optional() } }, async () => ({
        content: [{ type: 'text' as const, text: JSON.stringify({ success: true, data: { tool: name } }) }],
      }));
    }
    return s;
  };
  const srv = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const json = raw ? JSON.parse(raw) : undefined;
    if (req.headers.authorization) auths.add(String(req.headers.authorization));
    if (json?.method === 'tools/call') {
      const n = json.params.name as string;
      attempts[n] = (attempts[n] ?? 0) + 1;
      if (fault && fault.tool === n && fault.times > 0) {
        fault.times--;
        res.writeHead(fault.status, fault.retryAfter !== undefined ? { 'Retry-After': String(fault.retryAfter) } : {});
        res.end();
        return;
      }
    }
    const sid = req.headers['mcp-session-id'] as string | undefined;
    let t = sid ? sessions.get(sid) : undefined;
    if (!t) {
      if (!isInitializeRequest(json)) { res.writeHead(400).end(); return; }
      inits++;
      const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => { sessions.set(id, created); },
      });
      await build().connect(created);
      t = created;
    }
    await t.handleRequest(req, res, json);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;

  const logs: string[] = [];
  const gw = new LiveSwiggyGateway({
    foodUrl: url, dineoutUrl: url, tokenProvider: async () => TOKEN, baseDelayMs: 10, maxRetries: 3,
    probeUserIds: async (s) => (s === 'food' ? ['u1'] : []),
    log: (m, x) => logs.push(m + JSON.stringify(x ?? {})),
  });
  await gw.init();
  check('startup tools/list probe recorded tools', gw.availableTools().food.sort().join() === 'place_food_order,search_restaurants', gw.availableTools());
  check('unprobed server reports no tools', gw.availableTools().dineout.length === 0);

  const initsAfterProbe = inits;
  for (let i = 0; i < 3; i++) await gw.call('u1', 'food', 'search_restaurants', { query: 'x' });
  check('session reused: no new handshake per call', inits === initsAfterProbe && initsAfterProbe === 1, inits);
  await gw.call('u2', 'food', 'search_restaurants', {});
  check('separate session per user', inits === 2);
  check('bearer token sent on every request', auths.size === 1 && auths.has(`Bearer ${TOKEN}`));

  const miss = await rejects(gw.call('u1', 'food', 'get_food_cart', {}));
  check('tool missing from tools/list is disabled (never hits server)', miss?.code === 'TOOL_UNAVAILABLE' && !attempts.get_food_cart);

  fault = { tool: 'search_restaurants', status: 503, times: 2 };
  attempts.search_restaurants = 0;
  const r503 = await gw.call('u1', 'food', 'search_restaurants', {}) as Obj;
  check('read tool retries transient 503 with backoff', r503.tool === 'search_restaurants' && attempts.search_restaurants === 3, attempts);

  fault = { tool: 'search_restaurants', status: 429, retryAfter: 1, times: 1 };
  attempts.search_restaurants = 0;
  const t0 = Date.now();
  await gw.call('u1', 'food', 'search_restaurants', {});
  const waited = Date.now() - t0;
  check('429 honours Retry-After (waited ~1s, 2 attempts)', waited >= 900 && waited < 3000 && attempts.search_restaurants === 2, { waited, attempts });

  fault = { tool: 'search_restaurants', status: 503, times: 99 };
  attempts.search_restaurants = 0;
  const exhausted = await rejects(gw.call('u1', 'food', 'search_restaurants', {}));
  check('gives up after maxRetries (1 + 3 attempts)', exhausted?.status === 503 && attempts.search_restaurants === 4, attempts);

  fault = { tool: 'place_food_order', status: 503, times: 5 };
  attempts.place_food_order = 0;
  const po = await rejects(gw.call('u1', 'food', 'place_food_order', {}));
  check('place_food_order is NEVER retried (503)', po?.status === 503 && attempts.place_food_order === 1, attempts);

  fault = { tool: 'place_food_order', status: 429, retryAfter: 1, times: 5 };
  attempts.place_food_order = 0;
  const po2 = await rejects(gw.call('u1', 'food', 'place_food_order', {}));
  check('place_food_order 429 surfaces retryAfterSec, no retry', po2?.code === 'RATE_LIMITED' && po2.retryAfterSec === 1 && attempts.place_food_order === 1, attempts);
  fault = null;

  const noTok = new LiveSwiggyGateway({ foodUrl: url, dineoutUrl: url, tokenProvider: async () => null });
  const nt = await rejects(noTok.call('u9', 'food', 'search_restaurants', {}));
  check('missing token -> AUTH_REQUIRED 401', nt?.code === 'AUTH_REQUIRED' && nt.status === 401);
  check('retry log lines carry no token', !logs.join('\n').includes(TOKEN));

  await gw.close();
  await new Promise<void>((r) => srv.close(() => r()));
  for (const t of sessions.values()) await t.close().catch(() => undefined);
}

(async () => {
  await parserTests();
  await redactTests();
  await mockTests();
  await liveTests();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
