import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nowIso } from '@pocketloop/shared';
import { getPodOnHandBySku } from '../pod/repo';
import { seedPods } from '../pod/seed';
import { rows, world } from './helpers';

const MAIN = 'pod_main_gate';
async function aw(seed = true) {
  const w = await world(1);
  if (seed) await seedPods(w.db);
  const post = (url: string, payload: object = {}) =>
    w.app.inject({ method: 'POST', url, headers: { 'x-test-user-id': 'u1' }, payload }).then((r) => ({ status: r.statusCode, body: r.json() as any }));
  const order = async (id: string, state: string) => {
    await w.db.run('INSERT INTO pod_orders (id, user_id, pod_id, total_paise, state, created_at) VALUES (?, ?, ?, 1, ?, ?)', [id, 'u1', MAIN, state, nowIso()]);
    await w.db.run('INSERT INTO pod_order_items (order_id, sku_id, qty, price_paise) VALUES (?, ?, 4, 24900)', [id, 'sku_desk_lamp']); // 99600 -> 10 coins
  };
  const coins = async (ref: string) => (await rows(w.db, 'SELECT amount, kind FROM coin_entries WHERE ref_key = ?', [ref]));
  return { ...w, post, order, coins };
}

test('POST /admin/pods/seed seeds cleanly and is idempotent', async () => {
  const w = await aw(false);
  const a = await w.post('/admin/pods/seed');
  assert.equal(a.status, 200); assert.equal(a.body.simulated, true);
  assert.deepEqual(a.body.seeded, { pods: 2, skus: 15, moves: 30 });
  const count = async () => [await rows(w.db, 'SELECT id FROM pods'), await rows(w.db, 'SELECT id FROM pod_skus'), await rows(w.db, 'SELECT id FROM pod_stock_moves')].map((r) => r.length);
  assert.deepEqual(await count(), [2, 15, 30]);
  const b = await w.post('/admin/pods/seed');
  assert.equal(b.status, 200); assert.equal(b.body.seeded.moves, 0);
  assert.deepEqual(await count(), [2, 15, 30]);
  await w.close();
});

test('handoff moves PACKED -> HANDED_TO_RIDER, rejects PAID/QUOTED with 409 and replays idempotently', async () => {
  const w = await aw();
  await w.order('p1', 'PACKED'); await w.order('p2', 'PAID'); await w.order('p3', 'QUOTED');
  const a = await w.post('/admin/pod-orders/p1/handoff');
  assert.equal(a.status, 200); assert.equal(a.body.replayed, false); assert.equal(a.body.simulated, true);
  assert.equal(a.body.order.state, 'HANDED_TO_RIDER'); assert.equal('pickup_code_hash' in a.body.order, false);
  const b = await w.post('/admin/pod-orders/p1/handoff');
  assert.equal(b.status, 200); assert.equal(b.body.replayed, true);
  for (const id of ['p2', 'p3']) { const r = await w.post(`/admin/pod-orders/${id}/handoff`); assert.equal(r.status, 409); assert.equal(r.body.error, 'INVALID_STATE'); }
  const m = await w.post('/admin/pod-orders/nope/handoff');
  assert.equal(m.status, 404); assert.equal(m.body.error, 'POD_ORDER_NOT_FOUND');
  await w.close();
});

test('deliver moves HANDED_TO_RIDER -> DELIVERED, grants pod_purchase coins once, replay adds zero', async () => {
  const w = await aw();
  await w.order('d1', 'HANDED_TO_RIDER'); await w.order('d2', 'PACKED');
  assert.equal((await w.post('/admin/pod-orders/d2/deliver')).status, 409);
  const a = await w.post('/admin/pod-orders/d1/deliver');
  assert.equal(a.status, 200); assert.equal(a.body.replayed, false); assert.equal(a.body.order.state, 'DELIVERED');
  assert.match(a.body.order.delivered_at, /^\d{4}-\d\d-\d\dT.*Z$/);
  assert.equal(a.body.coins.granted, 10); assert.equal(a.body.coins.refKey, 'pod:d1');
  const e = await w.coins('pod:d1');
  assert.equal(e.length, 1); assert.equal(e[0]!.kind, 'pod_purchase'); assert.equal(Number(e[0]!.amount), 10);
  const b = await w.post('/admin/pod-orders/d1/deliver');
  assert.equal(b.status, 200); assert.equal(b.body.replayed, true); assert.equal(b.body.coins.granted, 0);
  assert.equal((await w.coins('pod:d1')).length, 1);
  await w.close();
});

