/** Response shapes of the PocketLoop API used by the web app (mirrors apps/api DTOs). */
import type { CoinEntryKind, FallbackOption, JoinPoolResponse, MemberState, PoolState } from '@pocketloop/shared';
export interface MeDto {
  id: string;
  verified: boolean;
  verifiedAt: string | null;
  hostelBlock: string | null;
  gate: string | null;
  poolConsent: boolean;
  crewConsent: boolean;
}

export interface BudgetDto {
  weekStart: string; // IST Monday, YYYY-MM-DD
  amountPaise: number;
  spentPaise: number;
  remainingPaise: number;
  suggestedMealCapPaise: number;
  hasBudget: boolean;
  foodSpentPaise?: number;
  essentialsSpentPaise?: number;
  byCategory?: { food: number; essentials: number };
  overBudget?: boolean;
}

export interface ToolsStatus {
  mode: string;
  availableTools: Record<string, string[]>;
  flags: { allowRealOrders: boolean; allowRealBookings: boolean };
  /** AI engine diagnostics (sanitized server-side; never contains an API key). */
  llmProvider?: 'gemini' | 'openai-compatible' | 'rule-based';
  llmModel?: string | null;
  llmEndpoint?: 'developer-api' | null;
  lastLlmStatus?: 'none' | 'live' | 'fallback' | 'disabled';
  lastLlmError?: string | null;
  lastLlmAt?: string | null;
  interpretationStatus?: 'none' | 'live' | 'fallback' | 'disabled';
  interpretationError?: string | null;
  interpretationAt?: string | null;
  planningStatus?: 'none' | 'live' | 'fallback' | 'disabled';
  planningError?: string | null;
  planningAt?: string | null;
  /** Swiggy MCP diagnostics. */
  swiggyMode?: 'mock' | 'staging' | 'live';
  mcpConnected?: boolean;
  mcpEndpoints?: { food: string; dineout: string } | null;
}

export interface ToolLog {
  id: string;
  correlationId: string;
  server: 'food' | 'dineout';
  tool: string;
  durationMs: number;
  status: 'ok' | 'error' | 'blocked';
  redactedArgs: Record<string, unknown>;
  createdAt: string;
}

/* ---------- Phase 4: POST /agent/search ---------- */
export type Diet = 'VEG' | 'NON_VEG' | 'ANY';

export interface AgentSearchRequest {
  prompt: string;
  maxPricePaise?: number;
  diet?: Diet;
  /** 24h "HH:mm" (IST). */
  deliverBy?: string;
}

export interface ParsedMealIntent {
  maxPricePaise?: number;
  diet?: Diet;
  craving?: string;
  deliverBy?: string;
  needsClarification: boolean;
  clarificationQuestion?: string;
}

export interface OpenPoolInfo {
  id: string;
  memberCount: number;
  deadline: string;
}

export interface AgentOption {
  optionId: string;
  restaurantId: string;
  restaurantName: string;
  menuItemId: string;
  name: string;
  veg: boolean;
  soloTotalPaise: number;
  pooledTotalPaise: number;
  /** Cart already has free delivery (e.g. membership): pooling saves nothing on delivery. */
  freeDeliveryMember: boolean;
  /** COINS_ONLY when freeDeliveryMember, otherwise delivery discount + coins. */
  rewardTier: 'DISCOUNT_AND_COINS' | 'COINS_ONLY';
  /** Integer-paise cart lines: item_total, delivery_fee, platform_fee, taxes, discount, to_pay. */
  pricing: Record<string, number>;
  coinTierSmall: number;
  coinTierLarge: number;
  simulated: true;
  openPool: OpenPoolInfo | null;
}

export type OverBudgetOption = AgentOption & { overByPaise: number };

export type AgentSearchStatus = 'OK' | 'OVER_BUDGET' | 'NO_MATCH' | 'CLARIFICATION_NEEDED';

export interface AgentSearchResponse {
  status: AgentSearchStatus;
  clarificationQuestion?: string;
  parsedIntent: ParsedMealIntent;
  effectiveCapPaise: number | null;
  options: AgentOption[];
  nearestOverBudgetOption: OverBudgetOption | null;
  attribution: { text: string; provider: 'swiggy' };
}

/* ---------- Phase 5–6: pools ---------- */
/** Caller-filtered snapshot: GET /pools/active, GET /pools/:id and every SSE frame. */
export interface PoolSnapshot {
  clusterId?: string;
  poolRestaurants?: Array<{ restaurantId: string; restaurantName: string }>;
  poolId: string;
  restaurantId: string;
  restaurantName: string;
  state: PoolState;
  memberCount: number;
  neededForMin: number;
  /** Seconds to the lock deadline (OPEN) or the payment deadline (PAYING); 0 otherwise. */
  timeLeftSec: number;
  noticeMessage: string | null;
  deadline: string;
  payDeadline: string | null;
  coinPreview: { current: number; small: number; large: number };
  myMemberId: string;
  myMemberState: MemberState;
  myQuotedPaise: number;
  mySoloPaise: number;
  myFallback: FallbackOption;
  myPickupCode: string | null;
  canAddSimulatedPeers: boolean;
  simulated: true;
}

/** Each `data:` frame on GET /pools/:id/events is a full snapshot. */
export type PoolSseEvent = PoolSnapshot;

