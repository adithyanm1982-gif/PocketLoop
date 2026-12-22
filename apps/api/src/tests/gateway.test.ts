import './helpers';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerErrorHandler } from '../auth/middleware';
import { readToolData } from '../mcp';
import { LiveSwiggyGateway } from '../mcp/live-gateway';
import { SwiggyError } from '../mcp/types';

/** Minimal local MCP server: `onCall` decides how each tools/call behaves. */
async function fakeMcp(onCall: (n: number) => 'ok' | 'hang' | 401 | 429) {
  let calls = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return; }
      const msg = JSON.parse(raw);
      if (msg.id === undefined) { res.writeHead(202).end(); return; }
      const reply = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      if (msg.method === 'initialize') return reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } });
      if (msg.method === 'tools/list') return reply({ tools: ['get_addresses', 'place_food_order'].map((name) => ({ name, inputSchema: { type: 'object' } })) });
      const mode = onCall(++calls);
      if (mode === 'hang') return;
      if (mode === 401) { res.writeHead(401).end(); return; }
      if (mode === 429) { res.writeHead(429, { 'retry-after': '1' }).end(); return; }
      reply({ content: [{ type: 'text', text: JSON.stringify({ success: true, data: { fine: true } }) }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const gw = new LiveSwiggyGateway({ foodUrl: url, dineoutUrl: url, tokenProvider: async () => 't', callTimeoutMs: 300, baseDelayMs: 5 });
  const close = async () => { await gw.close(); server.closeAllConnections(); server.close(); };
  return { gw, close, calls: () => calls };
}

test('401 becomes a re-auth response', async () => {
  const f = await fakeMcp(() => 401);
  const app = Fastify();
  registerErrorHandler(app);
  app.get('/x', () => f.gw.call('u', 'food', 'get_addresses'));
  app.get('/expired', () => { throw new SwiggyError('old', { code: 'AUTH_EXPIRED' }); });
  for (const url of ['/x', '/expired']) {
    const r = await app.inject(url);
    assert.equal(r.statusCode, 401);
    assert.equal(r.json().error, 'REAUTH_REQUIRED');
  }
  await app.close(); await f.close();
});

test('429 waits for Retry-After, then succeeds', async () => {
  const f = await fakeMcp((n) => (n === 1 ? 429 : 'ok'));
  const start = Date.now();
  assert.deepEqual(await f.gw.call('u', 'food', 'get_addresses'), { fine: true });
  assert.ok(Date.now() - start >= 950);
  assert.equal(f.calls(), 2);
  await f.close();
});

test('both payload styles parse identically', () => {
  const env = { success: true, data: { n: 1 } };
  assert.deepEqual(readToolData({ structuredContent: env }), readToolData({ content: [{ type: 'text', text: JSON.stringify(env) }] }));
});

test('order timeout: one attempt, no blind retry', async () => {
  process.env.ALLOW_REAL_ORDERS = 'true'; // local fake server only
  const f = await fakeMcp(() => 'hang');
  await assert.rejects(f.gw.call('u', 'food', 'place_food_order'), { code: 'TIMEOUT' });
  assert.equal(f.calls(), 1);
  await f.close();
  process.env.ALLOW_REAL_ORDERS = 'false';
});
