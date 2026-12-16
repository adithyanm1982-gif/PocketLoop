/** Audit Phase 6: explicit Section 11 assertions that the earlier suites only implied. */
import { world, rows, RID, DOSA } from './helpers';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { addMinutesIso, nowIso } from '@pocketloop/shared';
import { computeWallet, onPoolClosed } from '../coins/ledger';
import type { Db } from '../db/client';
import { createSwiggyGateway } from '../mcp';
import { LiveSwiggyGateway } from '../mcp/live-gateway';
import { payMember } from '../pools/payment';
import { joinPool } from '../pools/service';
import { tick } from '../pools/state-machine';

const NOW = '2026-12-14T10:00:00.000Z';

test('Campus Drop join accepts the client payload and returns a simulated pool (no HTTP 500)', async () => {
  const w = await world(1);
  try {
    const joined = await w.http('POST', '/pools/join', 'u1', {
      restaurantId: RID,
      items: DOSA,
      fallback: 'SOLO',
    });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    assert.equal(joined.body.simulated, true);
    assert.equal(joined.body.snapshot.memberCount, 1);
    assert.equal(joined.body.snapshot.neededForMin, 2);
  } finally {
    await w.close();
  }
});

async function closedPool(db: Db, id: string, delivered: number, lateMin: number) {
  const arrived = new Date(Date.parse(NOW) + lateMin * 60_000).toISOString();
  await db.run("INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline, promised_at, arrived_at) VALUES (?, 'k', 'r', 'CLOSED', ?, ?, ?, ?)", [id, NOW, NOW, NOW, arrived]);
  for (let i = 0; i < delivered; i++) {
    await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, ?, ?, '[]', 1, 'SOLO', 'DELIVERED')", [`${id}m${i}`, id, `${id}u${i}`]);
  }
  await onPoolClosed(db, id, NOW);
  return (await computeWallet(db, `${id}u0`, NOW)).availableCoins;
}

test('Section 11 unit: lateMin 15 earns +0 and lateMin 16 earns +5 at every paying tier', async () => {
  const w = await world();
  for (const [n, base] of [[3, 5], [4, 5], [5, 10], [6, 10]] as const) {
    assert.equal(await closedPool(w.db, `on${n}`, n, 15), base, `${n} orders, 15 min late: no bonus`);
    assert.equal(await closedPool(w.db, `late${n}`, n, 16), base + 5, `${n} orders, 16 min late: +5`);
  }
  assert.equal(await closedPool(w.db, 'early', 3, 0), 5, 'on time: no bonus');
  assert.equal(await closedPool(w.db, 'two-on', 2, 15), 0, '2 orders: no drop coins and no bonus at minute 15');
  assert.equal(await closedPool(w.db, 'two-late', 2, 16), 5, '2 orders: the late bonus is independent of the drop tier (ledger design)');
  await w.close();
});

test('Section 11 integration: duplicate delivery events never double-grant coins', async () => {
  const w = await world(3);
  const base = nowIso();
  const js = [];
  for (const i of [1, 2, 3]) js.push(await joinPool(w.db, w.gw, { userId: `u${i}`, restaurantId: RID, items: DOSA, fallback: 'SOLO', now: new Date(base) }));
  await tick(w.db, w.gw, addMinutesIso(base, 15));
  for (const [i, j] of js.entries()) await payMember(w.db, w.gw, { userId: `u${i + 1}`, memberId: j.memberId, now: new Date(addMinutesIso(base, 16)) });
  const poolId = js[0]!.poolId;
  await w.http('POST', `/admin/pools/${poolId}/dispatch`, 'u1');
  await w.http('POST', `/admin/pools/${poolId}/arrive`, 'u1', { forceLateMin: 0 });
  assert.equal((await w.http('POST', `/admin/pools/${poolId}/deliver`, 'u1')).status, 200);
  assert.equal((await w.http('POST', `/admin/pools/${poolId}/deliver`, 'u1')).status, 409, 'duplicate deliver event is rejected');
  await Promise.all([onPoolClosed(w.db, poolId, nowIso()), onPoolClosed(w.db, poolId, nowIso()), onPoolClosed(w.db, poolId, nowIso())]);
  assert.equal((await rows(w.db, "SELECT * FROM coin_entries WHERE kind = 'DROP'")).length, 3);
  for (const i of [1, 2, 3]) assert.equal((await computeWallet(w.db, `u${i}`, nowIso())).availableCoins, 5);
  await w.close();
});

