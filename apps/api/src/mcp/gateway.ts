import { randomUUID } from 'node:crypto';
import { nowIso } from '@pocketloop/shared';
import type { Queryable } from '../db/client';
import { mcpDineoutUrl, mcpFoodUrl } from '../config';
import { LiveSwiggyGateway } from './live-gateway';
import { MockSwiggyGateway } from './mock-gateway';
import { redactArgs } from './redact';
import { createDbTokenProvider } from './token-store';
import {
  LLM_ALLOWED_TOOLS, SwiggyError,
  type AvailableTools, type InnerGateway, type RecordedCall, type SwiggyGateway, type SwiggyServer, type ToolCallStatus,
} from './types';

export const RING_SIZE = 100;

export interface GatewayStatus {
  mode: string;
  availableTools: AvailableTools;
  flags: { allowRealOrders: boolean; allowRealBookings: boolean };
}

export interface ManagedSwiggyGateway extends SwiggyGateway {
  readonly mode: string;
  init(): Promise<void>;
  close(): Promise<void>;
  /** Same as call() but only for tools in LLM_ALLOWED_TOOLS. Agents must use this. */
  callAsLlm(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown>, correlationId?: string): Promise<unknown>;
  recentCalls(limit?: number): RecordedCall[];
  status(): GatewayStatus;
}

/** Fixed-size buffer; newest entries replace the oldest. */
export class RingBuffer<T> {
  private items: T[] = [];
  constructor(private readonly size: number) {}
  push(v: T): void {
    this.items.push(v);
    if (this.items.length > this.size) this.items.shift();
  }
  /** Newest first. */
  list(limit = this.size): T[] {
    if (limit <= 0) return [];
    return this.items.slice(-limit).reverse();
  }
}

const flags = () => ({
  allowRealOrders: process.env.ALLOW_REAL_ORDERS === 'true',
  allowRealBookings: process.env.ALLOW_REAL_BOOKINGS === 'true',
});

class ManagedGateway implements ManagedSwiggyGateway {
  private readonly ring = new RingBuffer<RecordedCall>(RING_SIZE);

  constructor(
    readonly mode: string,
    private readonly inner: InnerGateway,
    private readonly db: Queryable | null,
    private readonly log: (msg: string) => void = () => undefined,
  ) {}

  init() { return this.inner.init?.() ?? Promise.resolve(); }
  close() { return this.inner.close?.() ?? Promise.resolve(); }
  recentCalls(limit = RING_SIZE) { return this.ring.list(Math.min(limit, RING_SIZE)); }
  status(): GatewayStatus { return { mode: this.mode, availableTools: this.inner.availableTools(), flags: flags() }; }

  callAsLlm(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown>, correlationId?: string) {
    if (!LLM_ALLOWED_TOOLS.has(tool)) {
      return this.record(server, tool, args, correlationId, 'blocked', 0).then(() => {
        throw new SwiggyError(`Tool ${tool} is not allowed for the agent`, { code: 'TOOL_NOT_ALLOWED', status: 403 });
      });
    }
    return this.call(userId, server, tool, args, correlationId);
  }

  async call(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown> = {}, correlationId?: string): Promise<unknown> {
    const f = flags();
    // Hard safety gate: money-moving tools are refused unless explicitly enabled, in every mode.
    if (tool === 'place_food_order' && !f.allowRealOrders) {
      await this.record(server, tool, args, correlationId, 'blocked', 0);
      throw new SwiggyError('place_food_order is disabled (ALLOW_REAL_ORDERS is not true)', { code: 'ORDER_BLOCKED', status: 403 });
    }
    if (tool === 'book_table' && !f.allowRealBookings) {
      await this.record(server, tool, args, correlationId, 'blocked', 0);
      throw new SwiggyError('book_table is disabled (ALLOW_REAL_BOOKINGS is not true)', { code: 'BOOKING_BLOCKED', status: 403 });
    }

    const start = performance.now();
    try {
      const out = await this.inner.call(userId, server, tool, args, correlationId);
      await this.record(server, tool, args, correlationId, 'ok', performance.now() - start);
      return out;
    } catch (e) {
      await this.record(server, tool, args, correlationId, 'error', performance.now() - start);
      throw e;
    }
  }

  /** Writes the ring-buffer entry and the privacy-safe tool_log row. Never throws. */
  private async record(
    server: SwiggyServer, tool: string, args: Record<string, unknown>, correlationId: string | undefined,
    status: ToolCallStatus, ms: number,
  ): Promise<void> {
    const entry: RecordedCall = {
      id: randomUUID(),
      correlationId: correlationId ?? randomUUID(),
      server, tool, status,
      ms: Math.round(ms),
      createdAt: nowIso(),
      redactedArgs: redactArgs(args),
    };
    this.ring.push(entry);
    if (!this.db) return;
    try {
      await this.db.run(
        'INSERT INTO tool_log (id, correlation_id, server, tool, status, ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entry.id, entry.correlationId, server, tool, status, entry.ms, entry.createdAt],
      );
    } catch {
      this.log('tool_log insert failed');
    }
  }
}

export interface CreateGatewayOptions {
  db?: Queryable | null;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/** SWIGGY_MODE=mock -> MockSwiggyGateway; staging|live -> LiveSwiggyGateway. Always wrapped with guards, timing and logging. */
export function createSwiggyGateway(opts: CreateGatewayOptions = {}): ManagedSwiggyGateway {
  const mode = process.env.SWIGGY_MODE ?? 'mock';
  const db = opts.db ?? null;
  let inner: InnerGateway;

  if (mode === 'mock') {
    inner = new MockSwiggyGateway();
  } else if (mode === 'staging' || mode === 'live') {
    if (!db) throw new SwiggyError('A database is required for staging/live mode (token store)', { code: 'CONFIG' });
    inner = new LiveSwiggyGateway({
      foodUrl: mcpFoodUrl(),
      dineoutUrl: mcpDineoutUrl(),
      tokenProvider: createDbTokenProvider(db),
      probeUserIds: async (server) =>
        (await db.query<{ user_id: string }>("SELECT user_id FROM tokens WHERE server_scope IN (?, 'swiggy') AND expires_at > ? LIMIT 1", [server, nowIso()])).map((r) => r.user_id),
      log: opts.log,
    });
  } else {
    throw new SwiggyError(`Unknown SWIGGY_MODE "${mode}" (use mock, staging or live)`, { code: 'CONFIG' });
  }
  return new ManagedGateway(mode, inner, db, opts.log);
}
