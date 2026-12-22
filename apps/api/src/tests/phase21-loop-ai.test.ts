import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TABLE_CAP } from '@pocketloop/shared';
import { isEssentialsPrompt, isSensitivePrompt, SENSITIVE_DEFAULT_REPLY } from '../agent/guard';
import { computeBudget, putBudget } from '../auth/budget';
import { addDays, computeWallet, grantCoins } from '../coins/ledger';
import { approveCrewCoins, createCrew } from '../dineout/crews';
import { markBookingCancelled } from '../dineout/redemptions';
import { bookDineoutTable } from '../dineout/service';
import { grantPodOrderCoins } from '../pod/coins';
import { refundPodOrder } from '../pod/admin-routes';
import { seedPods } from '../pod/seed';
import { rows, world } from './helpers';

const booking = (crewId: string, coins: number) => ({
  crewId, restaurantId: 'r1', restaurantName: 'R', slotId: 's1', reservationTime: '2030-01-01T19:00:00+05:30',
  guestCount: 2, latitude: 12.97, longitude: 77.59, coinAllocations: [{ userId: 'u1', coins }],
});

test('Pod order -> coins -> Dineout book/cancel/refund round-trip is idempotent; budget drops the refund', async () => {
  const w = await world(1);
  try {
    const now = new Date().toISOString();
    await seedPods(w.db, now);
    const pod = 'pod_main_gate';
    await w.db.run("INSERT INTO pod_orders (id, user_id, pod_id, state, total_paise, created_at) VALUES ('o21', 'u1', ?, 'DELIVERED', 20000, ?)", [pod, now]);
    await w.db.run("INSERT INTO pod_order_items (order_id, sku_id, qty, price_paise) VALUES ('o21', 'sku_toothpaste', 1, 20000)");
    assert.equal((await grantPodOrderCoins(w.db, 'o21', now)).granted, 5);
    assert.equal((await grantPodOrderCoins(w.db, 'o21', now)).granted, 0);

    const { crew } = await createCrew(w.db, 'u1', 'C');
    await approveCrewCoins(w.db, 'u1', crew.id, 5, now);
    const b = await bookDineoutTable(w.db, w.gw, 'u1', booking(crew.id, 5), now);
    assert.equal(b.booking.simulated, true);
    assert.equal((await computeWallet(w.db, 'u1', now)).availableCoins, 0);
    await markBookingCancelled(w.db, 'u1', b.booking.id, now);
    await markBookingCancelled(w.db, 'u1', b.booking.id, now);
    assert.equal((await computeWallet(w.db, 'u1', now)).availableCoins, 5);
    assert.equal((await computeWallet(w.db, 'u1', addDays(now, 31))).availableCoins, 0);

    assert.equal((await computeBudget(w.db, 'u1')).essentialsSpentPaise, 20000);
    assert.equal((await refundPodOrder(w.db, 'o21')).reversal.reversed, 5);
    assert.equal((await refundPodOrder(w.db, 'o21')).reversal.reversed, 0);
    assert.equal((await computeBudget(w.db, 'u1')).essentialsSpentPaise, 0);
    assert.equal((await computeWallet(w.db, 'u1', now)).availableCoins, 0);
    await assert.rejects(bookDineoutTable(w.db, w.gw, 'u1', booking(crew.id, 5), now));
  } finally { await w.close(); }
});

test('table cap is enforced', async () => {
  const w = await world(1);
  try {
    const now = new Date().toISOString();
    await grantCoins(w.db, { userId: 'u1', amount: TABLE_CAP + 1, kind: 'DROP', refKey: 'seed', expiresAt: addDays(now, 30), createdAt: now });
    const { crew } = await createCrew(w.db, 'u1', 'C');
    await approveCrewCoins(w.db, 'u1', crew.id, TABLE_CAP + 1, now);
    await assert.rejects(bookDineoutTable(w.db, w.gw, 'u1', booking(crew.id, TABLE_CAP + 1), now), /TABLE_CAP_EXCEEDED/);
  } finally { await w.close(); }
});

test('agent: budget copy, sensitive fallback, Essentials read-only, write confirmation', async () => {
  const w = await world(1);
  try {
    await putBudget(w.db, 'u1', 100_000);
    const run = (prompt: string) => w.http('POST', '/agent/execute', 'u1', { prompt });
    const budget = await run('how much have I spent');
    assert.match(budget.body.assistantMessage, /Food ₹0 \+ Essentials ₹0/);
    assert.doesNotMatch(budget.body.assistantMessage, /Instamart/);

    const bad = await run('who should I vote for in the election');
    assert.equal(bad.body.assistantMessage, SENSITIVE_DEFAULT_REPLY);
    assert.ok(!isSensitivePrompt('dying for a killer biryani'));

    const shop = await run('I need toothpaste');
    assert.equal(shop.body.result.kind, 'ESSENTIALS');
    assert.equal((await rows(w.db, 'SELECT id FROM pod_orders')).length, 0);
    assert.ok(!isEssentialsPrompt('veg noodles under 100'));

    const write = await run('set my budget to 500 rupees');
    assert.equal(write.body.actionStatus, 'CONFIRMATION_REQUIRED');
    assert.equal((await computeBudget(w.db, 'u1')).amountPaise, 100_000);
  } finally { await w.close(); }
});

test('no Google-key-shaped strings in the repo', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const shaped = new RegExp(['AI', 'za[0-9A-Za-z_-]{10,}'].join(''));
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (['node_modules', '.git', 'dist'].includes(e.name) || e.name === '.env') return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
  assert.deepEqual(walk(root).filter((f) => shaped.test(readFileSync(f, 'utf8'))), []);
});
