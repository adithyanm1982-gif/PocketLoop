import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

/**
 * Monorepo-aware .env loading.
 *
 * Precedence (highest first):  already-exported shell vars  >  apps/api/.env  >  <repo root>/.env
 * Nothing that is already set in process.env is ever overwritten, and a blank `KEY=` line in a file
 * never shadows a real value from a lower-priority file.
 *
 * This runs when the module is first imported (index.ts and seed-demo.ts import it before anything else),
 * except under the test runner, so a developer's local .env can never leak into the test suite.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
export const API_DIR = resolve(HERE, '..');
export const ROOT_DIR = resolve(API_DIR, '..', '..');

export const defaultEnvFiles = (): string[] => [resolve(API_DIR, '.env'), resolve(ROOT_DIR, '.env')];

export interface LoadEnvResult { loaded: string[]; keys: string[] }

export function loadEnv(files: string[] = defaultEnvFiles(), target: NodeJS.ProcessEnv = process.env): LoadEnvResult {
  const loaded: string[] = [];
  const keys: string[] = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    let parsed: Record<string, string>;
    try {
      parsed = parse(readFileSync(file));
    } catch {
      continue; // unreadable file: skip, never crash startup
    }
    loaded.push(file);
    for (const [k, v] of Object.entries(parsed)) {
      if (v.trim() === '') continue;
      if (target[k] !== undefined && target[k] !== '') continue; // shell vars and earlier files win
      target[k] = v;
      keys.push(k);
    }
  }
  return { loaded, keys };
}

const underTestRunner = () => process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT !== undefined;
export const envLoadResult: LoadEnvResult = underTestRunner() ? { loaded: [], keys: [] } : loadEnv();

/* ------------------------------------------------------------------ Swiggy MCP endpoints */

const first = (...vals: (string | undefined)[]): string | undefined => vals.map((v) => v?.trim()).find((v) => !!v);

export const DEFAULT_FOOD_URL = 'https://mcp.swiggy.com/food';
export const DEFAULT_DINEOUT_URL = 'https://mcp.swiggy.com/dineout';

/** SWIGGY_MCP_FOOD_URL is canonical; the older SWIGGY_FOOD_URL is still honoured. */
export const mcpFoodUrl = (env: NodeJS.ProcessEnv = process.env): string =>
  first(env.SWIGGY_MCP_FOOD_URL, env.SWIGGY_FOOD_URL) ?? DEFAULT_FOOD_URL;
export const mcpDineoutUrl = (env: NodeJS.ProcessEnv = process.env): string =>
  first(env.SWIGGY_MCP_DINEOUT_URL, env.SWIGGY_DINEOUT_URL) ?? DEFAULT_DINEOUT_URL;

/** SWIGGY_REDIRECT_URI is canonical; the older OAUTH_REDIRECT_URI is still honoured. */
export const oauthRedirectUri = (env: NodeJS.ProcessEnv = process.env): string =>
  first(env.SWIGGY_REDIRECT_URI, env.OAUTH_REDIRECT_URI) ?? 'http://localhost:3000/callback';

/** Display-safe form of an endpoint: origin + path only (no credentials, query or fragment). */
export function safeEndpoint(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/$/, '')}`;
  } catch {
    return '(invalid url)';
  }
}
