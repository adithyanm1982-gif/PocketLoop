import assert from 'node:assert/strict';
import { test } from 'node:test';
import { world } from './helpers';
import { AssistantActionForbiddenError } from '../pod/assistant';
import {
  classifyTools, discoverInstamartReadOnlyTools, getInstamartStatus, guardedInstamartCall, InstamartBlockedError,
  resetInstamartCache, searchInstamartReadOnly, type InstamartGateway, type McpToolDef,
} from '../mcp/instamart';

const LIVE = { SWIGGY_MODE: 'live', SWIGGY_INSTAMART_URL: 'https://example.invalid/mcp' } as NodeJS.ProcessEnv;
const str = { type: 'string' };
/** Arbitrary tool names on purpose: nothing in the helper knows them. */
const TOOLS: McpToolDef[] = [
  { name: 'browse_grocery_catalog', inputSchema: { type: 'object', properties: { keyword: str, delivery_address: str }, required: ['keyword'] } },
  { name: 'get_store_status', inputSchema: { type: 'object', properties: {} } },
  { name: 'place_instamart_order', inputSchema: { type: 'object', properties: { cart_id: str } } },
  { name: 'checkout_cart', inputSchema: { type: 'object', properties: { query: str } } },
  { name: 'pay_now', inputSchema: { type: 'object', properties: {} } },
  { name: 'update_address', inputSchema: { type: 'object', properties: { address: str } } },
];
const fake = (tools: McpToolDef[], result: unknown = { items: [] }) => {
  const calls: string[] = [];
  const gw: InstamartGateway = { listTools: async () => tools, callTool: async (_u, name) => { calls.push(name); return result; } };
  return { gw, calls };
};

test('1) unset URL or SWIGGY_MODE=mock -> disabled status, allowRealOrders false, empty search, no crash (route + helper)', async () => {
  resetInstamartCache();
  const w = await world(1);
  try {
    const r = await w.http('GET', '/pods/instamart/status', 'u1');
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, false); assert.equal(r.body.allowRealOrders, false); assert.equal(r.body.simulated, true);
    assert.equal(r.body.reason, 'MOCK_MODE'); assert.deepEqual(r.body.discoveredTools, []);
  } finally { await w.close(); }
  const unset = getInstamartStatus({ SWIGGY_MODE: 'live' } as NodeJS.ProcessEnv);
  assert.deepEqual([unset.enabled, unset.reason, unset.allowRealOrders], [false, 'DISABLED', false]);
  const mock = getInstamartStatus({ SWIGGY_MODE: 'mock', SWIGGY_INSTAMART_URL: 'https://x.invalid' } as NodeJS.ProcessEnv);
  assert.deepEqual([mock.enabled, mock.reason], [false, 'MOCK_MODE']);
  const { gw, calls } = fake(TOOLS);
  for (const env of [{ SWIGGY_MODE: 'live' }, { SWIGGY_MODE: 'mock', SWIGGY_INSTAMART_URL: 'https://x.invalid' }] as NodeJS.ProcessEnv[]) {
    const s = await searchInstamartReadOnly(gw, { userId: 'u1', query: 'chips' }, env);
    assert.deepEqual([s.enabled, s.items, s.simulated], [false, [], true]);
  }
  assert.equal(calls.length, 0); // never even contacted
});

