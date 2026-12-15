'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, errorMessage, formatIstTime } from '@/lib/api';
import type { ToolLog, ToolsStatus } from '@/lib/types';

/* Defence in depth: the server already redacts; this scrub guarantees nothing sensitive can be rendered. */
const SENSITIVE_KEY = /token|authorization|secret|password|cookie|phone|mobile|address|email|lat|lng|lon|coord|location|geo/i;
const PHONE = /(?:\+?\d[\s-]?){10,}/g;
const BEARER = /bearer\s+[\w.~+/=-]+/gi;
const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;

export function scrubForDisplay(v: unknown, depth = 0): unknown {
  if (depth > 6) return '…';
  if (typeof v === 'string') return v.replace(BEARER, '[redacted]').replace(JWT, '[redacted]').replace(PHONE, '[redacted]');
  if (Array.isArray(v)) return v.map((x) => scrubForDisplay(x, depth + 1));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SENSITIVE_KEY.test(k) ? '[redacted]' : scrubForDisplay(x, depth + 1)]));
  }
  return v;
}

type Tone = 'good' | 'warn' | 'info' | 'neutral' | 'danger';
const TONE: Record<Tone, string> = {
  good: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  warn: 'border-amber-200 bg-amber-50 text-amber-900',
  info: 'border-sky-200 bg-sky-50 text-sky-800',
  neutral: 'border-stone-200 bg-stone-100 text-stone-700',
  danger: 'border-red-200 bg-red-50 text-red-800',
};

export interface EngineBadge { label: string; tone: Tone; detail?: string }

/** "Gemini Flash-Lite" for gemini-*-flash-lite models, otherwise "Gemini (<model>)". */
const geminiName = (model?: string | null) => (!model || /flash-lite/i.test(model) ? 'Gemini Flash-Lite' : `Gemini (${model})`);

/** AI Engine pill: live Gemini vs the rule-based fallback (with the sanitized reason when a call failed). */
export function aiEngineBadge(s: ToolsStatus): EngineBadge {
  const reason = s.lastLlmError ? String(scrubForDisplay(s.lastLlmError)) : undefined;
  if (s.llmProvider === 'gemini' || s.llmProvider === 'openai-compatible') {
    const name = s.llmProvider === 'gemini' ? geminiName(s.llmModel) : `LLM (${s.llmModel ?? 'custom'})`;
    if (s.lastLlmStatus === 'live') return { label: `${name} (Active)`, tone: 'good' };
    if (s.lastLlmStatus === 'fallback') return { label: 'Rule-Based (Fallback)', tone: 'warn', detail: reason ? `${name} failed: ${reason}` : `${name} did not answer the last request` };
    return { label: `${name} (Ready)`, tone: 'info', detail: 'Configured; waiting for the first /agent/search request.' };
  }
  return { label: 'Rule-Based (Fallback)', tone: 'neutral', detail: 'No GEMINI_API_KEY configured (or running under test).' };
}

/** Swiggy MCP pill: live/staging MCP vs bundled mock fixtures. */
export function swiggyMcpBadge(s: ToolsStatus): EngineBadge {
  const mode = s.swiggyMode ?? (s.mode === 'staging' || s.mode === 'live' ? s.mode : 'mock');
  if (mode === 'mock') return { label: 'Mock Fixtures', tone: 'neutral', detail: 'Bundled fixtures; no Swiggy network calls.' };
  return {
    label: `Live MCP (${mode})`,
    tone: s.mcpConnected ? 'good' : 'warn',
    detail: s.mcpConnected ? 'tools/list received from Swiggy MCP.' : 'Configured; no tools/list yet (sign in to probe).',
  };
}

function StatusPill({ title, badge }: { title: string; badge: EngineBadge }) {
  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0 text-sm text-stone-600">{title}</span>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${TONE[badge.tone]}`}>{badge.label}</span>
      </div>
      {badge.detail && <p className="break-words pl-[6.5rem] text-[11px] leading-snug text-stone-500">{badge.detail}</p>}
    </div>
  );
}

const STATUS_STYLE: Record<ToolLog['status'], string> = {
  ok: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  error: 'bg-red-50 text-red-800 border-red-200',
  blocked: 'bg-amber-50 text-amber-800 border-amber-200',
};

