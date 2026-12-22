import { FULFILMENT_MODEL } from '../pod/model';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedPods } from '../pod/seed';
import { DOSA, RID, rows, world } from './helpers';

// addUser() puts every test student at 'Main Gate'; seedPods() makes pod_main_gate ACTIVE with full stock there.

test('POST /agent/search: essentials query returns kind ESSENTIALS with a deterministic simulated cart (no order created)', async () => {
  const w = await world(1);
  try {
    await seedPods(w.db);
    const a = await w.http('POST', '/agent/search', 'u1', { prompt: 'chips and notebook under Rs 150' });
    assert.equal(a.status, 200, a.raw);
    assert.equal(a.body.kind, 'ESSENTIALS'); assert.equal(a.body.simulated, true);
    assert.equal(a.body.intent.kind, 'ESSENTIALS'); assert.equal(a.body.intent.maxPrice, 15000);
    const c = a.body.essentialsCart;
    assert.deepEqual(c.items.map((i: any) => i.sku_id), ['sku_chips', 'sku_notebook']);
    assert.equal(c.totalPaise, 8000); assert.equal(c.eligiblePaise, 8000); assert.equal(c.coinPreview, 2);
    assert.equal(c.meetsMinBasket, false); assert.equal(c.reason, null); assert.equal(c.pod.id, 'pod_main_gate');
    assert.match(a.body.message, /Minimum basket is ₹99/); assert.match(a.body.message, /nothing has been ordered/);
    const b = await w.http('POST', '/agent/search', 'u1', { prompt: 'chips and notebook under Rs 150' });
    assert.deepEqual(b.body, a.body); // deterministic
    assert.equal((await rows(w.db, 'SELECT id FROM pod_orders')).length, 0); // read-only
  } finally { await w.close(); }
});

test('POST /agent/search: a meal query still takes the MEAL path (no ESSENTIALS fields)', async () => {
  const w = await world(1);
  try {
    await seedPods(w.db);
    const r = await w.http('POST', '/agent/search', 'u1', { prompt: 'masala dosa', maxPricePaise: 15000 });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.kind, undefined); assert.equal(r.body.essentialsCart, undefined);
    assert.ok(Array.isArray(r.body.options)); assert.ok(r.body.parsedIntent && typeof r.body.status === 'string');
  } finally { await w.close(); }
});

test('POST /pools/join returns the post-join podOffer when the gate pod has stock', async () => {
  const w = await world(1);
  try {
    await seedPods(w.db);
    const j = await w.http('POST', '/pools/join', 'u1', { restaurantId: RID, items: DOSA, fallback: 'SOLO' });
    assert.equal(j.status, 200, j.raw); assert.equal(j.body.simulated, true);
    assert.deepEqual(j.body.podOffer, {
      offer: true, podId: 'pod_main_gate', podName: 'Main Gate Pod (Simulated)', gate: 'Main Gate',
      message: 'Add essentials from your gate pod to this drop', inStockCount: 15, lowStockCount: 2, fulfilment: FULFILMENT_MODEL, simulated: true,
    });
    assert.equal((await rows(w.db, 'SELECT id FROM pod_orders')).length, 0); // never auto-attaches/reserves
  } finally { await w.close(); }
});