test('2) discovery is dynamic: arbitrary read-only tools kept, order/checkout/pay/address tools filtered out', async () => {
  const { gw } = fake(TOOLS);
  const d = await discoverInstamartReadOnlyTools(gw);
  assert.deepEqual(d.readOnly.map((t) => t.name).sort(), ['browse_grocery_catalog', 'get_store_status']);
  assert.deepEqual(d.search.map((t) => t.name), ['browse_grocery_catalog']); // only one with a string query property
  for (const bad of ['place_instamart_order', 'checkout_cart', 'pay_now', 'update_address']) assert.ok(d.excluded.includes(bad), bad);
  // Different names in a different server are found without code changes; readOnlyHint is honoured, destructiveHint is not.
  const other = classifyTools([
    { name: 'zzz_lookup', inputSchema: { properties: { q: str } } },
    { name: 'zzz_nuke', annotations: { destructiveHint: true }, inputSchema: { properties: { q: str } } },
  ]);
  assert.deepEqual(other.search.map((t) => t.name), ['zzz_lookup']);
  // status reflects the discovery cache, still never allowing orders
  const s = getInstamartStatus(LIVE);
  assert.deepEqual(s.discoveredTools.sort(), ['browse_grocery_catalog', 'get_store_status']); assert.equal(s.allowRealOrders, false);
  assert.deepEqual((await discoverInstamartReadOnlyTools({ listTools: async () => { throw new Error('down'); } })).readOnly, []); // never throws
});

test('3) live read-only tool with empty results -> NOT_SERVICEABLE; results -> items; only the read-only tool is called', async () => {
  const empty = fake(TOOLS, { items: [] });
  const r = await searchInstamartReadOnly(empty.gw, { userId: 'u1', query: 'chips', address: 'Main Gate' }, LIVE);
  assert.deepEqual([r.enabled, r.items, r.reason, r.simulated], [false, [], 'NOT_SERVICEABLE', true]);
  assert.deepEqual(empty.calls, ['browse_grocery_catalog']);
  const hit = fake(TOOLS, { items: [{ name: 'Chips' }] });
  const ok = await searchInstamartReadOnly(hit.gw, { userId: 'u1', query: 'chips' }, LIVE);
  assert.deepEqual([ok.enabled, ok.items.length, ok.simulated, ok.reason], [true, 1, false, null]);
  // no usable search tool, or a schema we cannot satisfy -> NO_SEARCH_TOOL, no call
  const none = fake([TOOLS[1]!, TOOLS[2]!]);
  assert.equal((await searchInstamartReadOnly(none.gw, { userId: 'u1', query: 'x' }, LIVE)).reason, 'NO_SEARCH_TOOL');
  const strict = fake([{ name: 'find_items', inputSchema: { properties: { query: str, store_id: str }, required: ['query', 'store_id'] } }]);
  assert.equal((await searchInstamartReadOnly(strict.gw, { userId: 'u1', query: 'x' }, LIVE)).reason, 'NO_SEARCH_TOOL');
  assert.equal(none.calls.length + strict.calls.length, 0);
  // transport failure degrades, never throws
  const dead: InstamartGateway = { listTools: async () => { throw new Error('ECONNRESET'); }, callTool: async () => { throw new Error('x'); } };
  assert.equal((await searchInstamartReadOnly(dead, { userId: 'u1', query: 'x' }, LIVE)).enabled, false);
});

test('4) order/checkout/pay tools are blocked at call time, even with ALLOW_REAL_ORDERS=true', async () => {
  const prev = process.env.ALLOW_REAL_ORDERS;
  process.env.ALLOW_REAL_ORDERS = 'true';
  try {
    const { gw, calls } = fake(TOOLS);
    for (const name of ['place_instamart_order', 'checkout_cart', 'pay_now', 'instamart_place_order']) {
      const tool: McpToolDef = { name };
      await assert.rejects(guardedInstamartCall(gw, 'u1', tool, {}, [tool]), (e: unknown) => e instanceof AssistantActionForbiddenError || e instanceof InstamartBlockedError, name);
    }
    // a harmless-looking name that was never discovered as read-only is refused too
    await assert.rejects(guardedInstamartCall(gw, 'u1', { name: 'get_things' }, {}, []), InstamartBlockedError);
    assert.equal(calls.length, 0);
    const r = await searchInstamartReadOnly(gw, { userId: 'u1', query: 'chips' }, LIVE);
    assert.ok(!calls.some((c) => /order|checkout|pay/.test(c)), String(r.reason));
    assert.equal(getInstamartStatus(LIVE).allowRealOrders, false);
  } finally { if (prev === undefined) delete process.env.ALLOW_REAL_ORDERS; else process.env.ALLOW_REAL_ORDERS = prev; }
});