test('refund reverses granted coins once (rev:<orderId>) and replays idempotently', async () => {
  const w = await aw();
  await w.order('r1', 'HANDED_TO_RIDER'); await w.order('r2', 'PAID');
  assert.equal((await w.post('/admin/pod-orders/r2/refund')).status, 409);
  assert.equal((await w.post('/admin/pod-orders/nope/refund')).status, 404);
  await w.post('/admin/pod-orders/r1/deliver');
  const a = await w.post('/admin/pod-orders/r1/refund');
  assert.equal(a.status, 200); assert.equal(a.body.order_id, 'r1'); assert.equal(a.body.simulated, true);
  assert.deepEqual(a.body.reversal, { reversed: 10, replayed: false, refKey: 'rev:r1' });
  const b = await w.post('/admin/pod-orders/r1/refund');
  assert.equal(b.body.reversal.reversed, 0); assert.equal(b.body.reversal.replayed, true);
  const rev = await w.coins('rev:r1');
  assert.equal(rev.length, 1); assert.equal(Number(rev[0]!.amount), -10); assert.equal(rev[0]!.kind, 'REVERSAL');
  await w.close();
});

test('inject-variance appends an ADJUST move (clamped at 0) and a subsequent audit detects the shrink', async () => {
  const w = await aw();
  const on = async () => (await getPodOnHandBySku(w.db, MAIN, ['sku_chips'])).get('sku_chips')!;
  assert.equal(await on(), 60);
  const a = await w.post(`/admin/pods/${MAIN}/inject-variance`, { sku_id: 'sku_chips', drop_qty: 10, key: 'k1' });
  assert.equal(a.status, 200); assert.deepEqual([a.body.injected_delta, a.body.on_hand, a.body.simulated], [-10, 50, true]);
  const mv = await rows(w.db, "SELECT kind, qty, ref_key FROM pod_stock_moves WHERE ref_key LIKE 'inject:%'");
  assert.equal(mv.length, 1); assert.equal(mv[0]!.kind, 'ADJUST'); assert.equal(Number(mv[0]!.qty), -10);
  const rp = await w.post(`/admin/pods/${MAIN}/inject-variance`, { sku_id: 'sku_chips', drop_qty: 10, key: 'k1' });
  assert.equal(rp.body.injected_delta, 0); assert.equal(await on(), 50);
  // ledger now 50, physical shelf still holds 60: the audit sees a 20% variance
  const audit = await w.post('/shop/audit', { pod_id: MAIN, counted: [{ sku_id: 'sku_biscuits', qty: 45 }, { sku_id: 'sku_chips', qty: 60 }] });
  assert.equal(audit.status, 200); assert.equal(audit.body.flagged, true);
  assert.equal(audit.body.audits.find((x: any) => x.sku_id === 'sku_chips').variance, 10);
  const big = await w.post(`/admin/pods/${MAIN}/inject-variance`, { sku_id: 'sku_chips', delta_qty: -999 });
  assert.equal(big.body.on_hand, 0); assert.equal(big.body.injected_delta, -60); // audit reconciled ledger 50 -> 60 (AUDIT_ADJUST +10); clamped, never negative
  assert.equal((await w.post(`/admin/pods/nope/inject-variance`, { drop_qty: 1 })).status, 404);
  assert.equal((await w.post(`/admin/pods/${MAIN}/inject-variance`, { sku_id: 'sku_zzz', drop_qty: 1 })).body.error, 'UNKNOWN_SKU');
  assert.equal((await w.post(`/admin/pods/${MAIN}/inject-variance`, { sku_id: 'sku_chips' })).status, 400);
  await w.close();
});
