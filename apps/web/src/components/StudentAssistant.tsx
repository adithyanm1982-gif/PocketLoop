'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_ORDERS, type ConversationContext, type ConversationalIntent, type FallbackOption } from '@pocketloop/shared';
import { apiFetch, errorMessage, formatInr } from '@/lib/api';
import type { AgentOption, CrewsResponse, CrewSummary, DineoutRestaurant, DineoutSlot } from '@/lib/types';
import { ASK_ASSISTANT_EVENT } from './AssistantPageContext';
import { useMe } from './MeProvider';
import type { RobotState } from './RobotMascot';
import { POOL_CHANGED_EVENT } from '@/lib/poolMemory';
import { JoinPoolSheet } from './JoinPoolSheet';
import { SimulatedBadge } from './SimulatedBadge';

type ConfirmationPayload = {
  token: string;
  action: 'BUDGET_UPDATE' | 'POOL_CREATE' | 'POOL_CANCEL' | 'DINEOUT_BOOKING' | 'COIN_REDEEM';
  parameters: Record<string, unknown>;
  expiresAt: string;
};

type AgentExecuteResponse = {
  interpretation: {
    intent: string;
    response?: string;
    clarificationQuestion?: string | null;
    entities?: Record<string, unknown>;
  };
  actionStatus: string;
  assistantMessage?: string;
  uiAction?: { type: 'SELECT_OPTION' | 'OPEN_JOIN_SHEET'; optionId?: string; restaurantId?: string };
  result: Record<string, unknown> | null;
  confirmation?: ConfirmationPayload;
};

type ChatTurn = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  response?: AgentExecuteResponse;
};

const QUICK_PROMPTS = [
  'Veg dinner under Rs 150',
  'What is my budget?',
  'Check my coin balance',
  'Pool status',
  'Find Dineout restaurants near campus',
] as const;

