import { FULFILMENT_MODEL } from '../pod/model';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDb } from '../db/client';
import { migrate } from '../db/schema';
import {
  assertAssistantActionAllowed, ASSISTANT_DISALLOWED_ACTIONS, AssistantActionForbiddenError, buildEssentialsCartFromIntent,
  getPostJoinPodOffer, parseEssentialsIntent,
} from '../pod/assistant';
import { seedPods } from '../pod/seed';

const GATE = 'Main Gate';
const MAIN = 'pod_main_gate';

async function setup() {
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  await seedPods(db);
  return db;
}
/** Test-only helper: zero a SKU's stock with a signed ADJUST move (append-only table, like production). */
async function zeroStock(db: Awaited<ReturnType<typeof setup>>, podId: string, skuId: string) {
  const r = (await db.query<{ q: number | string }>('SELECT SUM(qty) AS q FROM pod_stock_moves WHERE pod_id = ? AND sku_id = ?', [podId, skuId]))[0]!;
  await db.run(`INSERT INTO pod_stock_moves (id, pod_id, sku_id, qty, kind, ref_key, created_at) VALUES (?, ?, ?, ?, 'ADJUST', ?, ?)`,
    [`z_${podId}_${skuId}`, podId, skuId, -Number(r.q), `test-zero:${podId}:${skuId}`, new Date().toISOString()]);
}

test('parseEssentialsIntent distinguishes MEAL vs ESSENTIALS and parses Rs budget + category', () => {
  const e = parseEssentialsIntent('need some chips and a notebook under Rs 150 for exam tonight');
  assert.equal(e.kind, 'ESSENTIALS'); assert.equal(e.maxPrice, 15000);
  assert.deepEqual(e.items, ['chips', 'notebook', 'exam']);
  const s = parseEssentialsIntent('stationery below ₹200');
  assert.equal(s.kind, 'ESSENTIALS'); assert.equal(s.maxPrice, 20000); assert.equal(s.category, 'Stationery');
  assert.equal(parseEssentialsIntent('snacks 120 rs').category, 'Snacks');
  assert.equal(parseEssentialsIntent('snacks 120 rs').maxPrice, 12000);
  const m = parseEssentialsIntent('veg biryani under 250 delivered by 9pm');
  assert.equal(m.kind, 'MEAL'); assert.equal(m.maxPrice, 25000); assert.equal(m.diet, 'VEG'); assert.equal(m.items, undefined);
  assert.equal(parseEssentialsIntent('something spicy').maxPrice, null);
  assert.equal(parseEssentialsIntent('chips', { maxPrice: 9000 }).maxPrice, 9000); // default used only when text has no cap
});

