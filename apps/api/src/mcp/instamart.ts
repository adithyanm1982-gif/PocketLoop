import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { assertAssistantActionAllowed } from '../pod/assistant';
import { readToolData } from './parser';

/**
 * Optional, READ-ONLY Instamart MCP helper (canon Section 2, P3).
 *  - Disabled unless SWIGGY_INSTAMART_URL is set AND SWIGGY_MODE is not "mock".
 *  - Tool names are never hardcoded: tools/list is inspected at runtime and classified by name + inputSchema.
 *  - Order / checkout / pay / cart tools are excluded from discovery AND refused at call time. Always, regardless of env.
 *  - Never throws during normal demo flow; the campus pod catalog stays the primary path.
 */

export type InstamartReason = 'DISABLED' | 'MOCK_MODE' | 'NO_SEARCH_TOOL' | 'NOT_SERVICEABLE' | 'UNAVAILABLE' | 'NOT_PROBED';

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null;
}

/** Minimal surface the helper needs; implemented by createInstamartGateway() (real MCP) or by a test double. */
export interface InstamartGateway {
  listTools(userId: string): Promise<McpToolDef[]>;
  callTool(userId: string, name: string, args: Record<string, unknown>): Promise<unknown>;
}

export class InstamartBlockedError extends Error {
  constructor(public readonly tool: string, why: string) {
    super(`Instamart tool "${tool}" is blocked: ${why}`);
    this.name = 'InstamartBlockedError';
  }
}

export interface InstamartConfig { enabled: boolean; mode: string; url: string | null; reason: InstamartReason | null }

/** Reads SWIGGY_INSTAMART_URL / SWIGGY_MODE. Never hardcodes a URL and never throws. */
export function instamartConfig(env: NodeJS.ProcessEnv = process.env): InstamartConfig {
  const mode = (env.SWIGGY_MODE ?? 'mock').trim() || 'mock';
  const url = env.SWIGGY_INSTAMART_URL?.trim() || null;
  if (mode === 'mock') return { enabled: false, mode, url: null, reason: 'MOCK_MODE' };
  if (!url) return { enabled: false, mode, url: null, reason: 'DISABLED' };
  return { enabled: true, mode, url, reason: null };
}

/* ------------------------------------------------------------------ classification (no tool names) */

/** Anything that can mutate state, move money or submit/cancel. Deliberately broad: a false positive only hides a tool. */
const MUTATING_RE = /order|checkout|pay|place|submit|book|cancel|delete|update_address|cart|create|remove|apply|clear|add_to|modify|edit/i;
const READ_VERB_RE = /search|find|browse|catalog|lookup|look_up|query|list|get|fetch|menu|product|item|suggest/i;
const QUERY_PROP_RE = /^(query|q|keyword|keywords|search|search_term|term|text|product|item|name)$/i;
const ADDRESS_PROP_RE = /address|location|pincode|pin_code|postal|zip|area|locality/i;

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const schemaOf = (t: McpToolDef): Obj => (isObj(t.inputSchema) ? t.inputSchema : {});
const propsOf = (t: McpToolDef): Obj => (isObj(schemaOf(t).properties) ? schemaOf(t).properties : {});
const normalise = (s: string) => s.trim().toLowerCase().replace(/[\s.\-:/]+/g, '_');

export function isMutatingTool(t: McpToolDef): boolean {
  if (t.annotations?.destructiveHint === true) return true;
  if (MUTATING_RE.test(t.name) || MUTATING_RE.test(normalise(t.name))) return true;
  try { assertAssistantActionAllowed(t.name); } catch { return true; }
  return false;
}

/** The property a free-text search term should go into, or null if the schema has no string query property. */
export function queryPropOf(t: McpToolDef): string | null {
  const props = propsOf(t);
  const stringProps = Object.keys(props).filter((k) => isObj(props[k]) && (props[k].type === 'string' || props[k].type === undefined));
  return stringProps.find((k) => QUERY_PROP_RE.test(k)) ?? null;
}
const addressPropOf = (t: McpToolDef): string | null => {
  const props = propsOf(t);
  return Object.keys(props).find((k) => isObj(props[k]) && props[k].type === 'string' && ADDRESS_PROP_RE.test(k)) ?? null;
};

export interface DiscoveredInstamartTools { readOnly: McpToolDef[]; search: McpToolDef[]; excluded: string[] }