export function StudentAssistant({ currentSection, onState }: {
  currentSection: NonNullable<ConversationContext['currentSection']>;
  onState?: (state: RobotState) => void;
}) {
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastOptions, setLastOptions] = useState<AgentOption[]>([]);
  const [selectedOption, setSelectedOption] = useState<AgentOption | null>(null);
  const [joinTarget, setJoinTarget] = useState<AgentOption | null>(null);
  const [orderChoice, setOrderChoice] = useState<AgentOption | null>(null);
  const [soloNotice, setSoloNotice] = useState<string | null>(null);
  const [conversationContext, setConversationContext] = useState<ConversationContext | undefined>(undefined);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const userScrolledUpRef = useRef(false);
  const { me } = useMe();
  const storageKey = me ? `pocketloop:chat:${me.id}` : null;
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const [usedTokens, setUsedTokens] = useState<string[]>([]);

  // Survive a reload within this tab; each signed-in user has a separate conversation.
  useEffect(() => {
    if (!storageKey) return;
    let saved: { turns?: ChatTurn[]; context?: ConversationContext; options?: AgentOption[] } = {};
    try { saved = JSON.parse(sessionStorage.getItem(storageKey) ?? '{}'); } catch { /* start fresh */ }
    setTurns(saved.turns ?? []);
    setConversationContext(saved.context);
    setLastOptions(saved.options ?? []);
    setRestoredKey(storageKey);
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || restoredKey !== storageKey) return;
    try {
      // Cards and confirmation tokens are not saved: they may be stale after a reload.
      sessionStorage.setItem(storageKey, JSON.stringify({
        turns: turns.slice(-30).map(({ id, role, text }) => ({ id, role, text })),
        context: conversationContext,
        options: lastOptions.slice(0, 10),
      }));
    } catch { /* storage full or blocked */ }
  }, [storageKey, restoredKey, turns, conversationContext, lastOptions]);

  const runRef = useRef<(prompt: string) => void>(() => undefined);
  useEffect(() => {
    const onAsk = (e: Event) => runRef.current((e as CustomEvent<string>).detail);
    window.addEventListener(ASK_ASSISTANT_EVENT, onAsk);
    return () => window.removeEventListener(ASK_ASSISTANT_EVENT, onAsk);
  }, []);

  useEffect(() => {
    if (loading) return onState?.('thinking');
    if (error) return onState?.('error');
    if (turns[turns.length - 1]?.role !== 'assistant') return onState?.('idle');
    onState?.('responding');
    const timer = setTimeout(() => onState?.('idle'), 2000);
    return () => clearTimeout(timer);
  }, [loading, error, turns, onState]);

  useEffect(() => {
    if (!userScrolledUpRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [turns, loading]);

  const appendTurn = (turn: Omit<ChatTurn, 'id'>) =>
    setTurns((prev) => [...prev, { ...turn, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }]);

  const runPrompt = async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || loading) return;
    setError(null);
    userScrolledUpRef.current = false;
    appendTurn({ role: 'user', text: prompt });
    setInput('');

    setLoading(true);
    try {
      const recentTurns = [...turns, { role: 'user' as const, text: prompt }]
        .slice(-6)
        .map((t) => ({ role: t.role, text: t.text.slice(0, 200) }));
      const payloadContext: ConversationContext | undefined = conversationContext
        ? {
            ...conversationContext,
            currentSection,
            recentTurns,
            uiState: joinTarget ? 'JOIN_SHEET_OPEN' : lastOptions.length > 0 ? 'RESULTS_SHOWN' : 'IDLE',
          }
        : { currentSection, recentTurns, uiState: 'IDLE' };

      const pendingPoolCreate = conversationContext?.previousIntent === 'POOL_CREATE';
      const pendingPoolFallback: FallbackOption | null = pendingPoolCreate
        ? (/\b(?:solo(?:\s+delivery)?|individual\s+delivery)\b/i.test(prompt)
          ? 'SOLO'
          : /\b(?:cancel|cancellation)\b/i.test(prompt)
            ? 'CANCEL'
            : null)
        : null;
      const pendingPoolItem = pendingPoolCreate
        ? conversationContext.previousOptions?.find((option) => option.menuItemId === conversationContext.selectedOptionId)
          ?? (conversationContext.previousOptions?.length === 1 ? conversationContext.previousOptions[0] : undefined)
        : undefined;
      const selectedPoolItem = pendingPoolItem
        ? lastOptions.find((option) => option.menuItemId === pendingPoolItem.menuItemId) ?? pendingPoolItem
        : undefined;
      const poolCreate = pendingPoolFallback && selectedPoolItem
        ? {
            restaurantId: selectedPoolItem.restaurantId,
            items: [{
              itemId: selectedPoolItem.menuItemId,
              name: selectedPoolItem.name,
              quantity: 1,
              pricePaise: selectedPoolItem.pooledTotalPaise,
            }],
            fallback: pendingPoolFallback,
          }
        : undefined;

      const res = await apiFetch<AgentExecuteResponse>('/agent/execute', {
        method: 'POST',
        body: JSON.stringify({
          prompt: poolCreate && selectedPoolItem
            ? `Create a pool for ${selectedPoolItem.name} at ${selectedPoolItem.restaurantName} with ${pendingPoolFallback === 'SOLO' ? 'solo' : 'cancel'} fallback`
            : prompt,
          context: payloadContext,
          ...(poolCreate ? { poolCreate } : {}),
        }),
      });

      const nextCtx: ConversationContext = {
        ...(conversationContext && (res.actionStatus === 'CLARIFICATION_REQUIRED' || conversationContext.previousIntent === 'POOL_CREATE')
          ? conversationContext
          : {}),
        currentSection,
        previousIntent: (pendingPoolCreate && res.interpretation.intent === 'GENERAL_CHAT'
          ? 'POOL_CREATE'
          : res.interpretation.intent) as ConversationalIntent,
      };
      const ent = res.interpretation.entities ?? {};
      if (typeof ent.diet === 'string') nextCtx.diet = ent.diet as 'VEG' | 'NON_VEG' | 'ANY';
      if (typeof ent.maxPricePaise === 'number') nextCtx.maxPricePaise = ent.maxPricePaise;
      if (typeof ent.restaurantId === 'string') nextCtx.restaurantId = ent.restaurantId;
      if (typeof ent.restaurantQuery === 'string') nextCtx.selectedRestaurantName = ent.restaurantQuery;
      if (typeof ent.poolId === 'string') nextCtx.poolId = ent.poolId;

      if (res.interpretation.intent === 'FOOD_SEARCH' && res.result) {
        const opts = Array.isArray((res.result as { options?: unknown }).options)
          ? ((res.result as { options: AgentOption[] }).options)
          : [];
        nextCtx.optionCount = opts.length;
        if (opts.length > 0) {
          setLastOptions(opts);
          setSelectedOption(opts[0] ?? null);
          nextCtx.selectedOptionId = opts[0]?.menuItemId;
          nextCtx.restaurantId = opts[0]?.restaurantId;
          const cap = (res.result as { effectiveCapPaise?: unknown }).effectiveCapPaise;
          const maxOptPaise = opts.reduce((m, o) => Math.max(m, o.pooledTotalPaise), 0);
          if (typeof cap === 'number' && cap > 0) {
            nextCtx.maxPricePaise = maxOptPaise > 0 && maxOptPaise < cap ? maxOptPaise : cap;
          } else if (maxOptPaise > 0) {
            nextCtx.maxPricePaise = maxOptPaise;
          }
          const seen = new Map<string, string>();
          for (const o of opts) {
            if (!seen.has(o.restaurantId)) seen.set(o.restaurantId, o.restaurantName);
          }
          nextCtx.previousRestaurants = Array.from(seen.entries())
            .slice(0, 10)
            .map(([restaurantId, restaurantName]) => ({ restaurantId, restaurantName }));
          if (seen.size === 1) {
            const only = nextCtx.previousRestaurants[0];
            if (only) {
              nextCtx.restaurantId = only.restaurantId;
              nextCtx.selectedRestaurantName = only.restaurantName;
            }
          }
          nextCtx.previousOptions = opts.slice(0, 10).map((o) => ({
            menuItemId: o.menuItemId,
            name: o.name,
            restaurantId: o.restaurantId,
            restaurantName: o.restaurantName,
            pooledTotalPaise: o.pooledTotalPaise,
            veg: o.veg,
          }));
        }
      } else if (conversationContext?.previousOptions) {
        nextCtx.previousOptions = conversationContext.previousOptions;
        nextCtx.previousRestaurants = conversationContext.previousRestaurants;
      }

      if (res.uiAction?.optionId) {
        const matched = lastOptions.find((o) => o.menuItemId === res.uiAction!.optionId);
        if (matched) {
          setSelectedOption(matched);
          nextCtx.selectedOptionId = matched.menuItemId;
          nextCtx.restaurantId = matched.restaurantId;
          nextCtx.selectedRestaurantName = matched.restaurantName;
          if (res.uiAction.type === 'OPEN_JOIN_SHEET') {
            setJoinTarget(matched);
          }
        }
      } else if (res.interpretation.intent === 'DINEOUT_SEARCH' && res.result) {
        const rests = Array.isArray((res.result as { restaurants?: unknown }).restaurants)
          ? ((res.result as { restaurants: DineoutRestaurant[] }).restaurants)
          : [];
        nextCtx.optionCount = rests.length;
      }
      setConversationContext(nextCtx);

      const summary =
        res.actionStatus === 'CLARIFICATION_REQUIRED'
          ? res.interpretation.clarificationQuestion || res.interpretation.response || 'Could you share a bit more detail?'
          : res.actionStatus === 'CONFIRMATION_REQUIRED'
            ? `Please confirm ${res.confirmation?.action.replace('_', ' ').toLowerCase()} below.`
            : res.actionStatus === 'NO_ACTIVE_POOL'
              ? 'You do not have an active pool right now.'
              : res.assistantMessage ||
                res.interpretation.response ||
                (res.interpretation.intent === 'COIN_BALANCE'
                  ? 'Here is your current coin balance.'
                  : res.interpretation.intent === 'DINEOUT_SEARCH'
                    ? 'Here are the Dineout restaurants I found.'
                    : res.interpretation.intent === 'FOOD_SEARCH'
                      ? 'Here is what I found.'
                      : 'Done.');

      appendTurn({ role: 'assistant', text: summary, response: res });
    } catch (e) {
      // A rejected context must not break every later message.
      if ((e as { code?: string }).code === 'VALIDATION_ERROR') setConversationContext(undefined);
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const confirmAction = async (confirmation: ConfirmationPayload) => {
    if (loading || usedTokens.includes(confirmation.token)) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<AgentExecuteResponse>('/agent/execute', {
        method: 'POST',
        body: JSON.stringify({
          confirmationToken: confirmation.token,
          action: confirmation.action,
          parameters: confirmation.parameters,
        }),
      });
      appendTurn({
        role: 'assistant',
        text: res.actionStatus === 'COMPLETED'
          ? `Confirmed and completed ${confirmation.action.replace('_', ' ').toLowerCase()}.`
          : res.assistantMessage || `The action was not completed (${res.actionStatus}).`,
        response: res,
      });
      setUsedTokens((prev) => [...prev, confirmation.token]);
      if (confirmation.action.startsWith('POOL_')) window.dispatchEvent(new Event(POOL_CHANGED_EVENT));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  runRef.current = (prompt) => void runPrompt(prompt);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runPrompt(input);
  };

  return (
    <section className="space-y-3 rounded-2xl bg-white p-4 shadow-sw-card">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-swiggy-ink">PocketLoop AI</h2>
          <p className="text-xs text-swiggy-muted">Ask about food, budget, pools, coins, or Dineout</p>
        </div>
        <SimulatedBadge />
      </div>

      <div className="flex flex-wrap gap-1.5">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => void runPrompt(q)}
            disabled={loading}
            className="rounded-full border border-swiggy-line bg-swiggy-bg px-3 py-1 text-xs font-semibold text-swiggy-ink hover:border-swiggy-orange"
          >
            {q}
          </button>
        ))}
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={() => {
          const el = scrollContainerRef.current;
          if (!el) return;
          userScrolledUpRef.current = el.scrollHeight - el.scrollTop - el.clientHeight > 48;
        }}
        className="max-h-96 space-y-3 overflow-y-auto rounded-xl bg-swiggy-bg p-3"
      >
        {turns.length === 0 && (
          <p className="text-xs text-swiggy-muted">
            Try &ldquo;Veg dinner under Rs 150&rdquo;, then &ldquo;choose the second one&rdquo; or &ldquo;show cheaper options&rdquo;.
          </p>
        )}
        {turns.map((t) => (
          <div key={t.id} className={`space-y-2 ${t.role === 'user' ? 'text-right' : 'text-left'}`}>
            <div
              className={`inline-block max-w-[90%] rounded-2xl px-3.5 py-2 text-sm ${
                t.role === 'user' ? 'bg-swiggy-orange font-semibold text-white' : 'bg-white text-swiggy-ink shadow-sm'
              }`}
            >
              {t.text}
            </div>

            {t.response?.actionStatus === 'CONFIRMATION_REQUIRED' && t.response.confirmation && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-left text-xs">
                <p className="font-bold text-amber-900">Confirm {t.response.confirmation.action}</p>
                <pre className="mt-1 overflow-x-auto text-[11px] text-amber-800">
                  {describeParameters(t.response.confirmation.parameters)}
                </pre>
                <button
                  type="button"
                  disabled={loading || usedTokens.includes(t.response.confirmation.token)}
                  onClick={() => void confirmAction(t.response!.confirmation!)}
                  className="mt-2 rounded-lg bg-swiggy-orange px-3 py-1.5 text-xs font-bold text-white"
                >
                  Confirm Action
                </button>
              </div>
            )}

            {t.response?.actionStatus === 'COMPLETED' && t.response.result && t.response.interpretation.intent !== 'GENERAL_CHAT' && (
              <ResultCard
                intent={t.response.interpretation.intent}
                result={t.response.result}
                onSelectOption={(o) => {
                  setSelectedOption(o);
                  setSoloNotice(null);
                  setConversationContext((prev) => ({
                    ...prev,
                    restaurantId: o.restaurantId,
                    selectedRestaurantName: o.restaurantName,
                    selectedOptionId: o.menuItemId,
                  }));
                  setOrderChoice(o);
                }}
                onOpenById={(menuItemId) => {
                  const found = lastOptions.find((x) => x.menuItemId === menuItemId);
                  if (found) {
                    setSoloNotice(null);
                    setOrderChoice(found);
                  }
                }}
                onBookDineout={(booking) => {
                  if (loading) return;
                  setLoading(true);
                  setError(null);
                  void apiFetch<AgentExecuteResponse>('/agent/execute', {
                    method: 'POST',
                    body: JSON.stringify({ prompt: 'Book a Dineout table', dineoutBooking: booking }),
                  }).then((res) => {
                    appendTurn({
                      role: 'assistant',
                      text: res.actionStatus === 'CONFIRMATION_REQUIRED'
                        ? `Please confirm your Dineout booking at ${booking.restaurantName} below.`
                        : res.assistantMessage || res.interpretation.clarificationQuestion || 'The booking was not prepared. Please try again.',
                      response: res,
                    });
                  }).catch((e) => setError(errorMessage(e))).finally(() => setLoading(false));
                }}
              />
            )}
          </div>
        ))}
        <div ref={bottomRef} aria-hidden="true" />
      </div>

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-[#E43B4F]">{error}</p>}

      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask anything (e.g. Veg under Rs 150)..."
          className="min-w-0 flex-1 rounded-xl border border-swiggy-line px-3 py-2 text-sm outline-none focus:border-swiggy-orange"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="rounded-xl bg-swiggy-orange px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
        >
          {loading ? '...' : 'Send'}
        </button>
      </form>

      {orderChoice && (
        <div className="space-y-2 rounded-xl border border-swiggy-line bg-swiggy-bg p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="font-bold text-swiggy-ink">How would you like to order {orderChoice.name}?</p>
            <button type="button" onClick={() => setOrderChoice(null)} className="text-swiggy-muted">✕</button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setSoloNotice(`Simulated solo order preview for ${orderChoice.name} (${formatInr(orderChoice.soloTotalPaise)}). No real Swiggy order was placed.`);
                setOrderChoice(null);
              }}
              className="rounded-lg border border-swiggy-line bg-white px-3 py-1.5 font-bold text-swiggy-ink"
            >
              Order Solo ({formatInr(orderChoice.soloTotalPaise)})
            </button>
            <button
              type="button"
              onClick={() => {
                const target = orderChoice;
                setOrderChoice(null);
                setJoinTarget(target);
              }}
              className="rounded-lg bg-swiggy-orange px-3 py-1.5 font-bold text-white"
            >
              Pool with Friends ({formatInr(orderChoice.pooledTotalPaise)})
            </button>
          </div>
        </div>
      )}

      {soloNotice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>{soloNotice}</span>
          <button type="button" onClick={() => setSoloNotice(null)} className="font-bold">✕</button>
        </div>
      )}

      {joinTarget && (
        <JoinPoolSheet
          option={joinTarget}
          needsConsent={false}
          onClose={() => setJoinTarget(null)}
        />
      )}
    </section>
  );
}

