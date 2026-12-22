import './helpers';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createDb } from '../db/client';
import { deleteUserAccount } from '../db/privacy';
import { migrate, TABLE_NAMES } from '../db/schema';
import { RingBuffer } from '../mcp/gateway';
import { LiveSwiggyGateway } from '../mcp/live-gateway';
import { readToolData } from '../mcp/parser';
import { decryptToken, encryptToken } from '../mcp/token-store';
import { LLM_ALLOWED_TOOLS } from '../mcp/types';

process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);

/** Fake MCP server that records handshakes, bearer tokens, paginates tools/list and fails read tools with 503 on demand. */
async function fake(opts: { fail503?: boolean } = {}) {
  const seen = { init: 0, calls: 0, bearers: new Set<string>(), toolCalls: [] as string[] };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return; }
      const msg = JSON.parse(raw);
      const auth = String(req.headers.authorization ?? '');
      seen.bearers.add(auth);
      if (msg.id === undefined) { res.writeHead(202).end(); return; }
      const reply = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      if (msg.method === 'initialize') { seen.init++; return reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } }); }
      if (msg.method === 'tools/list') {
        // two pages: page 2 holds get_food_cart
        if (!msg.params?.cursor) return reply({ tools: [{ name: 'get_addresses', inputSchema: { type: 'object' } }, { name: 'mystery_tool', inputSchema: { type: 'object' } }], nextCursor: 'p2' });
        return reply({ tools: [{ name: 'get_food_cart', inputSchema: { type: 'object' } }] });
      }
      seen.calls++;
      seen.toolCalls.push(msg.params.name);
      if (opts.fail503) { res.writeHead(503).end(); return; }
      reply({ content: [{ type: 'text', text: JSON.stringify({ success: true, data: { fine: true } }) }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const close = async () => { server.closeAllConnections(); server.close(); };
  return { url, seen, close };
}

test('tools/list pagination: tools on later pages stay enabled', async () => {
  const f = await fake();
  const gw = new LiveSwiggyGateway({ foodUrl: f.url, dineoutUrl: f.url, tokenProvider: async () => 't' });
  assert.deepEqual(await gw.call('u', 'food', 'get_food_cart'), { fine: true });
  await gw.close(); await f.close();
});

test('refreshed token replaces the cached session (no stale bearer)', async () => {
  const f = await fake();
  let tok = 'old';
  const gw = new LiveSwiggyGateway({ foodUrl: f.url, dineoutUrl: f.url, tokenProvider: async () => tok });
  await gw.call('u', 'food', 'get_addresses');
  await gw.call('u', 'food', 'get_addresses');
  assert.equal(f.seen.init, 1, 'same token => one handshake');
  tok = 'new';
  await gw.call('u', 'food', 'get_addresses');
  assert.equal(f.seen.init, 2, 'new token => reconnect');
  assert.ok(f.seen.bearers.has('Bearer new'));
  await gw.close(); await f.close();
});

test('cached session is not used after the token is deleted/expired (401)', async () => {
  const f = await fake();
  let tok: string | null = 't';
  const gw = new LiveSwiggyGateway({ foodUrl: f.url, dineoutUrl: f.url, tokenProvider: async () => tok });
  await gw.call('u', 'food', 'get_addresses');
  const before = f.seen.calls;
  tok = null; // e.g. account deleted
  await assert.rejects(gw.call('u', 'food', 'get_addresses'), { code: 'AUTH_REQUIRED', status: 401 });
  assert.equal(f.seen.calls, before, 'no request reached Swiggy');
  await gw.close(); await f.close();
});

test('unknown (non read/cart) tools are never auto-retried', async () => {
  const f = await fake({ fail503: true });
  const gw = new LiveSwiggyGateway({ foodUrl: f.url, dineoutUrl: f.url, tokenProvider: async () => 't', baseDelayMs: 5 });
  await assert.rejects(gw.call('u', 'food', 'mystery_tool'));
  assert.equal(f.seen.toolCalls.filter((t) => t === 'mystery_tool').length, 1);
  const before = f.seen.toolCalls.length;
  await assert.rejects(gw.call('u', 'food', 'get_addresses'));
  assert.equal(f.seen.toolCalls.length - before, 4, 'safe read tool: 1 + 3 retries');
  await gw.close(); await f.close();
});

test('agent allow-list excludes both money-moving tools', () => {
  assert.ok(!LLM_ALLOWED_TOOLS.has('place_food_order'));
  assert.ok(!LLM_ALLOWED_TOOLS.has('book_table'));
});

test('token crypto: round trip, tamper, truncated tag, malformed', () => {
  const blob = encryptToken('secret-token');
  assert.equal(decryptToken(blob), 'secret-token');
  const [iv = '', tag = '', ct = ''] = blob.split('.');
  const flipped = Buffer.from(ct, 'base64'); flipped[0] = (flipped[0] ?? 0) ^ 1;
  assert.throws(() => decryptToken([iv, tag, flipped.toString('base64')].join('.')), { code: 'AUTH_REQUIRED', status: 401 });
  const shortTag = Buffer.from(tag, 'base64').subarray(0, 4).toString('base64');
  assert.throws(() => decryptToken([iv, shortTag, ct].join('.')), { code: 'AUTH_REQUIRED' });
  assert.throws(() => decryptToken('garbage'), { code: 'AUTH_REQUIRED' });
  assert.throws(() => decryptToken('..'), { code: 'AUTH_REQUIRED' });
});

test('parser: JSON array text payloads and all error paths', () => {
  assert.deepEqual(readToolData({ content: [{ type: 'text', text: '[{"a":1}]' }] }), [{ a: 1 }]);
  assert.throws(() => readToolData({ isError: true, content: [{ type: 'text', text: 'x' }] }), { name: 'SwiggyError' });
  assert.throws(() => readToolData({ structuredContent: { success: false } }), { name: 'SwiggyError' });
  assert.throws(() => readToolData({ content: [{ type: 'text', text: '{"success":false}' }] }), { name: 'SwiggyError' });
});

test('ring buffer: limit 0 returns nothing', () => {
  const r = new RingBuffer<number>(3);
  [1, 2, 3, 4].forEach((n) => r.push(n));
  assert.deepEqual(r.list(0), []);
  assert.deepEqual(r.list(), [4, 3, 2]);
});

test('schema has all 13 tables and the one-open-pool partial unique index', async () => {
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  const names = (await db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'")).map((r) => r.name);
  for (const t of TABLE_NAMES) assert.ok(names.includes(t), t);
  assert.equal(TABLE_NAMES.length, 13);
  await db.run("INSERT INTO pools (id,key,restaurant_id,state,opened_at,deadline) VALUES ('p1','k','r','OPEN','a','b')");
  await assert.rejects(db.run("INSERT INTO pools (id,key,restaurant_id,state,opened_at,deadline) VALUES ('p2','k','r','OPEN','a','b')"));
  await db.run("INSERT INTO pools (id,key,restaurant_id,state,opened_at,deadline) VALUES ('p3','k','r','CLOSED','a','b')"); // partial: non-OPEN allowed
  await db.close();
});

test('deleteUserAccount erases every user-linked row, orphan crews, and nothing of other users', async () => {
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  for (const u of ['a', 'b']) {
    await db.run('INSERT INTO users (id, swiggy_ref_hash) VALUES (?, ?)', [u, `h${u}`]);
    await db.run("INSERT INTO tokens VALUES (?, 'swiggy', 'c', 'x')", [u]);
    await db.run('INSERT INTO budgets VALUES (?, ?, 1)', [u, '2026-12-14']);
    await db.run(
      'INSERT INTO pending_agent_actions (token_hash, user_id, action_type, parameters_json, interpretation_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [`hash${u}`, u, 'BUDGET_UPDATE', '{"amountPaise":1}', '{}', '2026-12-15T00:00:00.000Z', '2026-12-15T00:05:00.000Z'],
    );
    await db.run("INSERT INTO members (id,pool_id,user_id,items_json,quoted_paise,fallback,state) VALUES (?, 'p', ?, '[]', 1, 'SOLO', 'JOINED')", [`m${u}`, u]);
    await db.run("INSERT INTO orders VALUES (?, ?, NULL, 1, 'POOL', 'PAID', 'x')", [`o${u}`, u]);
    await db.run("INSERT INTO coin_entries VALUES (?, ?, 5, 'DROP', ?, NULL, 'x')", [`c${u}`, u, `r${u}`]);
    await db.run('INSERT INTO redemptions (id,booking_id,user_id,coins,state) VALUES (?, ?, ?, 1, ?)', [`rd${u}`, 'none', u, 'USED']);
  }
  // solo crew of a (gets erased) and shared crew of a+b (must survive)
  await db.run("INSERT INTO crews VALUES ('cs','Solo','ICS')");
  await db.run("INSERT INTO crew_members (crew_id,user_id) VALUES ('cs','a')");
  await db.run("INSERT INTO bookings (id,crew_id,slot_json,status) VALUES ('bs','cs','{}','SIM')");
  await db.run("INSERT INTO crews VALUES ('cx','Shared','ICX')");
  await db.run("INSERT INTO crew_members (crew_id,user_id) VALUES ('cx','a')");
  await db.run("INSERT INTO crew_members (crew_id,user_id) VALUES ('cx','b')");
  await db.run("INSERT INTO bookings (id,crew_id,slot_json,status) VALUES ('bx','cx','{}','SIM')");

  await deleteUserAccount('a', db);

  for (const t of ['users', 'tokens', 'budgets', 'pending_agent_actions', 'members', 'orders', 'coin_entries', 'redemptions']) {
    const col = t === 'users' ? 'id' : 'user_id';
    assert.equal((await db.query(`SELECT 1 FROM ${t} WHERE ${col} = 'a'`)).length, 0, `${t} erased`);
    assert.equal((await db.query(`SELECT 1 FROM ${t} WHERE ${col} = 'b'`)).length, 1, `${t} of other user kept`);
  }
  assert.equal((await db.query("SELECT 1 FROM crew_members WHERE user_id='a'")).length, 0);
  assert.equal((await db.query("SELECT 1 FROM crews WHERE id='cs'")).length, 0, 'orphan crew erased');
  assert.equal((await db.query("SELECT 1 FROM bookings WHERE id='bs'")).length, 0, 'orphan booking erased');
  assert.equal((await db.query("SELECT 1 FROM crews WHERE id='cx'")).length, 1, 'shared crew kept');
  assert.equal((await db.query("SELECT 1 FROM bookings WHERE id='bx'")).length, 1);
  assert.equal((await db.query("SELECT 1 FROM crew_members WHERE user_id='b'")).length, 1);
  await db.close();
});

test('transaction rolls back atomically (sqlite)', async () => {
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  await assert.rejects(db.transaction(async (tx) => {
    await tx.run('INSERT INTO users (id, swiggy_ref_hash) VALUES (?, ?)', ['z', 'h']);
    throw new Error('boom');
  }));
  assert.equal((await db.query("SELECT 1 FROM users WHERE id='z'")).length, 0);
  await db.close();
});