export type JoinPoolResult = JoinPoolResponse & { simulated: true; snapshot: PoolSnapshot };
export interface PayResult { memberId: string; poolId: string; memberState: 'PAID'; poolState: PoolState; paidPaise: number; simulated: true }
export interface SoloResult { memberId: string; orderId: string; memberState: 'PAID'; totalPaise: number; mode: 'SOLO'; simulated: true }
/** 409 body from /members/:id/pay and /members/:id/solo. */
export interface PriceChange { oldPaise: number; newPaise: number }

/* ---------- Phase 5–6: gate delivery ---------- */
export interface DropDto {
  poolId: string;
  restaurantId: string;
  restaurantName: string;
  poolState: PoolState;
  /** CANCELLED here means the order was marked missing and refunded. */
  memberState: Extract<MemberState, 'PAID' | 'DELIVERED' | 'CANCELLED'>;
  gate: string | null;
  promisedAt: string | null;
  arrivedAt: string | null;
  lateMin: number;
  pickupCode: string | null;
  earnedCoins: number;
  simulated: true;
}
/** GET /drops/active */
export interface ActiveDropResponse { drop: DropDto | null }
/** POST /collect */
export interface CollectRequest { poolId: string; code: string }
export interface CollectResult { poolId: string; memberId: string; memberState: 'DELIVERED'; poolState: PoolState; simulated: true }

/* ---------- Phase 6: GET /wallet ---------- */
export interface WalletEntry {
  id: string;
  /** Signed coin delta. */
  amount: number;
  kind: CoinEntryKind;
  expiresAt: string | null;
  createdAt: string;
}
export interface WalletDto {
  availableCoins: number;
  reservedCoins: number;
  expiringSoonCoins: number;
  /** Newest first. */
  entries: WalletEntry[];
  simulated: true;
  /** Phase 4 extras. */
  sourceSplit: { POOL: number; ESSENTIALS: number };
  expiringSoon: { total: number; within7Days: number; within2Days: number; entries: { coinEntryId: string; coins: number; expiresAt: string; source: 'POOL' | 'ESSENTIALS'; windowDays: number }[] };
  weeklyCap: { used: number; cap: number; remaining: number; label: 'Assumption' };
  expiryNotices: WalletNotice[];
  showWeekendOutingCta: boolean;
}
export interface WalletNotice { id: string; coinEntryId: string; windowDays: number; coinsExpiring: number; expiresAt: string; text: string; createdAt: string }

/* ---------- Phase 7: crews & Dineout ---------- */
export interface CrewDto { id: string; name: string; inviteCode: string }
/** Privacy: `userId` is present only when `isSelf` is true; peers get an anonymized handle ("Member 2", ...). */
export interface CrewMemberDto { userId?: string; handle: string; isSelf: boolean; approvedCoins: number; approvedAt: string | null }
export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'UNCONFIRMED' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
export interface BookingDto {
  id: string; crewId: string; status: BookingStatus; simulated: boolean; swiggyOrderId: string | null;
  slot: { restaurantId: string; restaurantName: string; slotId: string; itemId: string | null; reservationTime: string; guestCount: number; latitude: number; longitude: number; billPaise?: number };
}
export interface RedemptionDto { bookingId?: string; userId?: string; handle: string; isSelf: boolean; coins: number; state: 'RESERVED' | 'RELEASED' | 'USED' }
export interface CrewSummary {
  crew: CrewDto; members: CrewMemberDto[]; totalApprovedCoins: number; usableCoinsForTable: number; tableCap: number;
  bookings: BookingDto[]; redemptions: RedemptionDto[];
}
export interface CrewsResponse { crews: CrewSummary[] }
export interface CrewResponse { crew: CrewDto }
export interface PledgeResponse { crewId: string; approvedCoins: number; approvedAt: string }
export interface DineoutRestaurant { restaurantId: string; name: string; cuisines?: string[]; rating?: number; distanceKm?: number; priceForTwoPaise?: number; details?: unknown }
export interface DineoutSearchResponse { restaurants: DineoutRestaurant[]; count: number; attribution: { text: string; provider: 'dineout' } }
export interface DineoutSlot { slot_id: string; time: string; seatsLeft?: number; quietHour?: boolean; itemId?: string; recommendedQuietHour: boolean; quietHourRationale?: string }
export interface DineoutSlotsResponse { slots: DineoutSlot[]; empty: boolean; weekend?: boolean }
export interface BookResponse { booking: BookingDto; totalCoins: number; redemptions: RedemptionDto[]; message?: string }
export interface BookingChangeResponse { booking: BookingDto; redemptions: RedemptionDto[] }

/* ---------- Phase 6: /admin simulator ---------- */
export interface AdminPoolSummary { poolId: string; state: PoolState; promisedAt: string | null; arrivedAt: string | null; members: { memberId: string; state: MemberState }[]; simulated: true }
export interface AdminPool { poolRestaurants?: Array<{ restaurantId: string; restaurantName: string }>; restaurantCount?: number; id: string; key: string; restaurantId: string; state: PoolState; memberCount: number; deadline: string; members: { memberId: string; state: MemberState }[] }
export interface AdminPoolsResponse { pools: AdminPool[]; nowIso: string; simulated: true }
export interface AdvanceResponse { nowIso: string; simulated: true }
export interface SeedResponse { pool: AdminPoolSummary; students: { userId: string; memberId: string; poolId: string; paid: boolean }[]; paidMemberIds: string[]; neededForMin: number; simulated: true }
