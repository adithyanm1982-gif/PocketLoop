import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedPods } from '../pod/seed';
import { subscribePodOrder } from '../pod/events';
import { recentRejectedScans, resetRejectedScans } from '../pod/shop-routes';
import { rows, world, type J } from './helpers';

const POD = 'pod_main_gate';
const NOODLES = 'sku_noodles_4pk'; // 5600 paise
const CHIPS = 'sku_chips'; // 2000 paise (check seed id below)
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

async function sw() {
  resetRejectedScans();
  const w = await world(2);
  await seedPods(w.db);
  const make = async (pay = true) => {
    const o = await w.http('POST', '/pod-orders', 'u1', { pod_id: POD, items: [{ sku_id: NOODLES, qty: 2 }, { sku_id: CHIPS, qty: 1 }] });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const id = o.body.order.id as string;
    if (pay) assert.equal((await w.http('POST', `/pod-orders/${id}/pay`, 'u1')).status, 200);
    return id;
  };
  const scan = (id: string, sku: string, headers: Record<string, string> = {}) =>
    w.app.inject({ method: 'POST', url: `/shop/orders/${id}/scan`, headers: { 'x-test-user-id': 'u1', ...headers }, payload: { sku_id: sku } })
      .then((r) => ({ status: r.statusCode, body: r.json() as J }));
  const scanRows = async (id: string) => (await rows(w.db, 'SELECT sku_id, unit_no FROM pod_order_scans WHERE order_id = ?', [id])).length;
  return { ...w, make, scan, scanRows };
}

test('GET /shop/orders lists the active queue (items, progress, simulated) and never pickup_code_hash', async () => {
  const w = await sw();
  const paid = await w.make(true);
  const quoted = await w.make(false);
  const r = await w.http('GET', `/shop/orders?pod_id=${POD}`, 'u1');
  assert.equal(r.status, 200); assert.equal(r.body.simulated, true);
  assert.deepEqual(r.body.orders.map((o: J) => o.id), [paid]); // QUOTED is not in the default queue
  const o = r.body.orders[0];
  assert.equal(o.state, 'PAID'); assert.equal(o.pod_id, POD); assert.equal(o.pool_id, null); assert.equal(o.simulated, true);
  assert.equal(o.total_paise, 2 * 5600 + 2000);
  assert.equal(o.total_units, 3); assert.equal(o.scanned_units, 0);
  assert.deepEqual(o.items.map((i: J) => [i.sku_id, i.qty, i.scanned]).sort(), [[CHIPS, 1, 0], [NOODLES, 2, 0]]);
  assert.ok(o.items.every((i: J) => typeof i.name === 'string' && typeof i.price_paise === 'number'));
  assert.equal(JSON.stringify(r.body).includes('pickup_code_hash'), false);
  assert.deepEqual((await w.http('GET', `/shop/orders?state=QUOTED`, 'u1')).body.orders.map((o: J) => o.id), [quoted]);
  assert.equal((await w.http('GET', '/shop/orders?state=NOPE', 'u1')).status, 400);
  await w.close();
});

test('valid scans move PAID -> PICKING -> PACKED with UTC timestamps and SSE events', async () => {
  const w = await sw();
  const id = await w.make();
  let events = 0; const off = subscribePodOrder(id, () => { events++; });

  const a = await w.scan(id, NOODLES);
  assert.equal(a.status, 200); assert.equal(a.body.simulated, true);
  assert.deepEqual(a.body.scan, { sku_id: NOODLES, scanned: 1, qty: 2 });
  assert.equal(a.body.order.state, 'PICKING'); assert.match(a.body.order.picking_at, ISO); assert.equal(a.body.order.packed_at, null);

  const b = await w.scan(id, CHIPS);
  assert.equal(b.body.order.state, 'PICKING'); assert.equal(b.body.order.picking_at, a.body.order.picking_at);
  const c = await w.scan(id, NOODLES);
  assert.equal(c.status, 200); assert.equal(c.body.order.state, 'PACKED'); assert.match(c.body.order.packed_at, ISO);
  assert.ok(c.body.order.packed_at >= c.body.order.picking_at);
  assert.equal(c.body.order.scanned_units, 3);
  assert.equal(events, 3);

  assert.equal((await w.scan(id, NOODLES)).status, 409); // PACKED: no more scans
  const again = await w.http('POST', `/shop/orders/${id}/packed`, 'u1');
  assert.equal(again.status, 200); assert.equal(again.body.replayed, true); assert.equal(again.body.order.packed_at, c.body.order.packed_at);
  assert.equal(events, 3); // idempotent re-pack emits nothing
  off(); await w.close();
});

test('unknown SKU / over-scan are rejected with 400, logged, and do not advance state', async () => {
  const w = await sw();
  const id = await w.make();
  const bad = await w.scan(id, 'sku_not_on_order');
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'UNKNOWN_ITEM'); assert.equal(bad.body.sku_id, 'sku_not_on_order');
  const st = async () => (await rows(w.db, 'SELECT state, picking_at FROM pod_orders WHERE id = ?', [id]))[0]!;
  const s0 = await st(); assert.equal(s0.state, 'PAID'); assert.equal(s0.picking_at, null);
  assert.equal(await w.scanRows(id), 0);
  assert.equal((await w.http('POST', `/shop/orders/${id}/packed`, 'u1')).status, 409); // PAID is not packable
  assert.equal((await w.app.inject({ method: 'POST', url: `/shop/orders/${id}/scan`, headers: { 'x-test-user-id': 'u1' }, payload: { sku_id: NOODLES, qty: 5 } })).statusCode, 400);

  assert.equal((await w.scan(id, CHIPS)).status, 200);
  const dup = await w.scan(id, CHIPS); // chips qty is 1
  assert.equal(dup.status, 400); assert.equal(dup.body.error, 'ALREADY_SCANNED');
  assert.equal(await w.scanRows(id), 1);
  assert.equal((await st()).state, 'PICKING');
  const rem = await w.http('POST', `/shop/orders/${id}/packed`, 'u1');
  assert.equal(rem.status, 409); assert.equal(rem.body.error, 'ITEMS_REMAINING'); assert.deepEqual(rem.body.remaining, [{ sku_id: NOODLES, remaining: 2 }]);
  assert.equal((await st()).state, 'PICKING');

  assert.deepEqual(recentRejectedScans().map((r) => r.reason), ['UNKNOWN_ITEM', 'ALREADY_SCANNED']);
  await w.close();
});

test('replaying the same Idempotency-Key does not double-count a scan', async () => {
  const w = await sw();
  const id = await w.make();
  const k1 = await w.scan(id, NOODLES, { 'idempotency-key': 'k1' });
  const k1b = await w.scan(id, NOODLES, { 'idempotency-key': 'k1' });
  assert.equal(k1.status, 200); assert.equal(k1b.status, 200);
  assert.deepEqual(k1b.body, k1.body);
  assert.equal(await w.scanRows(id), 1);
  assert.equal((await w.http('GET', '/shop/orders', 'u1')).body.orders[0].items.find((i: J) => i.sku_id === NOODLES).scanned, 1);

  const k2 = await w.scan(id, NOODLES, { 'idempotency-key': 'k2' }); // a new key is a new physical scan
  assert.equal(k2.body.scan.scanned, 2); assert.equal(await w.scanRows(id), 2);
  await w.close();
});
