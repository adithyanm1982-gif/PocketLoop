import { SwiggyError } from './types';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: string; text: string } => isObj(b) && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function parseJsonObject(text: string): Obj | undefined {
  if (!text) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** JSON text block holding an array payload (objects are handled via parseJsonObject). */
function parseJsonArray(text: string): unknown[] | undefined {
  if (!text.startsWith('[')) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function errorFrom(src: Obj | undefined, fallback: string): SwiggyError {
  const e = src && isObj(src.error) ? src.error : undefined;
  const message =
    (e && typeof e.message === 'string' && e.message) ||
    (src && typeof src.message === 'string' && src.message) ||
    (src && typeof src.error === 'string' && src.error) ||
    fallback;
  const code = (e && typeof e.code === 'string' && e.code) || (src && typeof src.code === 'string' && src.code) || 'TOOL_ERROR';
  const statusRaw = (e && e.status) ?? (src && src.status);
  const retry = (e && e.retryAfterSec) ?? (src && src.retryAfterSec);
  return new SwiggyError(message, {
    code,
    status: typeof statusRaw === 'number' ? statusRaw : undefined,
    retryAfterSec: typeof retry === 'number' ? retry : undefined,
  });
}

/**
 * Read the payload of an MCP tool result. Handles both payload styles:
 *  - r.structuredContent (object)
 *  - r.content[] text blocks holding JSON
 * Throws SwiggyError when r.isError, structuredContent.success === false, or the JSON envelope success === false.
 * `{ success, data }` envelopes are unwrapped to `data`.
 */
export function readToolData(r: unknown): unknown {
  const res: Obj = isObj(r) ? r : {};
  const s = isObj(res.structuredContent) ? res.structuredContent : undefined;
  const text = textOf(res.content);
  const env = parseJsonObject(text);

  if (res.isError === true) throw errorFrom(s ?? env, text || 'Tool returned an error');
  if (s?.success === false) throw errorFrom(s, 'Tool reported failure');
  if (env?.success === false) throw errorFrom(env, 'Tool reported failure');

  const payload: unknown = s ?? env ?? parseJsonArray(text.trim()) ?? (text || null);
  if (isObj(payload) && 'success' in payload && 'data' in payload) return payload.data;
  return payload;
}
