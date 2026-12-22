import { z } from 'zod';
import { CoinEntryKindSchema, IsoUtcSchema, PaiseSchema, PoolStateSchema } from './schemas';

/**
 * PocketLoop Phase 2 - Essentials Pod contracts (shared by api + web).
 * Everything numeric here is an UNTESTED PILOT ASSUMPTION, not an official Swiggy/Instamart figure.
 * Money is integer paise only. COIN_EXPIRY_DAYS (30) already lives in constants.ts (single source of truth;
 * Developer Guide Sections 7 and 14 fix it at 30 days - do not change it) and is intentionally NOT redefined here.
 */

/** ---- Pilot assumption constants (simulated; not official figures) ---- */
export const POD_COIN_RATE_PAISE = 4000; // 1 coin per Rs 40 of eligible items
export const POD_COIN_MAX_PER_ORDER = 10;
export const COIN_WEEKLY_CAP_TOTAL = 40; // pool + essentials purchase coins combined
export const POD_MIN_BASKET_PAISE = 9900; // Rs 99 minimum basket
export const POD_STOCK_COVER_DAYS = 3;
export const SHRINK_ALLOWANCE_PCT = 2;
export const SHRINK_PAUSE_PCT = 5; // two consecutive audits at/above this trigger PAUSED
export const POD_PICK_FEE_PAISE = 500; // per order shop fee, display only
export const POD_SHELF_FEE_MONTH_PAISE = 150000; // monthly shelf fee, display only
export const EXPIRY_NUDGE_DAYS = [7, 2] as const;

/** ---- Enums / state unions ---- */
export const PodStatusSchema = z.enum(['ACTIVE', 'PAUSED']);
export type PodStatus = z.infer<typeof PodStatusSchema>;

export const PodStockMoveKindSchema = z.enum(['RECEIVE', 'PICK', 'ADJUST', 'AUDIT_ADJUST']);
export type PodStockMoveKind = z.infer<typeof PodStockMoveKindSchema>;

export const PodOrderStateSchema = z.enum(['QUOTED', 'PAID', 'PICKING', 'PACKED', 'HANDED_TO_RIDER', 'DELIVERED', 'CANCELLED']);
export type PodOrderState = z.infer<typeof PodOrderStateSchema>;

/** 'pod_purchase' now lives in CoinEntryKindSchema; these aliases are kept for Phase 1 callers. */
export const ExtendedCoinEntryKindSchema = CoinEntryKindSchema;
export type ExtendedCoinEntryKind = z.infer<typeof ExtendedCoinEntryKindSchema>;

export type WalletSource = 'POOL' | 'ESSENTIALS';
export function deriveWalletSource(kind: ExtendedCoinEntryKind): WalletSource {
  return kind === 'pod_purchase' ? 'ESSENTIALS' : 'POOL';
}

/** ---- State-machine helpers ---- */
/** Cancellable only before PICKING; never after PACKED. */
export const ALLOWED_POD_CANCELLATION_STATES = ['QUOTED', 'PAID'] as const satisfies readonly PodOrderState[];
/** A pod order may attach to a pool only while the pool is OPEN or PAYING (never LOCKED or later). */
export const ATTACHABLE_POOL_STATES = ['OPEN', 'PAYING'] as const satisfies readonly z.infer<typeof PoolStateSchema>[];

/** ---- Entities ---- */
const Id = z.string().min(1);
const Qty = z.number().int().positive();

export const PodSchema = z.object({
  id: Id, name: z.string().min(1), gate: z.string().min(1), shop_name: z.string().min(1),
  status: PodStatusSchema, shelf_fee_paise: PaiseSchema, pick_fee_paise: PaiseSchema,
});
export type Pod = z.infer<typeof PodSchema>;

export const PodSkuSchema = z.object({
  id: Id, name: z.string().min(1), category: z.string().min(1),
  price_paise: PaiseSchema, earn_coins: z.boolean(), student_tag: z.string().nullable(), avg_daily_demand: z.number().int().positive(),
});
export type PodSku = z.infer<typeof PodSkuSchema>;

export const PodStockMoveSchema = z.object({
  id: Id, pod_id: Id, sku_id: Id, qty: z.number().int(), // signed: PICK is negative
  kind: PodStockMoveKindSchema, ref_key: z.string().min(1), created_at: IsoUtcSchema,
});
export type PodStockMove = z.infer<typeof PodStockMoveSchema>;

export const PodOrderSchema = z.object({
  id: Id, user_id: Id, pod_id: Id, pool_id: Id.nullable(), total_paise: PaiseSchema,
  state: PodOrderStateSchema, pickup_code_hash: z.string().nullable(), created_at: IsoUtcSchema,
  picking_at: IsoUtcSchema.optional(), packed_at: IsoUtcSchema.optional(),
  delivered_at: IsoUtcSchema.optional(), cancelled_at: IsoUtcSchema.optional(),
});
export type PodOrder = z.infer<typeof PodOrderSchema>;

export const PodOrderItemSchema = z.object({ order_id: Id, sku_id: Id, qty: Qty, price_paise: PaiseSchema });
export type PodOrderItem = z.infer<typeof PodOrderItemSchema>;

export const PodAuditSchema = z.object({
  id: Id, pod_id: Id,
  counted_json: z.string(), expected_json: z.string(), // JSON text: { [skuId]: qty }
  variance_pct: z.number().nonnegative(), flagged: z.boolean(), created_at: IsoUtcSchema,
});
export type PodAudit = z.infer<typeof PodAuditSchema>;

/** ---- Request bodies ---- */
const QtyLine = z.object({ sku_id: Id, qty: Qty });

export const PodOrderCreateBodySchema = z.object({
  pod_id: Id, items: z.array(QtyLine).min(1).max(30), pool_id: Id.nullable().optional(),
}).strict();
export type PodOrderCreateBody = z.infer<typeof PodOrderCreateBodySchema>;

export const ScanBodySchema = z.object({ order_id: Id, pickup_code: z.string().min(4).max(12) }).strict();
export type ScanBody = z.infer<typeof ScanBodySchema>;

export const ReceiveStockBodySchema = z.object({ pod_id: Id, items: z.array(QtyLine).min(1).max(100) }).strict();
export type ReceiveStockBody = z.infer<typeof ReceiveStockBodySchema>;

export const AuditBodySchema = z.object({
  pod_id: Id, counted: z.array(z.object({ sku_id: Id, qty: z.number().int().nonnegative() })).min(1),
}).strict();
export type AuditBody = z.infer<typeof AuditBodySchema>;

export const AttachPoolBodySchema = z.object({ pool_id: Id }).strict();
export type AttachPoolBody = z.infer<typeof AttachPoolBodySchema>;

/** ---- AI assistant intent (meal | essentials) ---- */
export const AssistantIntentSchema = z.object({
  kind: z.enum(['MEAL', 'ESSENTIALS']),
  maxPrice: PaiseSchema.nullable(),
  diet: z.enum(['VEG', 'NON_VEG', 'ANY']).nullable(),
  craving: z.string().trim().max(160).nullable(),
  deliverBy: IsoUtcSchema.nullable(),
  items: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  category: z.string().trim().min(1).max(60).optional(),
}).strict();
export type AssistantIntent = z.infer<typeof AssistantIntentSchema>;
