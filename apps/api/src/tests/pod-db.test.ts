import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CoinEntryKindSchema, deriveWalletSource } from '@pocketloop/shared';
import { createDb, type Db } from '../db/client';
import { POD_TABLE_NAMES, migrate } from '../db/schema';
import { getPodOnHandBySku } from '../pod/repo';
import { seedPods, SEED_PODS, SEED_SKUS, seedQty } from '../pod/seed';
import { InsufficientStockError, reserveStockForOrder, restockCancelledOrder } from '../pod/stock';

const POD = 'pod_main_gate';
async function fresh(seed = true): Promise<Db> {
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  if (seed) await seedPods(db);
  return db;
}
const onHand = async (db: Db, sku: string, pod = POD) => (await getPodOnHandBySku(db, pod, [sku])).get(sku)!;
const count = async (db: Db, t: string) => Number((await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))[0]!.n);
const kindRow = (db: Db, kind: string, ref: string) =>
  db.run('INSERT INTO coin_entries (id, user_id, amount, kind, ref_key, created_at) VALUES (?, ?, 1, ?, ?, ?)', [`id_${ref}`, 'u1', kind, ref, 'x']);

test('migration: 6 pod tables, pod_purchase accepted, invalid kind + duplicate ref_key rejected', async () => {
  const db = await fresh(false);
  assert.equal(POD_TABLE_NAMES.length, 6);
  for (const t of POD_TABLE_NAMES) assert.equal(await count(db, t), 0);
  await kindRow(db, 'pod_purchase', 'a');
  await kindRow(db, 'DROP', 'b');
  await assert.rejects(kindRow(db, 'BOGUS', 'c'), /CHECK/i);
  await assert.rejects(kindRow(db, 'pod_purchase', 'a'), /UNIQUE/i);
  await db.close();
});

test('migration: legacy coin_entries (no CHECK) is rebuilt in place and keeps rows', async () => {
  const db = await createDb('sqlite::memory:');
  await db.exec('CREATE TABLE coin_entries (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INTEGER NOT NULL, kind TEXT NOT NULL, ref_key TEXT NOT NULL UNIQUE, expires_at TEXT, created_at TEXT NOT NULL)');
  await db.run("INSERT INTO coin_entries VALUES ('c1','u1',5,'DROP','r1',NULL,'x')");
  await migrate(db); await migrate(db); // second run is a no-op
  assert.equal(await count(db, 'coin_entries'), 1);
  await kindRow(db, 'pod_purchase', 'n1');
  await assert.rejects(kindRow(db, 'BOGUS', 'n2'), /CHECK/i);
  await db.close();
});

test('seedPods is idempotent: same counts and identical on_hand', async () => {
  const db = await fresh();
  const snap = async () => JSON.stringify([await count(db, 'pods'), await count(db, 'pod_skus'), await count(db, 'pod_stock_moves'),
    ...(await Promise.all(SEED_PODS.map(async (p) => [...(await getPodOnHandBySku(db, p.id)).entries()].sort())))]);
  const a = await snap();
  assert.deepEqual(await seedPods(db), { pods: 2, skus: SEED_SKUS.length, moves: 0 });
  assert.equal(await snap(), a);
  assert.equal(await count(db, 'pod_stock_moves'), 2 * SEED_SKUS.length);
  for (const p of SEED_PODS) for (const s of SEED_SKUS) assert.ok(seedQty(p.id, s) <= s.demand * 3);
  await db.close();
});

test('reserveStockForOrder: shortfall throws, zero partial PICK inserts, on_hand never negative', async () => {
  const db = await fresh();
  const before = await onHand(db, 'sku_chips');
  const moves = await count(db, 'pod_stock_moves');
  const err = await reserveStockForOrder(db, { podId: POD, orderId: 'o1', items: [{ skuId: 'sku_chips', qty: 1 }, { skuId: 'sku_highlighters', qty: 3 }] })
    .catch((e: unknown) => e);
  assert.ok(err instanceof InsufficientStockError);
  assert.deepEqual(err.deficits, [{ skuId: 'sku_highlighters', requested: 3, available: 2, deficit: 1 }]);
  assert.equal(await count(db, 'pod_stock_moves'), moves);
  assert.equal(await onHand(db, 'sku_chips'), before);
  await db.close();
});

test('reserveStockForOrder: replay does not double-deduct (even when it took the last units)', async () => {
  const db = await fresh();
  const items = [{ skuId: 'sku_highlighters', qty: 1 }, { skuId: 'sku_highlighters', qty: 1 }]; // duplicates aggregate to 2 = all stock
  assert.deepEqual((await reserveStockForOrder(db, { podId: POD, orderId: 'o2', items })).reserved, ['sku_highlighters']);
  assert.equal(await onHand(db, 'sku_highlighters'), 0);
  assert.deepEqual((await reserveStockForOrder(db, { podId: POD, orderId: 'o2', items })).alreadyReserved, ['sku_highlighters']);
  assert.equal(await onHand(db, 'sku_highlighters'), 0);
  await db.close();
});

test('competing reservations for the last units: at most one wins, on_hand >= 0', async () => {
  const db = await fresh();
  const run = (orderId: string) => reserveStockForOrder(db, { podId: POD, orderId, items: [{ skuId: 'sku_energy_drink', qty: 2 }] });
  const res = await Promise.allSettled([run('a'), run('b')]); // on_hand = 3
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok((res.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason instanceof InsufficientStockError);
  assert.equal(await onHand(db, 'sku_energy_drink'), 1);
  await db.close();
});

test('paused pod refuses purchase reservations', async () => {
  const db = await fresh();
  await db.run("UPDATE pods SET status = 'PAUSED' WHERE id = ?", [POD]);
  await assert.rejects(reserveStockForOrder(db, { podId: POD, orderId: 'p', items: [{ skuId: 'sku_chips', qty: 1 }] }), /paused/);
  await db.close();
});

test('restockCancelledOrder restores stock idempotently and never mints unpicked stock', async () => {
  const db = await fresh();
  const items = [{ skuId: 'sku_chips', qty: 4 }];
  const start = await onHand(db, 'sku_chips');
  await reserveStockForOrder(db, { podId: POD, orderId: 'o3', items });
  assert.equal(await onHand(db, 'sku_chips'), start - 4);
  assert.deepEqual(await restockCancelledOrder(db, { podId: POD, orderId: 'o3', items }), ['sku_chips']);
  assert.deepEqual(await restockCancelledOrder(db, { podId: POD, orderId: 'o3', items }), []);
  assert.equal(await onHand(db, 'sku_chips'), start);
  assert.deepEqual(await restockCancelledOrder(db, { podId: POD, orderId: 'never-picked', items }), []);
  assert.equal(await onHand(db, 'sku_chips'), start);
  await db.close();
});

test('deriveWalletSource maps pod_purchase to ESSENTIALS and pool kinds to POOL', () => {
  assert.equal(deriveWalletSource('pod_purchase'), 'ESSENTIALS');
  for (const k of CoinEntryKindSchema.options.filter((k) => k !== 'pod_purchase')) assert.equal(deriveWalletSource(k), 'POOL');
});
