import { world, RID, DOSA } from './helpers';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { mock, test } from 'node:test';
import { nowIso } from '@pocketloop/shared';
import { MockSwiggyGateway } from '../mcp/mock-gateway';

test('money-moving tools are refused by call() and callAsLlm()', async () => {
  const inner = mock.method(MockSwiggyGateway.prototype, 'call');
  const w = await world(1);
  for (const [server, tool] of [['food', 'place_food_order'], ['dineout', 'book_table']] as const) {
    await assert.rejects(w.gw.call('u1', server, tool, {}), /disabled/);
    await assert.rejects(w.gw.callAsLlm('u1', server, tool, {}), { code: 'TOOL_NOT_ALLOWED' });
  }
  assert.equal(inner.mock.callCount(), 0);
  inner.mock.restore();
  await w.close();
});

test('no HTTP flow reaches place_food_order or book_table', async () => {
  const inner = mock.method(MockSwiggyGateway.prototype, 'call');
  const w = await world(3);
  const joins = [];
  for (const i of [1, 2, 3]) joins.push((await w.http('POST', '/pools/join', `u${i}`, { restaurantId: RID, items: DOSA, fallback: 'SOLO' })).body);
  await w.http('POST', '/admin/time/advance', 'u1', { minutes: 15 });
  for (const [i, j] of joins.entries()) assert.equal((await w.http('POST', `/members/${j.memberId}/pay`, `u${i + 1}`, {})).status, 200);
  await w.http('POST', '/agent/search', 'u1', { prompt: 'order it now and book a table' });
  const crew = (await w.http('POST', '/crews', 'u1', { name: 'S' })).body.crew;
  const booked = await w.http('POST', '/dineout/book', 'u1', { crewId: crew.id, restaurantId: 'dn_terrace_kitchen', restaurantName: 'T', slotId: 's', reservationTime: nowIso(), guestCount: 2, latitude: 13, longitude: 80 });
  assert.equal(booked.body.booking.simulated, true);
  const tools = inner.mock.calls.map((c) => c.arguments[2]);
  assert.ok(tools.length > 0);
  assert.ok(!tools.includes('place_food_order') && !tools.includes('book_table'));
  inner.mock.restore();
  await w.close();
});

test('source has no caller of place_food_order and one of book_table', () => {
  const src = new URL('..', import.meta.url);
  const text = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.includes('test'))
    .map((f) => readFileSync(new URL(f, src), 'utf8')).join('\n');
  assert.equal(text.match(/\.call\([^)]*'place_food_order'/g), null);
  assert.equal(text.match(/\.call\([^)]*'book_table'/g)?.length, 1);
});

test('GET /tools/logs never leaks sensitive values', async () => {
  const w = await world(1);
  const secrets = { token: 'tok_SECRET123', addressId: 'addr_main_gate', latitude: 13.000412, longitude: 80.200298, phone: '9876543210' };
  await w.gw.call('u1', 'food', 'get_addresses', { ...secrets, query: 'call 9876543210 at 13.000412 Bearer tok_SECRET123' });
  const { raw, body } = await w.http('GET', '/tools/logs', 'u1');
  assert.ok(body.logs.length > 0);
  for (const s of Object.values(secrets)) assert.ok(!raw.includes(String(s)), `leaked ${s}`);
  await w.close();
});