/** Pure classification of a tools/list result. Read-only = not mutating AND (readOnlyHint OR read-like name). Search = read-only AND has a string query property. */
export function classifyTools(tools: readonly McpToolDef[]): DiscoveredInstamartTools {
  const readOnly: McpToolDef[] = [];
  const excluded: string[] = [];
  for (const t of tools) {
    if (!t || typeof t.name !== 'string' || !t.name) continue;
    if (isMutatingTool(t)) { excluded.push(t.name); continue; }
    if (t.annotations?.readOnlyHint === true || READ_VERB_RE.test(t.name)) readOnly.push(t);
    else excluded.push(t.name); // unknown intent -> fail closed
  }
  return { readOnly, search: readOnly.filter((t) => queryPropOf(t) !== null), excluded };
}

let lastDiscovered: string[] = [];
export const resetInstamartCache = (): void => { lastDiscovered = []; };

/** Calls tools/list (dynamically, every time) and returns only read-only tools. Returns empty (never throws) on failure. */
export async function discoverInstamartReadOnlyTools(
  client: Pick<InstamartGateway, 'listTools'>, userId = 'probe',
): Promise<DiscoveredInstamartTools> {
  try {
    const found = classifyTools(await client.listTools(userId));
    lastDiscovered = found.readOnly.map((t) => t.name);
    return found;
  } catch {
    lastDiscovered = [];
    return { readOnly: [], search: [], excluded: [] };
  }
}

/* ------------------------------------------------------------------ schema validation + guarded call */

const typeOk = (type: unknown, v: unknown): boolean => {
  const types = Array.isArray(type) ? type : type === undefined ? [] : [type];
  if (types.length === 0) return true;
  return types.some((t) =>
    t === 'string' ? typeof v === 'string'
      : t === 'integer' ? Number.isInteger(v)
        : t === 'number' ? typeof v === 'number' && Number.isFinite(v)
          : t === 'boolean' ? typeof v === 'boolean'
            : t === 'array' ? Array.isArray(v)
              : t === 'object' ? isObj(v)
                : t === 'null' ? v === null : true);
};

/** Small JSON-Schema subset check (required, type, enum, additionalProperties:false). Returns error strings; empty = valid. */
export function validateArgs(schema: unknown, args: Record<string, unknown>): string[] {
  const s = isObj(schema) ? schema : {};
  const props = isObj(s.properties) ? s.properties : {};
  const errs: string[] = [];
  for (const r of Array.isArray(s.required) ? s.required : []) if (args[r] === undefined) errs.push(`missing required "${r}"`);
  for (const [k, v] of Object.entries(args)) {
    const p = props[k];
    if (p === undefined) { if (s.additionalProperties === false) errs.push(`unknown property "${k}"`); continue; }
    if (isObj(p) && !typeOk(p.type, v)) errs.push(`"${k}" has wrong type`);
    if (isObj(p) && Array.isArray(p.enum) && !p.enum.includes(v)) errs.push(`"${k}" not in enum`);
  }
  return errs;
}

/**
 * The ONLY way this module calls a tool. Refuses anything mutating/order-like by name, anything the Phase-11 assistant guard
 * forbids, and anything not in the discovered read-only set. Independent of ALLOW_REAL_ORDERS (Instamart ordering is never allowed).
 */
export async function guardedInstamartCall(
  gateway: Pick<InstamartGateway, 'callTool'>, userId: string, tool: McpToolDef, args: Record<string, unknown>, discovered: readonly McpToolDef[],
): Promise<unknown> {
  assertAssistantActionAllowed(tool.name); // throws AssistantActionForbiddenError
  if (isMutatingTool(tool)) throw new InstamartBlockedError(tool.name, 'mutating/order tools are never allowed');
  if (!discovered.some((d) => d.name === tool.name)) throw new InstamartBlockedError(tool.name, 'not in the discovered read-only set');
  return gateway.callTool(userId, tool.name, args);
}

/* ------------------------------------------------------------------ search */

export interface InstamartSearchResult {
  enabled: boolean;
  items: unknown[];
  reason: InstamartReason | null;
  simulated: boolean;
  tool?: string;
}

const off = (reason: InstamartReason): InstamartSearchResult => ({ enabled: false, items: [], reason, simulated: true });

function itemsIn(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (isObj(data)) {
    for (const k of ['items', 'results', 'products', 'data', 'catalog']) {
      const v = data[k];
      if (Array.isArray(v)) return v;
      if (isObj(v)) for (const kk of ['items', 'results', 'products']) if (Array.isArray(v[kk])) return v[kk];
    }
  }
  return [];
}