/** Readable confirmation details; paise are shown as rupees. */
function describeParameters(value: unknown, indent = ''): string {
  if (!value || typeof value !== 'object') return String(value);
  return Object.entries(value).map(([k, v]) => {
    if (typeof v === 'number' && k.endsWith('Paise')) return `${indent}${k.slice(0, -5)}: ${formatInr(v)}`;
    if (v && typeof v === 'object') return `${indent}${k}:\n${describeParameters(v, `${indent}  `)}`;
    return `${indent}${k}: ${String(v)}`;
  }).join('\n');
}

function ResultCard({
  intent,
  result,
  onSelectOption,
  onOpenById,
  onBookDineout,
}: {
  intent: string;
  result: Record<string, unknown>;
  onSelectOption: (o: AgentOption) => void;
  onOpenById: (menuItemId: string) => void;
  onBookDineout: (booking: {
    crewId: string;
    restaurantId: string;
    restaurantName: string;
    slotId: string;
    reservationTime: string;
    guestCount: number;
    latitude: number;
    longitude: number;
  }) => void;
}) {
  if (intent === 'FOOD_SEARCH' && Array.isArray(result.options)) {
    const options = (result.options as AgentOption[]).slice(0, 3);
    return (
      <ul className="space-y-2 text-left">
        {options.map((o) => (
          <li key={`${o.restaurantId}-${o.menuItemId}`} className="flex items-center justify-between gap-2 rounded-xl bg-white p-2.5 text-xs shadow-sm">
            <div className="min-w-0">
              <p className="truncate font-bold text-swiggy-ink">{o.name}</p>
              <p className="truncate text-swiggy-muted">{o.restaurantName} · {formatInr(o.pooledTotalPaise)}</p>
              {o.openPool && (
                <p className="text-[11px] font-semibold text-[#1BA672]">
                  {o.openPool.memberCount}/{MAX_ORDERS} in drop
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onSelectOption(o)}
              className="shrink-0 rounded-lg border border-black/10 bg-[#F2FBF7] px-3 py-1 font-bold text-[#1BA672]"
            >
              ADD
            </button>
          </li>
        ))}
      </ul>
    );
  }

  if (intent === 'BUDGET_QUERY' || intent === 'BUDGET_UPDATE') {
    const cap = Number(result.capPaise ?? 0);
    const spent = Number(result.spentPaise ?? 0);
    const remaining = Number(result.remainingPaise ?? Math.max(0, cap - spent));
    const mealCap = Number(result.suggestedMealCapPaise ?? 0);
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <p className="font-bold text-swiggy-ink">Weekly Food Budget</p>
          <SimulatedBadge />
        </div>
        <p className="mt-1 text-swiggy-muted">
          Cap: <strong className="text-swiggy-ink">{formatInr(cap)}</strong> · Spent: {formatInr(spent)} · Remaining:{' '}
          <strong className="text-[#1BA672]">{formatInr(remaining)}</strong>
        </p>
        {mealCap > 0 && (
          <p className="mt-1 text-[11px] text-swiggy-muted">
            Suggested per-meal cap: <strong className="text-swiggy-ink">{formatInr(mealCap)}</strong> · Tracks Swiggy Food/Instamart
          </p>
        )}
      </div>
    );
  }

  if (intent === 'COIN_BALANCE') {
    const avail = Number(result.availableCoins ?? 0);
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs shadow-sm">
        <p className="font-bold text-swiggy-ink">Coin Wallet</p>
        <p className="mt-1 text-swiggy-muted">
          Available: <strong className="text-swiggy-ink">{avail} coins</strong>
        </p>
      </div>
    );
  }

  if (intent === 'DINEOUT_SEARCH' && Array.isArray(result.restaurants)) {
    const restaurants = (result.restaurants as DineoutRestaurant[]).slice(0, 4);
    return <DineoutPanel restaurants={restaurants} onBookDineout={onBookDineout} />;
  }

  if (intent === 'POOL_STATUS' && typeof result.memberCount === 'number') {
    const count = result.memberCount;
    const status = String(result.status ?? 'OPEN');
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <p className="font-bold text-swiggy-ink">Active Pool ({status})</p>
          <SimulatedBadge />
        </div>
        <p className="mt-1 text-swiggy-muted">
          Members: <strong className="text-[#1BA672]">{count}/{MAX_ORDERS}</strong> ·{' '}
          {count >= 3 ? 'Minimum 3 reached' : `Needs ${3 - count} more for minimum`}
        </p>
      </div>
    );
  }

  if ((intent === 'DINEOUT_BOOKING' || intent === 'COIN_REDEEM') && result.booking) {
    const b = result.booking as { id: string; status: string; simulated?: boolean };
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs shadow-sm">
        <p className="font-bold text-[#1BA672]">Dineout Booking {b.status}</p>
        <p className="mt-1 text-swiggy-muted">Booking ID: {b.id} {b.simulated ? '(Simulated)' : ''}</p>
      </div>
    );
  }

  if (intent === 'GENERAL_CHAT' && typeof result.reply === 'string') {
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs text-swiggy-ink shadow-sm">
        {result.reply}
      </div>
    );
  }

  if (intent === 'GENERAL_CHAT' && typeof result.reply === 'string') {
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs text-swiggy-ink shadow-sm">
        {result.reply}
      </div>
    );
  }

  if ((intent === 'COMPARE_RESULTS' || intent === 'SELECT_ITEM' || intent === 'OPEN_POOL_PANEL') && result.selectedOption) {
    const o = result.selectedOption as {
      menuItemId: string;
      name: string;
      restaurantId: string;
      restaurantName: string;
      pooledTotalPaise: number;
      veg?: boolean;
    };
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl bg-white p-3 text-left text-xs shadow-sm">
        <div className="min-w-0">
          <p className="truncate font-bold text-swiggy-ink">{o.name}</p>
          <p className="truncate text-swiggy-muted">
            {o.restaurantName} · <strong className="text-swiggy-ink">{formatInr(o.pooledTotalPaise)}</strong>
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenById(o.menuItemId)}
          className="shrink-0 rounded-lg border border-black/10 bg-[#F2FBF7] px-3 py-1.5 font-bold text-[#1BA672]"
        >
          Pool / Order
        </button>
      </div>
    );
  }

  return null;
}

