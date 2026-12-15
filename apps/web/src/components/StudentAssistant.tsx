'use client';
import { useState, type FormEvent } from 'react';
import { MAX_ORDERS } from '@pocketloop/shared';
import { apiFetch, errorMessage, formatInr } from '@/lib/api';
import type { AgentOption, CrewsResponse, CrewSummary, DineoutRestaurant, DineoutSlot } from '@/lib/types';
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
    clarificationQuestion?: string | null;
    entities?: Record<string, unknown>;
  };
  actionStatus: string;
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

export function StudentAssistant() {
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastOptions, setLastOptions] = useState<AgentOption[]>([]);
  const [selectedOption, setSelectedOption] = useState<AgentOption | null>(null);
  const [joinTarget, setJoinTarget] = useState<AgentOption | null>(null);
  const [lastMaxPricePaise, setLastMaxPricePaise] = useState<number | null>(null);
  const [lastDiet, setLastDiet] = useState<string | null>(null);
  const [lastSearchPrompt, setLastSearchPrompt] = useState<string | null>(null);

  const appendTurn = (turn: Omit<ChatTurn, 'id'>) =>
    setTurns((prev) => [...prev, { ...turn, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }]);

  const runPrompt = async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || loading) return;
    setError(null);
    appendTurn({ role: 'user', text: prompt });
    setInput('');

    // Multi-turn follow-up: "choose the first/second/third one"
    const ordinalMatch = prompt.toLowerCase().match(/\b(first|second|third|1st|2nd|3rd)\b/);
    if (ordinalMatch && lastOptions.length > 0 && /choose|pick|select|take/.test(prompt.toLowerCase())) {
      const idxMap: Record<string, number> = { first: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2 };
      const idx = idxMap[ordinalMatch[1] ?? 'first'] ?? 0;
      const picked = lastOptions[idx];
      if (picked) {
        setSelectedOption(picked);
        setJoinTarget(picked);
        appendTurn({
          role: 'assistant',
          text: `Selected ${picked.name} from ${picked.restaurantName} (${formatInr(picked.pooledTotalPaise)} pooled). Review and confirm in the sheet to join.`,
        });
        return;
      }
    }

    // Multi-turn follow-up: "join this pool"
    if (/^join\s+(this|the)\s+pool\b/i.test(prompt)) {
      const target = selectedOption ?? lastOptions[0];
      if (target) {
        setJoinTarget(target);
        appendTurn({
          role: 'assistant',
          text: `Opening pool confirmation for ${target.name} (${target.restaurantName}).`,
        });
        return;
      }
    }

    // Multi-turn follow-up: "how many joined?" -> authenticated POOL_STATUS
    let effectivePrompt = prompt;
    if (/how many joined/i.test(prompt)) {
      effectivePrompt = 'What is my pool status?';
    } else if (/show cheaper options/i.test(prompt)) {
      if (!lastSearchPrompt || !lastMaxPricePaise) {
        appendTurn({ role: 'assistant', text: 'Search for food first (e.g. "Veg dinner under Rs 150"), then I can find cheaper options.' });
        return;
      }
      const cheaperRupees = Math.max(50, Math.floor((lastMaxPricePaise * 0.8) / 100));
      const baseQuery = lastSearchPrompt.replace(/\bunder\s+(?:rs\.?|₹)?\s*\d+\b/i, '').trim() || 'Food';
      const dietPrefix = lastDiet && lastDiet !== 'ANY' && !new RegExp(lastDiet.replace('_', ' '), 'i').test(baseQuery)
        ? `${lastDiet === 'NON_VEG' ? 'Non-Veg' : 'Veg'} `
        : '';
      effectivePrompt = `${dietPrefix}${baseQuery} under Rs ${cheaperRupees}`;
    }

    setLoading(true);
    try {
      const res = await apiFetch<AgentExecuteResponse>('/agent/execute', {
        method: 'POST',
        body: JSON.stringify({ prompt: effectivePrompt }),
      });

      if (res.interpretation.intent === 'FOOD_SEARCH' && res.result) {
        const opts = Array.isArray((res.result as { options?: unknown }).options)
          ? ((res.result as { options: AgentOption[] }).options)
          : [];
        if (opts.length > 0) {
          setLastOptions(opts);
          setSelectedOption(opts[0] ?? null);
          setLastSearchPrompt(effectivePrompt);
          const entDiet = res.interpretation.entities?.diet;
          if (typeof entDiet === 'string') setLastDiet(entDiet);
          const cap = (res.result as { effectiveCapPaise?: unknown }).effectiveCapPaise;
          const maxP = typeof cap === 'number' && cap > 0 ? cap : opts.reduce((m, o) => Math.max(m, o.pooledTotalPaise), 0);
          if (maxP > 0) setLastMaxPricePaise(maxP);
        }
      }

      const summary =
        res.actionStatus === 'CLARIFICATION_REQUIRED'
          ? res.interpretation.clarificationQuestion || 'Could you share a bit more detail?'
          : res.actionStatus === 'CONFIRMATION_REQUIRED'
            ? `Please confirm ${res.confirmation?.action.replace('_', ' ').toLowerCase()} below.`
            : res.actionStatus === 'NO_ACTIVE_POOL'
              ? 'You do not have an active pool right now.'
              : `Completed ${res.interpretation.intent.replace('_', ' ').toLowerCase()}.`;

      appendTurn({ role: 'assistant', text: summary, response: res });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const confirmAction = async (confirmation: ConfirmationPayload) => {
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
        text: `Confirmed and completed ${confirmation.action.replace('_', ' ').toLowerCase()}.`,
        response: res,
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runPrompt(input);
  };

  return (
    <section className="space-y-3 rounded-2xl bg-white p-4 shadow-sw-card">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-swiggy-ink">Student Mode Assistant</h2>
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

      <div className="max-h-96 space-y-3 overflow-y-auto rounded-xl bg-swiggy-bg p-3">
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
                  {JSON.stringify(t.response.confirmation.parameters, null, 2)}
                </pre>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void confirmAction(t.response!.confirmation!)}
                  className="mt-2 rounded-lg bg-swiggy-orange px-3 py-1.5 text-xs font-bold text-white"
                >
                  Confirm Action
                </button>
              </div>
            )}

            {t.response?.actionStatus === 'COMPLETED' && t.response.result && (
              <ResultCard
                intent={t.response.interpretation.intent}
                result={t.response.result}
                onSelectOption={(o) => setJoinTarget(o)}
                onBookDineout={(booking) => {
                  void apiFetch<AgentExecuteResponse>('/agent/execute', {
                    method: 'POST',
                    body: JSON.stringify({ prompt: 'Book a Dineout table', dineoutBooking: booking }),
                  }).then((res) => {
                    appendTurn({
                      role: 'assistant',
                      text: `Please confirm your Dineout booking at ${booking.restaurantName} below.`,
                      response: res,
                    });
                  }).catch((e) => setError(errorMessage(e)));
                }}
              />
            )}
          </div>
        ))}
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

function ResultCard({
  intent,
  result,
  onSelectOption,
  onBookDineout,
}: {
  intent: string;
  result: Record<string, unknown>;
  onSelectOption: (o: AgentOption) => void;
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
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs shadow-sm">
        <p className="font-bold text-swiggy-ink">Weekly Budget</p>
        <p className="mt-1 text-swiggy-muted">
          Cap: <strong className="text-swiggy-ink">{formatInr(cap)}</strong> · Spent: {formatInr(spent)} · Remaining:{' '}
          <strong className="text-[#1BA672]">{formatInr(remaining)}</strong>
        </p>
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
    return (
      <div className="rounded-xl bg-white p-3 text-left text-xs shadow-sm">
        <p className="font-bold text-swiggy-ink">Active Pool ({String(result.status ?? 'OPEN')})</p>
        <p className="mt-1 text-swiggy-muted">
          Members joined: <strong className="text-[#1BA672]">{result.memberCount}/{MAX_ORDERS}</strong>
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

  return (
    <pre className="overflow-x-auto rounded-xl bg-white p-2.5 text-left text-[11px] text-swiggy-muted shadow-sm">
      {JSON.stringify(result, null, 2)}
    </pre>
  );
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