/** Accepts either an MCP CallToolResult (parsed via readToolData) or an already-plain payload. */
function extractItems(raw: unknown): unknown[] {
  let parsed: unknown;
  try { parsed = readToolData(raw); } catch { /* tool-level error or non-MCP shape */ }
  const fromParsed = itemsIn(parsed);
  return fromParsed.length > 0 ? fromParsed : itemsIn(raw);
}

/** Read-only search. Returns { enabled:false, items:[], simulated:true, reason } on every non-happy path; never throws. */
export async function searchInstamartReadOnly(
  gateway: InstamartGateway | null | undefined,
  opts: { userId: string; query: string; address?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstamartSearchResult> {
  const cfg = instamartConfig(env);
  if (!cfg.enabled) return off(cfg.reason ?? 'DISABLED');
  if (!gateway) return off('DISABLED');
  try {
    const query = String(opts.query ?? '').trim().slice(0, 120);
    if (!query) return off('NOT_SERVICEABLE');
    const { readOnly, search } = await discoverInstamartReadOnlyTools(gateway, opts.userId);
    let sawCandidate = false;
    for (const tool of search) {
      const args: Record<string, unknown> = { [queryPropOf(tool)!]: query };
      const addrProp = addressPropOf(tool);
      if (opts.address && addrProp) args[addrProp] = opts.address;
      if (validateArgs(schemaOf(tool), args).length > 0) continue; // live schema can't be satisfied from our inputs
      sawCandidate = true;
      const items = extractItems(await guardedInstamartCall(gateway, opts.userId, tool, args, readOnly));
      if (items.length > 0) return { enabled: true, items, reason: null, simulated: false, tool: tool.name };
    }
    return off(sawCandidate ? 'NOT_SERVICEABLE' : 'NO_SEARCH_TOOL');
  } catch {
    return off('UNAVAILABLE'); // network/auth/guard failure: degrade quietly, campus pod catalog continues
  }
}

/* ------------------------------------------------------------------ status (GET /pods/instamart/status) */

export interface InstamartStatus {
  enabled: boolean; mode: string; allowRealOrders: false; discoveredTools: string[]; reason: InstamartReason | null; simulated: boolean;
}

/** Config + last discovery result. Never opens a network connection (the route has no user token). */
export function getInstamartStatus(env: NodeJS.ProcessEnv = process.env): InstamartStatus {
  const cfg = instamartConfig(env);
  if (!cfg.enabled) return { enabled: false, mode: cfg.mode, allowRealOrders: false, discoveredTools: [], reason: cfg.reason, simulated: true };
  const tools = [...lastDiscovered];
  return { enabled: true, mode: cfg.mode, allowRealOrders: false, discoveredTools: tools, reason: tools.length ? null : 'NOT_PROBED', simulated: tools.length === 0 };
}

/* ------------------------------------------------------------------ real MCP gateway (lazy, closable) */

/** Real client over StreamableHTTP. Sessions open lazily per user and are closed by close() (wire to app onClose). */
export function createInstamartGateway(opts: { url: string; tokenProvider: (userId: string) => Promise<string | null>; timeoutMs?: number }): InstamartGateway & { close(): Promise<void> } {
  const timeout = opts.timeoutMs ?? 10_000;
  const sessions = new Map<string, Promise<Client>>();
  const open = (userId: string): Promise<Client> => {
    let p = sessions.get(userId);
    if (!p) {
      p = (async () => {
        const token = await opts.tokenProvider(userId);
        if (!token) throw new Error('AUTH_REQUIRED');
        const client = new Client({ name: 'pocketloop-instamart', version: '0.1.0' });
        await client.connect(new StreamableHTTPClientTransport(new URL(opts.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }), { timeout });
        return client;
      })();
      sessions.set(userId, p);
      p.catch(() => sessions.delete(userId));
    }
    return p;
  };
  return {
    async listTools(userId) {
      const client = await open(userId);
      const out: McpToolDef[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout });
        out.push(...(page.tools as McpToolDef[]));
        cursor = page.nextCursor;
      } while (cursor);
      return out;
    },
    async callTool(userId, name, args) { return (await open(userId)).callTool({ name, arguments: args }, undefined, { timeout }); },
    async close() {
      const all = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(all.map(async (p) => (await p).close()));
    },
  };
}