function DineoutPanel({
  restaurants,
  onBookDineout,
}: {
  restaurants: DineoutRestaurant[];
  onBookDineout: (booking: {
    crewId: string;
    restaurantId: string;
    restaurantName: string;
    slotId: string;
    reservationTime: string;
    guestCount: number;
    latitude: number;
    longitude: number;
  }) => void;
}) {
  const [selected, setSelected] = useState<DineoutRestaurant | null>(null);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [guestCount, setGuestCount] = useState(2);
  const [slots, setSlots] = useState<DineoutSlot[]>([]);
  const [crews, setCrews] = useState<CrewSummary[]>([]);
  const [crewId, setCrewId] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotError, setSlotError] = useState<string | null>(null);

  const loadSlots = async (r: DineoutRestaurant) => {
    setSelected(r);
    setLoadingSlots(true);
    setSlotError(null);
    try {
      const [slotRes, crewRes] = await Promise.all([
        apiFetch<{ result: { slots: DineoutSlot[] } }>('/agent/execute', {
          method: 'POST',
          body: JSON.stringify({
            prompt: 'Find Dineout restaurants near campus',
            dineoutSlots: { restaurantId: r.restaurantId, date, guestCount },
          }),
        }),
        apiFetch<CrewsResponse>('/crews').catch(() => ({ crews: [] })),
      ]);
      setSlots(slotRes.result?.slots ?? []);
      setCrews(crewRes.crews ?? []);
      if (crewRes.crews?.[0]) setCrewId(crewRes.crews[0].crew.id);
    } catch (e) {
      setSlotError(errorMessage(e));
    } finally {
      setLoadingSlots(false);
    }
  };

  const activeCrew = crews.find((c) => c.crew.id === crewId);

  return (
    <div className="space-y-2 text-left">
      <ul className="space-y-1.5">
        {restaurants.map((r) => (
          <li key={r.restaurantId} className="flex items-center justify-between gap-2 rounded-xl bg-white p-2.5 text-xs shadow-sm">
            <div className="min-w-0">
              <p className="truncate font-bold text-swiggy-ink">{r.name}</p>
              <p className="truncate text-swiggy-muted">
                {r.cuisines?.slice(0, 2).join(', ') || 'Dineout'} {r.rating ? `· ★ ${r.rating}` : ''}
                {r.priceForTwoPaise ? ` · ${formatInr(r.priceForTwoPaise)} for 2` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadSlots(r)}
              className="shrink-0 rounded-lg border border-black/10 bg-[#F2FBF7] px-2.5 py-1 font-bold text-[#1BA672]"
            >
              Slots
            </button>
          </li>
        ))}
      </ul>

      {selected && (
        <div className="space-y-2 rounded-xl border border-swiggy-line bg-white p-3 text-xs shadow-sm">
          <p className="font-bold text-swiggy-ink">Slots for {selected.name}</p>
          <div className="flex flex-wrap gap-2">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-lg border border-swiggy-line px-2 py-1 text-xs"
            />
            <input
              type="number"
              min={1}
              max={10}
              value={guestCount}
              onChange={(e) => setGuestCount(Math.max(1, Number(e.target.value) || 2))}
              className="w-16 rounded-lg border border-swiggy-line px-2 py-1 text-xs"
            />
            <button
              type="button"
              onClick={() => void loadSlots(selected)}
              className="rounded-lg bg-swiggy-canvas px-2.5 py-1 font-semibold text-swiggy-ink"
            >
              Refresh
            </button>
          </div>

          {crews.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={crewId}
                onChange={(e) => setCrewId(e.target.value)}
                className="rounded-lg border border-swiggy-line px-2 py-1 text-xs"
              >
                {crews.map((c) => (
                  <option key={c.crew.id} value={c.crew.id}>
                    {c.crew.name} ({c.usableCoinsForTable}/{c.tableCap} coins)
                  </option>
                ))}
              </select>
              {activeCrew && (
                <span className="text-[11px] font-semibold text-[#1BA672]">
                  {activeCrew.usableCoinsForTable} coins usable
                </span>
              )}
            </div>
          )}

          {loadingSlots && <p className="text-swiggy-muted">Loading slots...</p>}
          {slotError && <p className="text-[#E43B4F]">{slotError}</p>}
          {!loadingSlots && slots.length === 0 && <p className="text-swiggy-muted">No slots available for this date.</p>}

          <div className="flex flex-wrap gap-1.5">
            {slots.slice(0, 6).map((s) => (
              <button
                key={s.slot_id}
                type="button"
                disabled={!crewId}
                onClick={() =>
                  onBookDineout({
                    crewId,
                    restaurantId: selected.restaurantId,
                    restaurantName: selected.name,
                    slotId: s.slot_id,
                    reservationTime: `${date}T${s.time.slice(0, 5)}:00+05:30`,
                    guestCount,
                    latitude: 12.9716,
                    longitude: 77.5946,
                  })
                }
                className="rounded-lg border border-swiggy-orange/40 bg-amber-50 px-2.5 py-1 font-semibold text-swiggy-ink hover:bg-swiggy-orange hover:text-white disabled:opacity-50"
              >
                {s.time} {s.recommendedQuietHour ? '★' : ''}
              </button>
            ))}
          </div>
          {!crewId && slots.length > 0 && (
            <p className="text-[11px] text-amber-700">Create or join a Crew in the Crew tab to book with coins.</p>
          )}
        </div>
      )}
    </div>
  );
}