test('buildEssentialsCartFromIntent: in-stock only, ACTIVE pod, maxPrice cap, coinPreview ignores earn_coins=0', async () => {
  const db = await setup();
  await zeroStock(db, MAIN, 'sku_chips'); // out of stock must never appear
  // Beverages: cold coffee 6500 (earns), water 2000 (no coin), energy 12500 (no coin; over cap).
  const cart = await buildEssentialsCartFromIntent(db, { gate: ' main gate ', intent: parseEssentialsIntent('beverages under Rs 100') });
  assert.equal(cart.pod?.id, MAIN); assert.equal(cart.simulated, true); assert.equal(cart.reason, null);
  assert.ok(cart.items.every((i) => i.qty >= 1 && i.qty <= i.on_hand));
  assert.ok(cart.totalPaise <= 10000);
  assert.equal(cart.totalPaise, cart.items.reduce((a, i) => a + i.line_paise, 0));
  const ids = cart.items.map((i) => i.sku_id);
  assert.ok(!ids.includes('sku_energy_drink')); // over the cap
  assert.ok(ids.includes('sku_cold_coffee') && ids.includes('sku_water_1l'));
  assert.equal(cart.eligiblePaise, 6500); // water (earn_coins=0) excluded
  assert.equal(cart.coinPreview, 1); // floor(6500 / 4000)
  assert.equal(cart.meetsMinBasket, false); // 8500 < 9900
  // Out-of-stock SKU is never suggested even when asked for by name.
  const chips = await buildEssentialsCartFromIntent(db, { gate: GATE, intent: parseEssentialsIntent('chips') });
  assert.equal(chips.items.length, 0); assert.equal(chips.reason, 'NO_MATCH');
  // A cap below every match -> OVER_BUDGET, nothing invented.
  const tight = await buildEssentialsCartFromIntent(db, { gate: GATE, intent: parseEssentialsIntent('desk lamp under 50') });
  assert.equal(tight.items.length, 0); assert.equal(tight.reason, 'OVER_BUDGET');
  // Read-only: no orders, no stock moves added by the builder.
  assert.equal(Number((await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM pod_orders'))[0]!.n), 0);
  await db.close();
});

test('buildEssentialsCartFromIntent returns NO_ACTIVE_POD cleanly for a PAUSED or missing gate pod', async () => {
  const db = await setup();
  const intent = parseEssentialsIntent('snacks under 150');
  const missing = await buildEssentialsCartFromIntent(db, { gate: 'Nowhere Gate', intent });
  assert.deepEqual(missing, { pod: null, items: [], totalPaise: 0, eligiblePaise: 0, coinPreview: 0, meetsMinBasket: false, maxPaise: 15000, reason: 'NO_ACTIVE_POD', simulated: true });
  await db.run(`UPDATE pods SET status = 'PAUSED' WHERE id = ?`, [MAIN]);
  const paused = await buildEssentialsCartFromIntent(db, { gate: GATE, intent });
  assert.equal(paused.pod, null); assert.equal(paused.reason, 'NO_ACTIVE_POD'); assert.equal(paused.items.length, 0);
  assert.equal(paused.coinPreview, 0); assert.equal(paused.meetsMinBasket, false);
  await db.close();
});

test('getPostJoinPodOffer: exact offer when stock > 0, offer:false when paused/empty/unknown gate', async () => {
  const db = await setup();
  const o = await getPostJoinPodOffer(db, { gate: GATE });
  assert.deepEqual(o, { offer: true, podId: MAIN, podName: 'Main Gate Pod (Simulated)', gate: GATE, message: 'Add essentials from your gate pod to this drop', inStockCount: 15, lowStockCount: 2, fulfilment: FULFILMENT_MODEL, simulated: true });
  assert.deepEqual(await getPostJoinPodOffer(db, { gate: 'Nowhere Gate' }), { offer: false });
  const skus = (await db.query<{ id: string }>('SELECT id FROM pod_skus')).map((r) => r.id);
  for (const s of skus) await zeroStock(db, MAIN, s);
  assert.deepEqual(await getPostJoinPodOffer(db, { gate: GATE }), { offer: false }); // empty
  await db.run(`UPDATE pods SET status = 'PAUSED' WHERE id = 'pod_north_hostel'`);
  assert.deepEqual(await getPostJoinPodOffer(db, { gate: 'North Hostel Gate' }), { offer: false }); // paused
  await db.close();
});

test('assertAssistantActionAllowed blocks pay, attach, food order, table booking and Instamart orders', () => {
  for (const a of ASSISTANT_DISALLOWED_ACTIONS) assert.throws(() => assertAssistantActionAllowed(a), AssistantActionForbiddenError);
  for (const a of ['pay_pod_order', 'attach_pod_order', 'place_food_order', 'book_table', 'instamart_place_order', 'Instamart-Create-Order', 'instamart_checkout', 'pay_order'])
    assert.throws(() => assertAssistantActionAllowed(a), /forbidden/);
  for (const a of ['suggest_essentials', 'parse_intent', 'search_food']) assert.doesNotThrow(() => assertAssistantActionAllowed(a));
});
