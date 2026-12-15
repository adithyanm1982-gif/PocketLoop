import { z } from 'zod';

/** ---- Enums ---- */
export const PoolStateSchema = z.enum(['OPEN', 'PAYING', 'LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED', 'CLOSED', 'UNFILLED']);
export type PoolState = z.infer<typeof PoolStateSchema>;

export const MemberStateSchema = z.enum(['JOINED', 'AWAITING_PAYMENT', 'PAID', 'DELIVERED', 'CANCELLED', 'SOLO_OFFERED']);
export type MemberState = z.infer<typeof MemberStateSchema>;

export const FallbackOptionSchema = z.enum(['SOLO', 'CANCEL']);
export type FallbackOption = z.infer<typeof FallbackOptionSchema>;

export const CoinEntryKindSchema = z.enum(['DROP', 'LATE', 'RESERVED', 'USED', 'RELEASED', 'REVERSAL']);
export type CoinEntryKind = z.infer<typeof CoinEntryKindSchema>;

export const RedemptionStateSchema = z.enum(['RESERVED', 'USED', 'RELEASED']);
export type RedemptionState = z.infer<typeof RedemptionStateSchema>;

/** ---- Money: integer paise only, never floats ---- */
export const PaiseSchema = z.number().int('Money must be integer paise').nonnegative();
export type Paise = z.infer<typeof PaiseSchema>;
export const SignedPaiseSchema = z.number().int('Money must be integer paise');

/** UTC ISO-8601 timestamp, e.g. 2026-12-14T10:00:00.000Z */
export const IsoUtcSchema = z.string().datetime();

/** ---- Domain objects ---- */
export const CartItemSchema = z.object({
  itemId: z.string().min(1),
  name: z.string().min(1),
  quantity: z.number().int().positive(),
  pricePaise: PaiseSchema,
});
export type CartItem = z.infer<typeof CartItemSchema>;

export const UserSchema = z.object({
  id: z.string(),
  swiggyRefHash: z.string(),
  verifiedAt: IsoUtcSchema.nullable(),
  hostelBlock: z.string().nullable(),
  gate: z.string().nullable(),
  poolConsent: z.boolean(),
  crewConsent: z.boolean(),
});
export type User = z.infer<typeof UserSchema>;

export const PoolSchema = z.object({
  id: z.string(),
  key: z.string(),
  restaurantId: z.string(),
  state: PoolStateSchema,
  openedAt: IsoUtcSchema,
  deadline: IsoUtcSchema,
  payDeadline: IsoUtcSchema.nullable(),
  promisedAt: IsoUtcSchema.nullable(),
  arrivedAt: IsoUtcSchema.nullable(),
});
export type Pool = z.infer<typeof PoolSchema>;

export const MemberSchema = z.object({
  id: z.string(),
  poolId: z.string(),
  userId: z.string(),
  items: z.array(CartItemSchema).min(1),
  quotedPaise: PaiseSchema,
  fallback: FallbackOptionSchema,
  state: MemberStateSchema,
  pickupCodeHash: z.string().nullable(),
});
export type Member = z.infer<typeof MemberSchema>;

export const CoinEntrySchema = z.object({
  id: z.string(),
  userId: z.string(),
  amount: z.number().int(), // signed
  kind: CoinEntryKindSchema,
  refKey: z.string(),
  expiresAt: IsoUtcSchema.nullable(),
  createdAt: IsoUtcSchema,
});
export type CoinEntry = z.infer<typeof CoinEntrySchema>;

/** ---- API DTOs ---- */
export const HealthResponseSchema = z.object({ ok: z.literal(true), mode: z.string() });
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const SetBudgetRequestSchema = z.object({ amountPaise: PaiseSchema });
export type SetBudgetRequest = z.infer<typeof SetBudgetRequestSchema>;

export const JoinPoolRequestSchema = z.object({
  restaurantId: z.string().min(1),
  items: z.array(CartItemSchema).min(1),
  fallback: FallbackOptionSchema,
});
export type JoinPoolRequest = z.infer<typeof JoinPoolRequestSchema>;

export const JoinPoolResponseSchema = z.object({
  poolId: z.string(),
  memberId: z.string(),
  poolState: PoolStateSchema,
  memberState: MemberStateSchema,
  quotedPaise: PaiseSchema,
  deadline: IsoUtcSchema,
});
export type JoinPoolResponse = z.infer<typeof JoinPoolResponseSchema>;

export const PoolStatusResponseSchema = z.object({
  pool: PoolSchema,
  memberCount: z.number().int().nonnegative(),
  members: z.array(MemberSchema.pick({ id: true, state: true, quotedPaise: true })),
});
export type PoolStatusResponse = z.infer<typeof PoolStatusResponseSchema>;

export const WalletResponseSchema = z.object({
  balance: z.number().int().nonnegative(),
  entries: z.array(CoinEntrySchema),
});
export type WalletResponse = z.infer<typeof WalletResponseSchema>;

export const CreateCrewRequestSchema = z.object({ name: z.string().min(1).max(60) });
export type CreateCrewRequest = z.infer<typeof CreateCrewRequestSchema>;

export const ApiErrorSchema = z.object({ error: z.string(), code: z.string().optional() });
export type ApiError = z.infer<typeof ApiErrorSchema>;