test('Section 11 integration: payment drop-out refunds simulated payments and applies each fallback', async () => {
  const w = await world(3);
  const base = nowIso();
  const js = [
    await joinPool(w.db, w.gw, { userId: 'u1', restaurantId: RID, items: DOSA, fallback: 'SOLO', now: new Date(base) }),
    await joinPool(w.db, w.gw, { userId: 'u2', restaurantId: RID, items: DOSA, fallback: 'CANCEL', now: new Date(base) }),
    await joinPool(w.db, w.gw, { userId: 'u3', restaurantId: RID, items: DOSA, fallback: 'SOLO', now: new Date(base) }),
  ];
  await tick(w.db, w.gw, addMinutesIso(base, 15));
  for (const i of [0, 1]) await payMember(w.db, w.gw, { userId: `u${i + 1}`, memberId: js[i]!.memberId, now: new Date(addMinutesIso(base, 16)) });
  await tick(w.db, w.gw, addMinutesIso(base, 19)); // pay window ends with 2 of 3 paid
  const pool = (await rows(w.db, 'SELECT state FROM pools WHERE id = ?', [js[0]!.poolId]))[0]!;
  assert.equal(pool.state, 'UNFILLED');
  const states = Object.fromEntries((await rows(w.db, 'SELECT user_id, state FROM members WHERE pool_id = ?', [js[0]!.poolId])).map((m) => [m.user_id, m.state]));
  assert.equal(states.u1, 'SOLO_OFFERED', 'paid member with SOLO keeps the solo option');
  assert.equal(states.u2, 'CANCELLED', 'paid member with CANCEL is cancelled');
  assert.equal(states.u3, 'CANCELLED', 'the member who never paid is cancelled');
  assert.ok(!Object.values(states).includes('PAID'), 'no member is left PAID');
  assert.equal((await rows(w.db, "SELECT * FROM orders WHERE mode = 'POOL' AND state <> 'REFUNDED'")).length, 0, 'every simulated pool payment is refunded');
  assert.equal((await rows(w.db, "SELECT * FROM coin_entries WHERE kind = 'DROP'")).length, 0, 'no coins for an unfilled pool');
  await w.close();
});

