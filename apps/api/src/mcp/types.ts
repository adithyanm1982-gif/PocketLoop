export type SwiggyServer = 'food' | 'dineout';

export interface SwiggyGateway {
  call(
    userId: string,
    server: SwiggyServer,
    tool: string,
    args: Record<string, unknown>,
    correlationId?: string,
  ): Promise<unknown>;
}

export interface SwiggyErrorOptions {
  code?: string;
  status?: number;
  retryAfterSec?: number;
  cause?: unknown;
}

/** Error raised for any Swiggy MCP failure; keeps code/status/retryAfterSec for callers and retry logic. */
export class SwiggyError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryAfterSec?: number;

  constructor(message: string, opts: SwiggyErrorOptions = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'SwiggyError';
    this.code = opts.code ?? 'SWIGGY_ERROR';
    this.status = opts.status;
    this.retryAfterSec = opts.retryAfterSec;
  }
}

/** Tools an LLM agent may call. place_food_order and book_table are deliberately absent. */
export const LLM_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'get_addresses',
  'search_restaurants',
  'search_menu',
  'get_restaurant_menu',
  'update_food_cart',
  'get_food_cart',
  'fetch_food_coupons',
  'apply_food_coupon',
  'search_restaurants_dineout',
  'get_restaurant_details',
  'get_available_slots',
]);

/** Money-moving tools: gated by env flags and NEVER auto-retried. */
export const SIDE_EFFECT_TOOLS: ReadonlySet<string> = new Set(['place_food_order', 'book_table']);

export type ToolCallStatus = 'ok' | 'error' | 'blocked';

export type AvailableTools = Record<SwiggyServer, string[]>;

/** What the managed gateway needs from a concrete (mock or live) implementation. */
export interface InnerGateway extends SwiggyGateway {
  init?(): Promise<void>;
  close?(): Promise<void>;
  availableTools(): AvailableTools;
}

export interface RecordedCall {
  id: string;
  correlationId: string;
  server: SwiggyServer;
  tool: string;
  status: ToolCallStatus;
  ms: number;
  createdAt: string;
  redactedArgs: Record<string, unknown>;
}
