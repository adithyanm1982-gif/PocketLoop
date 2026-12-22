/** Idempotent pod seed (reusable by a later POST /admin/pods/seed). SIMULATED campus partner shops, not Swiggy/Instamart. */
import { POD_PICK_FEE_PAISE, POD_SHELF_FEE_MONTH_PAISE, POD_STOCK_COVER_DAYS } from '@pocketloop/shared';
import type { Db } from '../db/client';
import { recordStockMove } from './repo';

/** Gates reused from fixtures/food.json + seed-demo ('Main Gate' is the demo student's gate). */
export const SEED_PODS = [
  { id: 'pod_main_gate', name: 'Main Gate Pod (Simulated)', gate: 'Main Gate', shop_name: 'Campus Partner Shop - Main Gate (Simulated)' },
  { id: 'pod_north_hostel', name: 'North Hostel Pod (Simulated)', gate: 'North Hostel Gate', shop_name: 'Campus Partner Shop - North Hostel (Simulated)' },
] as const;

type Sku = { id: string; name: string; category: string; price: number; earn: 0 | 1; tag: string; demand: number };
export const SEED_SKUS: Sku[] = [
  { id: 'sku_noodles_4pk', name: 'Instant Masala Noodles (4-pack)', category: 'Instant Food', price: 5600, earn: 1, tag: 'Late-Night Study', demand: 18 },
  { id: 'sku_cup_noodles', name: 'Cup Noodles Masala', category: 'Instant Food', price: 4500, earn: 1, tag: 'Late-Night Study', demand: 12 },
  { id: 'sku_poha_cup', name: 'Instant Poha Cup', category: 'Instant Food', price: 3500, earn: 1, tag: 'Hostel Staple', demand: 8 },
  { id: 'sku_chips', name: 'Potato Chips Classic (52 g)', category: 'Snacks', price: 2000, earn: 1, tag: 'Late-Night Study', demand: 20 },
  { id: 'sku_biscuits', name: 'Glucose Biscuits (Family Pack)', category: 'Snacks', price: 3000, earn: 1, tag: 'Hostel Staple', demand: 15 },
  { id: 'sku_chikki', name: 'Peanut Chikki (Pack of 4)', category: 'Snacks', price: 2000, earn: 1, tag: 'Exam Kit', demand: 10 },
  { id: 'sku_cold_coffee', name: 'Cold Coffee Can (200 ml)', category: 'Beverages', price: 6500, earn: 1, tag: 'Late-Night Study', demand: 14 },
  { id: 'sku_energy_drink', name: 'Energy Drink (250 ml)', category: 'Beverages', price: 12500, earn: 0, tag: 'Exam Kit', demand: 6 },
  { id: 'sku_water_1l', name: 'Packaged Drinking Water (1 L)', category: 'Beverages', price: 2000, earn: 0, tag: 'Hostel Staple', demand: 25 },
  { id: 'sku_notebook', name: 'Ruled Notebook (172 pages)', category: 'Stationery', price: 6000, earn: 1, tag: 'Exam Kit', demand: 9 },
  { id: 'sku_gel_pens', name: 'Gel Pens (Pack of 5)', category: 'Stationery', price: 5000, earn: 1, tag: 'Exam Kit', demand: 12 },
  { id: 'sku_highlighters', name: 'Highlighter Set (4 colours)', category: 'Stationery', price: 12000, earn: 1, tag: 'Exam Kit', demand: 5 },
  { id: 'sku_desk_lamp', name: 'Rechargeable LED Desk Lamp', category: 'Stationery', price: 24900, earn: 1, tag: 'Late-Night Study', demand: 3 },
  { id: 'sku_shampoo', name: 'Shampoo Sachets (Pack of 10)', category: 'Personal Care', price: 1500, earn: 1, tag: 'Hostel Staple', demand: 10 },
  { id: 'sku_toothpaste', name: 'Toothpaste (100 g)', category: 'Personal Care', price: 6500, earn: 1, tag: 'Hostel Staple', demand: 7 },
];

/** Initial RECEIVE qty per pod/sku: Main = full cover (demand x 3), North = 2 days; four deliberate low-stock SKUs. */
const LOW: Record<string, Record<string, number>> = {
  pod_main_gate: { sku_highlighters: 2, sku_energy_drink: 3 },
  pod_north_hostel: { sku_gel_pens: 2, sku_cup_noodles: 3 },
};
export function seedQty(podId: string, s: Sku): number {
  const cap = s.demand * POD_STOCK_COVER_DAYS;
  return Math.min(cap, LOW[podId]?.[s.id] ?? (podId === 'pod_main_gate' ? cap : s.demand * 2));
}

export async function seedPods(db: Db, now = new Date().toISOString()): Promise<{ pods: number; skus: number; moves: number }> {
  return db.transaction(async (tx) => {
    for (const p of SEED_PODS) {
      await tx.run(`INSERT INTO pods (id, name, gate, shop_name, status, shelf_fee_paise, pick_fee_paise, created_at)
        VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?) ON CONFLICT (id) DO NOTHING`, [p.id, p.name, p.gate, p.shop_name, POD_SHELF_FEE_MONTH_PAISE, POD_PICK_FEE_PAISE, now]);
    }
    for (const s of SEED_SKUS) {
      await tx.run(`INSERT INTO pod_skus (id, name, category, price_paise, earn_coins, student_tag, avg_daily_demand, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`, [s.id, s.name, s.category, s.price, s.earn, s.tag, s.demand, now]);
    }
    let moves = 0;
    for (const p of SEED_PODS) for (const s of SEED_SKUS) {
      if (await recordStockMove(tx, { podId: p.id, skuId: s.id, qty: seedQty(p.id, s), kind: 'RECEIVE', refKey: `seed:${p.id}:${s.id}`, createdAt: now })) moves++;
    }
    return { pods: SEED_PODS.length, skus: SEED_SKUS.length, moves };
  });
}
