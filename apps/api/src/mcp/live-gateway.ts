import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readToolData } from './parser';
import type { TokenProvider } from './token-store';
import { LLM_ALLOWED_TOOLS, SIDE_EFFECT_TOOLS, SwiggyError, type AvailableTools, type InnerGateway, type SwiggyServer } from './types';

export interface LiveGatewayOptions {
  foodUrl: string;
  dineoutUrl: string;
  tokenProvider: TokenProvider;
  /** Users with stored tokens for a server; used for the startup tools/list probe. */
  probeUserIds?: (server: SwiggyServer) => Promise<string[]>;
  maxRetries?: number; // default 3
  baseDelayMs?: number; // default 250
  maxDelayMs?: number; // default 5000
  callTimeoutMs?: number; // default 10000
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

interface Session { client: Client; transport: StreamableHTTPClientTransport }
/** Cached session plus the bearer token it was opened with, so a refreshed/revoked token is never ignored. */
interface Entry { token: string; p: Promise<Session> }

const MAX_RETRY_AFTER_SEC = 30;
const TRANSIENT_STATUS = new Set([429, 502, 503, 504]);
const TRANSIENT_CODES = new Set(['RATE_LIMITED', 'TRANSIENT', 'TIMEOUT', 'UNAVAILABLE', 'NETWORK']);
const NETWORK_RE = /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|fetch failed|socket hang up|terminated|network/i;

/** Only read/cart tools may be auto-retried. Anything unknown or money-moving gets exactly one attempt. */
const SAFE_READ_RE = /^(get|search|fetch|list|track|check)_/;
function isSafeToRetry(tool: string): boolean {
  return !SIDE_EFFECT_TOOLS.has(tool) && (LLM_ALLOWED_TOOLS.has(tool) || SAFE_READ_RE.test(tool));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function parseRetryAfter(h: string | null): number | undefined {
  if (!h) return undefined;
  const n = Number(h);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const t = Date.parse(h);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.ceil((t - Date.now()) / 1000));
}

/** fetch wrapper that surfaces HTTP 429 + Retry-After as a SwiggyError. */
const rateLimitAwareFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (res.status === 429) {
    throw new SwiggyError('Swiggy rate limit hit', {
      code: 'RATE_LIMITED', status: 429, retryAfterSec: parseRetryAfter(res.headers.get('retry-after')),
    });
  }
  return res;
};

/** Turn any thrown value from the SDK/transport into a SwiggyError. */
function classify(e: unknown): SwiggyError {
  if (e instanceof SwiggyError) return e;
  const err = e as { code?: unknown; message?: string; name?: string } | undefined;
  const message = err?.message ?? 'Swiggy call failed';
  const c = err?.code;
  if (typeof c === 'number' && c >= 100 && c < 600) {
    return new SwiggyError(message, { code: c === 401 ? 'AUTH_REQUIRED' : `HTTP_${c}`, status: c, cause: e });
  }
  if (c === -32001 || /timed out|timeout/i.test(message)) return new SwiggyError(message, { code: 'TIMEOUT', cause: e });
  if (NETWORK_RE.test(message) || NETWORK_RE.test(String(c ?? ''))) return new SwiggyError(message, { code: 'NETWORK', cause: e });
  return new SwiggyError(message, { code: typeof c === 'string' ? c : 'MCP_ERROR', cause: e });
}

function isTransient(e: SwiggyError): boolean {
  return (e.status !== undefined && TRANSIENT_STATUS.has(e.status)) || TRANSIENT_CODES.has(e.code);
}

export class LiveSwiggyGateway implements InnerGateway {
  private readonly sessions = new Map<string, Entry>();
  private readonly tools = new Map<SwiggyServer, Set<string>>();
  private readonly o: Required<Omit<LiveGatewayOptions, 'probeUserIds' | 'log'>> & Pick<LiveGatewayOptions, 'probeUserIds' | 'log'>;

  constructor(opts: LiveGatewayOptions) {
    this.o = { maxRetries: 3, baseDelayMs: 250, maxDelayMs: 5000, callTimeoutMs: 10_000, ...opts };
  }

  availableTools(): AvailableTools {
    return { food: [...(this.tools.get('food') ?? [])], dineout: [...(this.tools.get('dineout') ?? [])] };
  }

  /** Has tools/list been seen for this server yet? Until then tools are assumed available. */
  isProbed(server: SwiggyServer): boolean {
    return this.tools.has(server);
  }

