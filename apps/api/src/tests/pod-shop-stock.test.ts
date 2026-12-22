import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPodOnHandBySku } from '../pod/repo';
import { seedPods } from '../pod/seed';
import { rows, world } from './helpers';

const MAIN = 'pod_main_gate', NORTH = 'pod_north_hostel';
// Seed: Main chips on_hand 60 = cap (20/day x 3); North cup_noodles on_hand 3, cap 36 (12/day x 3).
async function sw() {
  const w = await world(1);
  await seedPods(w.db);
  const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
    w.app.inject({ method: 'POST', url, headers: { 'x-test-user-id': 'u1', ...headers }, payload }).then((r) => ({ status: r.statusCode, body: r.json() as any }));
  const onHand = async (pod: string, sku: string) => (await getPodOnHandBySku(w.db, pod, [sku])).get(sku)!;
  return { ...w, post, onHand };
}

test('valid receive increments on_hand and respects Idempotency-Key', async () => {
  const w = await sw();
  const body = { pod_id: NORTH, items: [{ sku_id: 'sku_cup_noodles', qty: 5 }] };
  const a = await w.post('/shop/stock/receive', body, { 'idempotency-key': 'r1' });
  assert.equal(a.status, 200); assert.equal(a.body.simulated, true);
  assert.deepEqual(a.body.items[0].sku, { id: 'sku_cup_noodles', pod_id: NORTH, name: 'Cup Noodles Masala', on_hand: 8, low_stock: false });
  assert.equal(a.body.items[0].added, 5); assert.equal(a.body.items[0].max_allowed, 36);
  const b = await w.post('/shop/stock/receive', body, { 'idempotency-key': 'r1' });
  assert.equal(b.status, 200); assert.deepEqual(b.body, a.body);
  assert.equal(await w.onHand(NORTH, 'sku_cup_noodles'), 8); // replay did not add again
  assert.equal(await w.onHand(MAIN, 'sku_cup_noodles'), 36); // other pod untouched
  await w.close();
});

test('receive above the 3-day cover cap returns 409 STOCK_COVER_EXCEEDED and changes nothing (all-or-nothing)', async () => {
  const w = await sw();
  const r = await w.post('/shop/stock/receive', { pod_id: MAIN, items: [{ sku_id: 'sku_chips', qty: 1 }] });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'STOCK_COVER_EXCEEDED');
  assert.equal(r.body.on_hand, 60); assert.equal(r.body.requested, 1); assert.equal(r.body.max_allowed, 60);
  const mixed = await w.post('/shop/stock/receive', { pod_id: NORTH, items: [{ sku_id: 'sku_gel_pens', qty: 1 }, { sku_id: 'sku_chips', qty: 41 }] }); // chips North 40 + 41 > 60
  assert.equal(mixed.status, 409); assert.equal(mixed.body.items.length, 1);
  assert.equal(await w.onHand(MAIN, 'sku_chips'), 60);
  assert.equal(await w.onHand(NORTH, 'sku_gel_pens'), 2); // valid line rolled back too
  await w.close();
});

test('audit within 2% reconciles on_hand and is not flagged', async () => {
  const w = await sw();
  const r = await w.post('/shop/audit', { pod_id: MAIN, counted: [{ sku_id: 'sku_chips', qty: 59 }, { sku_id: 'sku_biscuits', qty: 45 }] });
  assert.equal(r.status, 200); assert.equal(r.body.simulated, true);
  assert.equal(r.body.flagged, false); assert.equal(r.body.pod_paused, false);
  const chips = r.body.audits.find((a: any) => a.sku_id === 'sku_chips');
  assert.deepEqual(chips, { sku_id: 'sku_chips', expected: 60, counted: 59, variance: -1, variance_pct: 1.67, flagged: false });
  assert.equal(await w.onHand(MAIN, 'sku_chips'), 59);
  const a = (await rows(w.db, 'SELECT flagged, variance_pct FROM pod_audits WHERE pod_id = ?', [MAIN]));
  assert.equal(a.length, 1); assert.equal(Number(a[0]!.flagged), 0);
  assert.equal((await rows(w.db, 'SELECT status FROM pods WHERE id = ?', [MAIN]))[0]!.status, 'ACTIVE');
  await w.close();
});

test('two consecutive audits above 5% flag both and PAUSE the pod', async () => {
  const w = await sw();
  const one = await w.post('/shop/audit', { pod_id: MAIN, counted: [{ sku_id: 'sku_chips', qty: 50 }] }); // 60 -> 50 = 16.67%
  assert.equal(one.body.audits[0].flagged, true); assert.equal(one.body.audits[0].variance_pct, 16.67);
  assert.equal(one.body.pod_paused, false);
  const two = await w.post('/shop/audit', { pod_id: MAIN, counted: [{ sku_id: 'sku_chips', qty: 40 }] }); // 50 -> 40 = 20%
  assert.equal(two.status, 200); assert.equal(two.body.audits[0].flagged, true); assert.equal(two.body.pod_paused, true);
  assert.equal((await rows(w.db, 'SELECT status FROM pods WHERE id = ?', [MAIN]))[0]!.status, 'PAUSED');
  assert.equal((await rows(w.db, 'SELECT flagged FROM pod_audits WHERE pod_id = ?', [MAIN])).every((a) => Number(a.flagged) === 1), true);
  assert.equal(await w.onHand(MAIN, 'sku_chips'), 40);
  const order = await w.http('POST', '/pod-orders', 'u1', { pod_id: MAIN, items: [{ sku_id: 'sku_noodles_4pk', qty: 2 }] });
  assert.equal(order.status, 409); assert.equal(order.body.error, 'POD_PAUSED'); // students are blocked
  await w.close();
});
