import { z } from 'zod';

/** ---- Enums ---- */
export const PoolStateSchema = z.enum(['OPEN', 'PAYING', 'LOCKED', 'OUT_FOR_DELIVERY', 'ARRIVED', 'CLOSED', 'UNFILLED']);
export type PoolState = z.infer<typeof PoolStateSchema>;

export const MemberStateSchema = z.enum(['JOINED', 'AWAITING_PAYMENT', 'PAID', 'DELIVERED', 'CANCELLED', 'SOLO_OFFERED']);
export type MemberState = z.infer<typeof MemberStateSchema>;

export const FallbackOptionSchema = z.enum(['SOLO', 'CANCEL']);
export type FallbackOption = z.infer<typeof FallbackOptionSchema>;

export const CoinEntryKindSchema = z.enum(['DROP', 'LATE', 'RESERVED', 'USED', 'RELEASED', 'REVERSAL', 'pod_purchase']);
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

export const ConversationalIntentSchema = z.enum([
  'FOOD_SEARCH',
  'BUDGET_QUERY',
  'BUDGET_UPDATE',
  'POOL_CREATE',
  'POOL_STATUS',
  'POOL_CANCEL',
  'COIN_BALANCE',
  'COIN_REDEEM',
  'DINEOUT_SEARCH',
  'DINEOUT_BOOKING',
  'GENERAL_CHAT',
  'CLARIFICATION',
  'COMPARE_RESULTS',
  'SELECT_ITEM',
  'OPEN_POOL_PANEL',
]);
export type ConversationalIntent = z.infer<typeof ConversationalIntentSchema>;

export const ConversationalEntityKeySchema = z.enum([
  'foodQuery',
  'maxPricePaise',
  'budgetAmountPaise',
  'restaurantQuery',
  'restaurantId',
  'poolId',
  'fallback',
  'coinAmount',
  'bookingId',
  'crewId',
  'date',
  'time',
  'guestCount',
]);
export type ConversationalEntityKey = z.infer<typeof ConversationalEntityKeySchema>;

export const ConversationalEntitiesSchema = z.object({
  foodQuery: z.string().trim().min(1).max(160).nullable(),
  diet: z.enum(['VEG', 'NON_VEG', 'ANY']).nullable(),
  maxPricePaise: PaiseSchema.positive().nullable(),
  budgetAmountPaise: PaiseSchema.positive().nullable(),
  restaurantQuery: z.string().trim().min(1).max(120).nullable(),
  restaurantId: z.string().trim().min(1).max(64).nullable(),
  poolId: z.string().trim().min(1).max(64).nullable(),
  fallback: FallbackOptionSchema.nullable(),
  coinAmount: z.number().int().min(1).max(1_000_000).nullable(),
  bookingId: z.string().trim().min(1).max(64).nullable(),
  crewId: z.string().trim().min(1).max(64).nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  guestCount: z.number().int().min(1).max(20).nullable(),
}).strict();
export type ConversationalEntities = z.infer<typeof ConversationalEntitiesSchema>;

const ConversationalIntentResponseBaseSchema = z.object({
  intent: ConversationalIntentSchema,
  entities: ConversationalEntitiesSchema,
  missingInformation: z.array(ConversationalEntityKeySchema).max(13),
  clarificationQuestion: z.string().trim().min(1).max(200).nullable(),
  response: z.string().trim().min(1).max(300),
  confidence: z.number().min(0).max(1).nullable(),
  requiresConfirmation: z.boolean(),
}).strict();

function validateConversationalIntent(
  value: {
    intent: ConversationalIntent;
    entities: ConversationalEntities;
    missingInformation: ConversationalEntityKey[];
    clarificationQuestion: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  const missing = new Set(value.missingInformation);
  const requireEntity = (present: boolean, key: ConversationalEntityKey) => {
    if (!present && !missing.has(key)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['missingInformation'], message: `${key} must be listed when absent` });
    }
  };
  const requireRestaurant = () => {
    if (!value.entities.restaurantId && !value.entities.restaurantQuery && !missing.has('restaurantId') && !missing.has('restaurantQuery')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['missingInformation'], message: 'A restaurant must be provided or listed as missing' });
    }
  };

  if (value.intent === 'FOOD_SEARCH') requireEntity(Boolean(value.entities.foodQuery), 'foodQuery');
  if (value.intent === 'BUDGET_UPDATE') requireEntity(value.entities.budgetAmountPaise !== null, 'budgetAmountPaise');
  if (value.intent === 'POOL_CREATE') {
    requireEntity(Boolean(value.entities.foodQuery), 'foodQuery');
    requireEntity(value.entities.fallback !== null, 'fallback');
  }
  if (value.intent === 'COIN_REDEEM') {
    requireEntity(value.entities.coinAmount !== null, 'coinAmount');
    requireEntity(value.entities.crewId !== null, 'crewId');
    requireRestaurant();
    requireEntity(value.entities.date !== null, 'date');
    requireEntity(value.entities.time !== null, 'time');
    requireEntity(value.entities.guestCount !== null, 'guestCount');
  }
  if (value.intent === 'DINEOUT_BOOKING') {
    requireRestaurant();
    requireEntity(value.entities.date !== null, 'date');
    requireEntity(value.entities.time !== null, 'time');
    requireEntity(value.entities.guestCount !== null, 'guestCount');
    requireEntity(value.entities.crewId !== null, 'crewId');
  }
  if ((value.intent === 'CLARIFICATION' || missing.size > 0) && !value.clarificationQuestion) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['clarificationQuestion'], message: 'A clarification question is required' });
  }
}

export const ConversationalIntentResponseSchema = ConversationalIntentResponseBaseSchema.superRefine(validateConversationalIntent);
export const ConversationalIntentModelOutputSchema = ConversationalIntentResponseBaseSchema
  .omit({ requiresConfirmation: true })
  .superRefine(validateConversationalIntent);
export type ConversationalIntentResponse = z.infer<typeof ConversationalIntentResponseSchema>;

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

export const ConversationSectionSchema = z.enum(['SWIGGY', 'LIVE_POOL', 'GATE_DROP', 'POCKET', 'DINEOUT']);
export type ConversationSection = z.infer<typeof ConversationSectionSchema>;

export const ConversationContextSchema = z.object({
  currentSection: ConversationSectionSchema.optional(),
  previousIntent: ConversationalIntentSchema.optional(),
  diet: z.enum(['VEG', 'NON_VEG', 'ANY']).optional(),
  maxPricePaise: PaiseSchema.optional(),
  restaurantId: z.string().optional(),
  selectedRestaurantName: z.string().optional(),
  selectedOptionId: z.string().optional(),
  previousOptions: z.array(z.object({
    menuItemId: z.string(),
    name: z.string().optional(),
    restaurantId: z.string(),
    restaurantName: z.string().optional(),
    pricePaise: PaiseSchema.optional(),
  }).passthrough()).optional(),
  previousRestaurants: z.array(z.any()).optional(),
  optionCount: z.number().int().nonnegative().optional(),
  uiState: z.enum(['IDLE', 'RESULTS_SHOWN', 'JOIN_SHEET_OPEN']).optional(),
  recentTurns: z.array(z.object({
    role: z.string(),
    text: z.string(),
  })).optional(),
}).passthrough();
export type ConversationContext = z.infer<typeof ConversationContextSchema>;