/** A tiny MCP server that answers with the given tools/call payload style and counts calls per tool. */
async function payloadServer(style: 'structured' | 'text') {
  const called: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return; }
      const msg = JSON.parse(raw);
      if (msg.id === undefined) { res.writeHead(202).end(); return; }
      const reply = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      if (msg.method === 'initialize') return reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } });
      if (msg.method === 'tools/list') return reply({ tools: ['get_addresses', 'place_food_order', 'book_table'].map((name) => ({ name, inputSchema: { type: 'object' } })) });
      called.push(msg.params.name);
      const env = { success: true, data: { fine: true } };
      reply(style === 'structured' ? { structuredContent: env } : { content: [{ type: 'text', text: JSON.stringify(env) }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const gw = new LiveSwiggyGateway({ foodUrl: url, dineoutUrl: url, tokenProvider: async () => 't', callTimeoutMs: 500, baseDelayMs: 5 });
  return { gw, called, url, close: async () => { await gw.close(); server.closeAllConnections(); server.close(); } };
}

test('Section 11 gateway: the live gateway returns the same data for structuredContent and JSON text payloads', async () => {
  const a = await payloadServer('structured');
  const b = await payloadServer('text');
  assert.deepEqual(await a.gw.call('u', 'food', 'get_addresses'), { fine: true });
  assert.deepEqual(await b.gw.call('u', 'food', 'get_addresses'), { fine: true });
  await a.close(); await b.close();
});

test('Section 11 safety: with ALLOW_REAL_* false the managed LIVE-mode gateway never sends place_food_order or book_table', async () => {
  assert.equal(process.env.ALLOW_REAL_ORDERS, 'false');
  assert.equal(process.env.ALLOW_REAL_BOOKINGS, 'false');
  const f = await payloadServer('structured');
  const w = await world(1);
  const saved = { m: process.env.SWIGGY_MODE, k: process.env.TOKEN_ENCRYPTION_KEY, f: process.env.SWIGGY_FOOD_URL, d: process.env.SWIGGY_DINEOUT_URL };
  try {
    process.env.SWIGGY_MODE = 'staging';
    process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.SWIGGY_FOOD_URL = f.url; process.env.SWIGGY_DINEOUT_URL = f.url;
    const gw = createSwiggyGateway({ db: w.db });
    assert.equal(gw.mode, 'staging');
    await assert.rejects(gw.call('u1', 'food', 'place_food_order', {}), { code: 'ORDER_BLOCKED' });
    await assert.rejects(gw.call('u1', 'dineout', 'book_table', {}), { code: 'BOOKING_BLOCKED' });
    await assert.rejects(gw.callAsLlm('u1', 'food', 'place_food_order', {}), { code: 'TOOL_NOT_ALLOWED' });
    await assert.rejects(gw.callAsLlm('u1', 'dineout', 'book_table', {}), { code: 'TOOL_NOT_ALLOWED' });
    assert.deepEqual(f.called, [], 'the server never saw a money-moving call');
    await gw.close();
  } finally {
    for (const [k, v] of [['SWIGGY_MODE', saved.m], ['TOKEN_ENCRYPTION_KEY', saved.k], ['SWIGGY_FOOD_URL', saved.f], ['SWIGGY_DINEOUT_URL', saved.d]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await f.close(); await w.close();
  }
});

test('Section 11 safety: GET /tools/logs leaks no token, address, coordinate or phone number', async () => {
  const w = await world(1);
  const secrets = ['tok_SECRET123456789', 'Flat 12, Block C, Main Hostels', '13.000412', '80.200298', '+91 98765 43210', '9876543210', 'student@example.com'];
  await w.gw.call('u1', 'food', 'get_addresses', {
    token: secrets[0], address: secrets[1], addressLine: secrets[1], latitude: 13.000412, longitude: 80.200298, phone: secrets[4], email: secrets[6],
    query: `Bearer ${secrets[0]} call ${secrets[4]} or ${secrets[5]} at 13.000412,80.200298`,
  });
  await w.http('POST', '/agent/search', 'u1', { prompt: 'masala dosa', latitude: 13.000412, longitude: 80.200298 });
  const { raw, body } = await w.http('GET', '/tools/logs', 'u1');
  assert.ok(body.logs.length > 0);
  for (const s of secrets) assert.ok(!raw.includes(s), `leaked ${s}`);
  assert.ok(!/Authorization|Bearer/i.test(raw), 'no auth header material');
  await w.close();
});

test('Section 12 demo: seeded accounts are labelled Simulated and the unfilled-pool path (SOLO and CANCEL) works within the demo', async () => {
  const { seedDemo, DEMO_INVITE } = await import('../db/seed-demo');
  const w = await world();
  await seedDemo(w.db);
  const student = (await rows(w.db, "SELECT verified_at, gate, pool_consent, crew_consent FROM users WHERE id = 'student_1'"))[0]!;
  assert.ok(student.verified_at); assert.equal(student.gate, 'Main Gate'); assert.equal(student.pool_consent, 1); assert.equal(student.crew_consent, 1);
  assert.deepEqual((await rows(w.db, "SELECT amount_paise FROM budgets WHERE user_id = 'student_1'")).map((b) => Number(b.amount_paise)), [100_000], 'Rs 1,000 weekly budget');
  const sims = await rows(w.db, "SELECT hostel_block FROM users WHERE id LIKE 'sim_%'");
  assert.equal(sims.length, 3);
  assert.ok(sims.every((u) => /Simulated/.test(u.hostel_block)));
  const crew = (await rows(w.db, 'SELECT id, name FROM crews WHERE invite_code = ?', [DEMO_INVITE]))[0]!;
  assert.match(crew.name, /Simulated/);
  const mate = (await rows(w.db, "SELECT approved_coins FROM crew_members WHERE user_id = 'sim_crew_mate'"))[0]!;
  assert.equal(mate.approved_coins, 40);
  assert.equal((await computeWallet(w.db, 'sim_crew_mate', nowIso())).availableCoins, 40);

  // Unfilled path: Student 1 + 1 simulated student = 2 joins -> UNFILLED at the deadline.
  for (const fallback of ['SOLO', 'CANCEL'] as const) {
    await seedDemo(w.db);
    const ok = async (method: 'GET' | 'POST', url: string, body?: Record<string, any>) => {
      const r = await w.http(method, url, 'student_1', body);
      assert.equal(r.status, 200, `${url} ${r.raw}`);
      return r.body;
    };
    const joined = await ok('POST', '/pools/join', { restaurantId: RID, items: DOSA, fallback });
    await ok('POST', '/admin/seed/students', { gate: 'Main Gate', restaurantId: RID, count: 1, pay: false });
    await ok('POST', '/admin/time/advance', { minutes: 15 });
    const m = (await rows(w.db, 'SELECT state FROM members WHERE id = ?', [joined.memberId]))[0]!;
    assert.equal((await rows(w.db, 'SELECT state FROM pools WHERE id = ?', [joined.poolId]))[0]!.state, 'UNFILLED');
    if (fallback === 'SOLO') {
      assert.equal(m.state, 'SOLO_OFFERED');
      const solo = await ok('POST', `/members/${joined.memberId}/solo`, {});
      assert.equal(solo.mode, 'SOLO'); assert.equal(solo.simulated, true);
    } else {
      assert.equal(m.state, 'CANCELLED');
    }
  }
  await w.close();
});