function Flag({ name, on }: { name: string; on: boolean }) {
  return (
    <li className={`flex items-center justify-between rounded-lg border px-3 py-2 text-sm ${on ? 'border-red-200 bg-red-50' : 'border-stone-200 bg-white'}`}>
      <code className="text-xs">{name}</code>
      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${on ? 'bg-red-600 text-white' : 'bg-stone-200 text-stone-700'}`}>{on ? 'ON' : 'OFF'}</span>
    </li>
  );
}

/** Header button (with live call count) + slide-over drawer: Feature F8, the redacted tool-call inspector. */
export function ToolInspectorDrawer() {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [status, setStatus] = useState<ToolsStatus | null>(null);
  const [logs, setLogs] = useState<ToolLog[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  const refreshCount = useCallback(async () => {
    try {
      setCount((await apiFetch<{ logs: ToolLog[] }>('/tools/logs?limit=100', { skipAuthRedirect: true })).logs.length);
    } catch { /* badge is best-effort */ }
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const [s, l] = await Promise.all([
        apiFetch<ToolsStatus>('/tools/status', { skipAuthRedirect: true }),
        apiFetch<{ logs: ToolLog[] }>('/tools/logs?limit=50', { skipAuthRedirect: true }),
      ]);
      setStatus(s);
      setLogs(l.logs);
      void refreshCount();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, [refreshCount]);

  // live badge: poll while the tab is visible
  useEffect(() => {
    void refreshCount();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refreshCount(); }, 8000);
    return () => clearInterval(t);
  }, [refreshCount]);

  useEffect(() => {
    if (!open) return;
    void load();
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, load]);

  // F8 toggles the inspector from anywhere
  useEffect(() => {
    const onF8 = (e: KeyboardEvent) => { if (e.key === 'F8') { e.preventDefault(); setOpen((o) => !o); } };
    window.addEventListener('keydown', onF8);
    return () => window.removeEventListener('keydown', onF8);
  }, []);

  const mode = (status?.mode ?? '').toUpperCase();
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open tool inspector (F8), ${count} recorded calls`}
        title="Tool inspector (F8)"
        className="relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-stone-200 bg-white text-swiggy-charcoal hover:border-swiggy-orange hover:text-swiggy-orange"
      >
        <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 3l2.5 2L2 7M6 8h4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {count > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-swiggy-orange px-1 text-[9px] font-bold leading-4 text-white">{count > 99 ? '99+' : count}</span>}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Tool inspector">
          <button type="button" aria-label="Close tool inspector" className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} tabIndex={-1} />
          <aside className="relative flex h-full w-full max-w-md flex-col bg-stone-50 shadow-xl">
            <header className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
              <div>
                <h2 className="text-base font-semibold">Tool inspector</h2>
                <p className="text-xs text-stone-500">Every Swiggy MCP call, redacted.</p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void load()} disabled={busy} className="rounded-full border border-stone-300 bg-white px-3 py-1 text-xs font-medium hover:border-swiggy-orange disabled:opacity-50">
                  {busy ? 'Refreshing…' : 'Refresh'}
                </button>
                <button ref={closeRef} type="button" onClick={() => setOpen(false)} className="rounded-full border border-stone-300 bg-white px-3 py-1 text-xs font-medium hover:border-swiggy-orange">Close</button>
              </div>
            </header>

            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
              {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}

              {status && (
                <section aria-label="Gateway status" className="space-y-2">
                  <div className="space-y-1.5 rounded-lg border border-stone-200 bg-white p-3" aria-label="Live status">
                    <StatusPill title="AI Engine" badge={aiEngineBadge(status)} />
                    <StatusPill title="Swiggy MCP" badge={swiggyMcpBadge(status)} />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-stone-600">Mode</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold tracking-wide ${mode === 'MOCK' ? 'bg-slate-200 text-slate-800' : mode === 'LIVE' ? 'bg-red-600 text-white' : 'bg-sky-100 text-sky-800'}`}>{mode}</span>
                  </div>
                  <ul className="space-y-1.5">
                    <Flag name="ALLOW_REAL_ORDERS" on={status.flags.allowRealOrders} />
                    <Flag name="ALLOW_REAL_BOOKINGS" on={status.flags.allowRealBookings} />
                  </ul>
                </section>
              )}

              <section aria-label="Recent tool calls">
                <h3 className="mb-2 text-sm font-semibold">Recent calls <span className="font-normal text-stone-500">(newest first, {logs.length})</span></h3>
                {logs.length === 0 && !error && <p className="rounded-lg border border-dashed border-stone-300 p-4 text-center text-sm text-stone-500">No tool calls yet. Try the Ask screen.</p>}
                <ol className="space-y-2">
                  {logs.map((l) => (
                    <li key={l.id} className="rounded-lg border border-stone-200 bg-white p-3">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px] font-medium uppercase text-stone-600">{l.server}</span>
                        <code className="text-sm font-semibold">{l.tool}</code>
                        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[l.status]}`}>{l.status}</span>
                        <span className="ml-auto text-xs text-stone-500">{l.durationMs} ms · {formatIstTime(l.createdAt)}</span>
                      </div>
                      <p className="mt-1 break-all text-[11px] text-stone-500">correlation <code>{l.correlationId}</code></p>
                      <pre className="mt-2 max-h-32 overflow-auto rounded bg-stone-100 p-2 text-[11px] leading-snug">{JSON.stringify(scrubForDisplay(l.redactedArgs), null, 1)}</pre>
                    </li>
                  ))}
                </ol>
              </section>
            </div>

            <footer className="border-t border-stone-200 bg-white px-4 py-2 text-[11px] text-stone-500">
              Tokens, addresses and phone numbers are redacted by the server and scrubbed again here before display.
            </footer>
          </aside>
        </div>
      )}
    </>
  );
}