  /** Startup probe: open a session with any stored token and record tools/list per server. */
  async init(): Promise<void> {
    for (const server of ['food', 'dineout'] as const) {
      try {
        const users = (await this.o.probeUserIds?.(server)) ?? [];
        const userId = users[0];
        if (!userId) {
          this.o.log?.('tools/list probe skipped: no stored token', { server });
          continue;
        }
        await this.acquire(userId, server);
      } catch (e) {
        this.o.log?.('tools/list probe failed', { server, code: classify(e).code });
      }
    }
  }

  async close(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(all.map(async (e) => (await e.p).client.close()));
  }

  async call(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (this.isProbed(server) && !this.tools.get(server)!.has(tool)) {
      throw new SwiggyError(`Tool ${tool} is not offered by Swiggy ${server}`, { code: 'TOOL_UNAVAILABLE', status: 501 });
    }
    // Money-moving (and any unknown) tools get exactly one attempt: a retry could double-charge or double-book.
    const retryable = isSafeToRetry(tool);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once(userId, server, tool, args);
      } catch (e) {
        const err = classify(e);
        if (!retryable || !isTransient(err) || attempt >= this.o.maxRetries) throw err;
        const delay =
          err.retryAfterSec !== undefined
            ? Math.min(err.retryAfterSec, MAX_RETRY_AFTER_SEC) * 1000
            : Math.min(this.o.baseDelayMs * 2 ** attempt, this.o.maxDelayMs) * (0.5 + Math.random() / 2);
        this.o.log?.('retrying Swiggy call', { server, tool, attempt: attempt + 1, delayMs: Math.round(delay), code: err.code });
        await sleep(delay);
      }
    }
  }

  private async once(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const key = `${userId}:${server}`;
    let entry: Entry | undefined;
    let raw: unknown;
    try {
      const a = await this.acquire(userId, server);
      entry = a.entry;
      raw = await a.session.client.callTool({ name: tool, arguments: args }, undefined, { timeout: this.o.callTimeoutMs });
    } catch (e) {
      // Transport/session-level failure: drop THIS session (never a newer one) so the next attempt reconnects.
      if (entry) this.dropEntry(key, entry);
      throw classify(e);
    }
    return readToolData(raw); // tool-level errors keep the session
  }

  /**
   * One session per (userId, server); concurrent callers share the same handshake.
   * The token is re-validated on every call (expiry, sign-out/account deletion, refresh), and a changed
   * token replaces the cached session so a stale bearer is never reused.
   */
  private async acquire(userId: string, server: SwiggyServer): Promise<{ entry: Entry; session: Session }> {
    const token = await this.o.tokenProvider(userId, server);
    if (!token) {
      this.dropKey(`${userId}:${server}`);
      throw new SwiggyError('No Swiggy token for this user', { code: 'AUTH_REQUIRED', status: 401 });
    }
    const key = `${userId}:${server}`;
    let entry = this.sessions.get(key);
    if (entry && entry.token !== token) {
      this.dropEntry(key, entry);
      entry = undefined;
    }
    if (!entry) {
      const created: Entry = { token, p: this.connect(server, token) };
      this.sessions.set(key, created);
      created.p.catch(() => { if (this.sessions.get(key) === created) this.sessions.delete(key); });
      entry = created;
    }
    return { entry, session: await entry.p };
  }

  private dropKey(key: string): void {
    const e = this.sessions.get(key);
    if (e) this.dropEntry(key, e);
  }

  private dropEntry(key: string, entry: Entry): void {
    if (this.sessions.get(key) === entry) this.sessions.delete(key);
    entry.p.then((s) => s.client.close()).catch(() => undefined);
  }

  private async connect(server: SwiggyServer, token: string): Promise<Session> {
    const url = server === 'food' ? this.o.foodUrl : this.o.dineoutUrl;
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: rateLimitAwareFetch,
    });
    const client = new Client({ name: 'pocketloop', version: '0.1.0' });
    try {
      await client.connect(transport, { timeout: this.o.callTimeoutMs });
      // tools/list may be paginated; a missing page would wrongly disable real tools.
      const names = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        for (const t of page.tools) names.add(t.name);
        cursor = page.nextCursor;
      } while (cursor);
      this.tools.set(server, names);
    } catch (e) {
      await client.close().catch(() => undefined); // do not leak a half-open transport
      throw e;
    }
    return { client, transport };
  }
}
