import { world, rows, type J } from './helpers';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeBudget, PutBudgetSchema } from '../auth/budget';
import { consumeState, expirePending, peekPending, s256, startAuth } from '../auth/oauth';
import { parseCookies } from '../auth/session';
import { AgentInterpretBodySchema, AgentSearchBodySchema } from '../agent/routes';
import { agentSearch, type SearchDeps } from '../agent/search';
import { createMealLLM, geminiRoute, GeminiMealLLM, getLlmStatus, HttpJsonMealLLM, RuleBasedMealLLM, sanitizeLlmError, setActiveLlm } from '../agent/llm';
import { ConversationalIntentResponseSchema } from '@pocketloop/shared';
import { loadEnv, mcpFoodUrl, safeEndpoint } from '../config';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const json = { accept: 'application/json' };

function conversationOutput(intent = 'BUDGET_UPDATE') {
  return {
    intent,
    entities: {
      foodQuery: null, diet: null, maxPricePaise: null, budgetAmountPaise: 250000,
      restaurantQuery: null, restaurantId: null, poolId: null, fallback: null,
      coinAmount: null, bookingId: null, crewId: null, date: null, time: null, guestCount: null,
    },
    missingInformation: [],
    clarificationQuestion: null,
    response: 'I understood your request.',
    confidence: 0.82,
  };
}

test('OAuth: PKCE S256 + random single-use state; error callbacks and expiry end the attempt', async () => {
  const w = await world(0);
  const start = async () => (await w.app.inject({ method: 'GET', url: '/auth/start', headers: json })).json() as J;
  const a = new URL((await start()).authUrl);
  const b = new URL((await start()).authUrl);
  const sa = a.searchParams.get('state')!;
  assert.notEqual(sa, b.searchParams.get('state'), 'state is random per attempt');
  assert.ok(sa.length >= 24);
  const pend = peekPending(sa)!;
  assert.ok(pend.verifier.length >= 43, 'verifier meets RFC 7636 minimum length');
  assert.match(s256(pend.verifier), /^[A-Za-z0-9_-]{43}$/);

  const code = a.searchParams.get('code');
  const ok = await w.app.inject({ method: 'GET', url: `/callback?code=${code}&state=${sa}`, headers: json });
  assert.equal(ok.statusCode, 200);
  const replay = await w.app.inject({ method: 'GET', url: `/callback?code=${code}&state=${sa}`, headers: json });
  assert.equal(replay.statusCode, 400, 'state is single-use');
  assert.equal(replay.json().error, 'INVALID_OR_EXPIRED_STATE');

  // provider error callback consumes the state
  const c = new URL((await start()).authUrl).searchParams.get('state')!;
  const denied = await w.app.inject({ method: 'GET', url: `/callback?error=access_denied&state=${c}`, headers: json });
  assert.equal(denied.statusCode, 400);
  assert.equal(denied.json().error, 'OAUTH_DENIED');
  assert.equal(peekPending(c), undefined);

  // expired state is rejected
  const d = new URL((await start()).authUrl).searchParams.get('state')!;
  expirePending(d);
  assert.equal(consumeState(d), null);
  await w.close();
});

test('OAuth: stored token is encrypted under server_scope swiggy; users start with both consents OFF', async () => {
  const w = await world(0);
  const u = new URL(((await w.app.inject({ method: 'GET', url: '/auth/start', headers: json })).json() as J).authUrl);
  const r = await w.app.inject({ method: 'GET', url: `/callback?code=${u.searchParams.get('code')}&state=${u.searchParams.get('state')}`, headers: json });
  const me = r.json().user as J;
  assert.equal(me.poolConsent, false);
  assert.equal(me.crewConsent, false);
  assert.equal(me.verified, false);
  const t = await rows(w.db, 'SELECT server_scope, ciphertext FROM tokens');
  assert.equal(t.length, 1);
  assert.equal(t[0]!.server_scope, 'swiggy');
  assert.ok(!String(t[0]!.ciphertext).includes('mock_access_'), 'plaintext token is not stored');
  // unverified / unconsented => 403 on pool and crew operations
  const h = { 'x-test-user-id': me.id };
  const pool = await w.app.inject({ method: 'POST', url: '/pools/join', headers: h, payload: { restaurantId: 'rst_gate1_tiffins', items: [{ itemId: 'i', name: 'n', quantity: 1, pricePaise: 100 }], fallback: 'SOLO' } });
  assert.equal(pool.statusCode, 403);
  assert.equal(pool.json().error, 'CONSENT_OR_VERIFICATION_REQUIRED');
  await w.close();
});

test('auth: x-test-user-id only works in test/mock; tool routes need auth outside mock', async () => {
  const w = await world(1);
  assert.equal((await w.http('GET', '/me', 'u1')).status, 200);
  assert.equal((await w.http('GET', '/tools/status', 'u1')).status, 200);
  const prev = { n: process.env.NODE_ENV, m: process.env.SWIGGY_MODE };
  try {
    process.env.NODE_ENV = 'production'; process.env.SWIGGY_MODE = 'live';
    assert.equal((await w.http('GET', '/me', 'u1')).status, 401, 'header ignored outside test/mock');
    const anon = await w.app.inject({ method: 'GET', url: '/tools/logs' });
    assert.equal(anon.statusCode, 401, '/tools/logs requires auth in live mode');
    assert.equal((await w.app.inject({ method: 'GET', url: '/tools/status' })).statusCode, 401);
  } finally {
    process.env.NODE_ENV = prev.n; process.env.SWIGGY_MODE = prev.m;
  }
  await w.close();
});

test('auth: a malformed cookie escape is a 401, not a 500', async () => {
  assert.doesNotThrow(() => parseCookies('pl_session=%E0%A4%A'));
  const w = await world(0);
  const r = await w.app.inject({ method: 'GET', url: '/me', headers: { cookie: 'pl_session=%E0%A4%A' } });
  assert.equal(r.statusCode, 401);
  await w.close();
});

test('budget: Monday-in-IST week, derived spend excludes CANCELLED/REFUNDED and follows refunds', async () => {
  const w = await world(1);
  const put = await w.http('PUT', '/budget', 'u1', { amountPaise: 70000, weekStart: '2026-12-16' }); // a Wednesday
  assert.equal(put.status, 200);
  assert.equal(put.body.weekStart, '2026-12-14');
  const now = new Date('2026-12-16T05:00:00Z'); // Wed 10:30 IST => 5 dinners left (incl. today)
  const ins = (id: string, total: number, state: string, at: string) =>
    w.db.run("INSERT INTO orders (id,user_id,member_id,total_paise,mode,state,created_at) VALUES (?, 'u1', NULL, ?, 'POOL', ?, ?)", [id, total, state, at]);
  await ins('o1', 10000, 'PAID', '2026-12-15T10:00:00Z');
  await ins('o2', 5000, 'CANCELLED', '2026-12-15T10:00:00Z');
  await ins('o3', 7000, 'REFUNDED', '2026-12-15T10:00:00Z');
  await ins('o4', 9999, 'PAID', '2026-12-13T18:00:00Z'); // Sun 23:30 IST: previous week
  await ins('o5', 1000, 'PAID', '2026-12-13T19:00:00Z'); // Mon 00:30 IST: in week
  let b = await computeBudget(w.db, 'u1', undefined, now);
  assert.equal(b.weekStart, '2026-12-14');
  assert.equal(b.spentPaise, 11000);
  assert.equal(b.remainingPaise, 59000);
  assert.equal(b.suggestedMealCapPaise, Math.floor(59000 / 5));
  await w.db.run("UPDATE orders SET state = 'REFUNDED' WHERE id = 'o1'");
  b = await computeBudget(w.db, 'u1', undefined, now);
  assert.equal(b.spentPaise, 1000);
  assert.equal(b.suggestedMealCapPaise, Math.floor(69000 / 5));
  assert.equal((await rows(w.db, "SELECT name FROM sqlite_master WHERE name = 'budgets'")).length, 1);
  assert.ok(!Object.keys((await rows(w.db, 'SELECT * FROM budgets'))[0]!).includes('spent_paise'), 'spend is never stored');
  await w.close();
});

test('budget: validation (real dates, integer paise, sane maximum)', () => {
  assert.ok(PutBudgetSchema.safeParse({ amountPaise: 1000, weekStart: '2026-12-14' }).success);
  assert.ok(!PutBudgetSchema.safeParse({ amountPaise: 1000, weekStart: '2026-02-31' }).success, 'Feb 31 is not a date');
  assert.ok(!PutBudgetSchema.safeParse({ amountPaise: 10.5 }).success);
  assert.ok(!PutBudgetSchema.safeParse({ amountPaise: -1 }).success);
  assert.ok(!PutBudgetSchema.safeParse({ amountPaise: 1e15 }).success);
});

/* ---------------- agent ---------------- */

/** Stub gateway: one OPEN restaurant, one in-stock veg item; delivery fee configurable. */
function stubDeps(deliveryFee: number, budgetRows: { amount?: number } = {}): { deps: Promise<SearchDeps>; calls: string[]; world: ReturnType<typeof world> } {
  const calls: string[] = [];
  const wp = world(1);
  let cartItem: string | undefined;
  const gateway = {
    async callAsLlm(_u: string, _s: string, tool: string, args: Record<string, unknown>) {
      calls.push(tool);
      switch (tool) {
        case 'get_addresses': return { addresses: [{ address_id: 'a1', gate: 'Main Gate', isDefault: true }] };
        case 'search_restaurants': return { restaurants: [
          { restaurantId: 'r_open', name: 'Open Place', cuisines: ['Indian'], availabilityStatus: 'OPEN' },
          { restaurantId: 'r_closed', name: 'Closed Place', cuisines: ['Indian'], availabilityStatus: 'CLOSED' },
        ] };
        case 'get_restaurant_menu':
          if (args.restaurantId === 'r_closed') throw new Error('closed restaurants must never be queried');
          return { restaurantId: 'r_open', availabilityStatus: 'OPEN', hasMore: false, items: [
            { menu_item_id: 'm1', name: 'Veg Thali', pricePaise: 9000, veg: true, inStock: true, category: 'Main' },
            { menu_item_id: 'm2', name: 'Chicken Roll', pricePaise: 8000, veg: false, inStock: true, category: 'Main' },
            { menu_item_id: 'm3', name: 'Sold Out Dosa', pricePaise: 5000, veg: true, inStock: false, category: 'Main' },
          ] };
        case 'update_food_cart': { const it = (args.items as J[])[0]; cartItem = it?.menu_item_id; return {}; }
        case 'get_food_cart': {
          const price = cartItem === 'm1' ? 9000 : 8000;
          return { restaurantId: 'r_open', items: [{ menu_item_id: cartItem }], pricing: { item_total: price, delivery_fee: deliveryFee, platform_fee: 600, taxes: 450, discount: 0, to_pay: price + deliveryFee + 600 + 450 } };
        }
        default: throw new Error(`unexpected tool ${tool}`);
      }
    },
  };
  const deps = wp.then(async (w) => {
    if (budgetRows.amount !== undefined) {
      const b = await computeBudget(w.db, 'u1');
      await w.db.run('INSERT INTO budgets (user_id, week_start, amount_paise) VALUES (?, ?, ?)', ['u1', b.weekStart, budgetRows.amount]);
    }
    return { db: w.db, gateway, llm: new RuleBasedMealLLM() } as SearchDeps;
  });
  return { deps, calls, world: wp };
}

test('agent: ONLY OPEN + in-stock + diet-matching items are priced; cart total is enforced against the cap', async () => {
  const s = stubDeps(2500);
  const r = await agentSearch(await s.deps, 'u1', { prompt: 'veg dinner under Rs 200' });
  assert.equal(r.status, 'OK');
  assert.deepEqual(r.options.map((o) => o.menuItemId), ['m1']);
  assert.ok(r.options.every((o) => o.soloTotalPaise <= (r.effectiveCapPaise ?? 0) && o.soloTotalPaise <= 100000));
  assert.ok(!s.calls.includes('place_food_order'));
  assert.equal(s.calls.at(-1), 'update_food_cart', 'cart is cleaned up at the end');
  await (await s.world).close();
});

test('agent: free-delivery member gets no second Rs 10 off and is flagged COINS_ONLY', async () => {
  const free = await agentSearch(await stubDeps(0).deps, 'u1', { prompt: 'veg dinner under Rs 200' });
  const o = free.options[0]!;
  assert.equal(o.freeDeliveryMember, true);
  assert.equal(o.pooledTotalPaise, o.soloTotalPaise);
  assert.equal(o.rewardTier, 'COINS_ONLY');
  const paid = await agentSearch(await stubDeps(2500).deps, 'u1', { prompt: 'veg dinner under Rs 200' });
  const p = paid.options[0]!;
  assert.equal(p.freeDeliveryMember, false);
  assert.equal(p.pooledTotalPaise, p.soloTotalPaise - 1000);
  assert.equal(p.rewardTier, 'DISCOUNT_AND_COINS');
});

test('agent: over-budget returns the cheapest valid option with overByPaise; no stock/diet match is NO_MATCH', async () => {
  const over = await agentSearch(await stubDeps(2500).deps, 'u1', { prompt: 'veg dinner under Rs 50' });
  assert.equal(over.status, 'OVER_BUDGET');
  assert.equal(over.nearestOverBudgetOption!.overByPaise, over.nearestOverBudgetOption!.soloTotalPaise - 5000);
  assert.equal(over.options.length, 0);
  const none = stubDeps(2500);
  const deps = await none.deps;
  const orig = deps.gateway.callAsLlm.bind(deps.gateway);
  (deps.gateway as any).callAsLlm = async (u: string, s: 'food', t: string, a: J, c?: string) => {
    const r = (await orig(u, s, t, a, c)) as J;
    return t === 'get_restaurant_menu' ? { ...r, items: r.items.map((i: J) => ({ ...i, inStock: false })) } : r;
  };
  assert.equal((await agentSearch(deps, 'u1', { prompt: 'veg dinner under Rs 500' })).status, 'NO_MATCH');
});

test('agent: ambiguous ask -> one clarifying question and no Swiggy calls', async () => {
  const s = stubDeps(2500);
  const r = await agentSearch(await s.deps, 'u1', { prompt: 'hungry' });
  assert.equal(r.status, 'CLARIFICATION_NEEDED');
  assert.ok(r.clarificationQuestion);
  assert.equal(s.calls.length, 0);
});

test('agent: a used-up saved budget caps at 0 (OVER_BUDGET), it does not lift the cap', async () => {
  const s = stubDeps(2500, { amount: 5000 });
  const deps = await s.deps; // budget row is inserted while the deps are built
  const w = await s.world;
  const b = await computeBudget(w.db, 'u1');
  await w.db.run("INSERT INTO orders (id,user_id,member_id,total_paise,mode,state,created_at) VALUES ('ox','u1',NULL,5000,'POOL','PAID',?)", [new Date().toISOString()]);
  const r = await agentSearch(deps, 'u1', { prompt: 'dinner' });
  assert.equal(b.hasBudget, true);
  assert.equal(r.effectiveCapPaise, 0);
  assert.equal(r.status, 'OVER_BUDGET');
});

test('agent routes: deliverBy must be HH:mm and a zero price is rejected', () => {
  assert.ok(AgentSearchBodySchema.safeParse({ prompt: 'x', deliverBy: '20:30' }).success);
  assert.ok(!AgentSearchBodySchema.safeParse({ prompt: 'x', deliverBy: 'whenever' }).success);
  assert.ok(!AgentSearchBodySchema.safeParse({ prompt: 'x', maxPricePaise: 0 }).success);
  assert.ok(AgentInterpretBodySchema.safeParse({ prompt: 'set my budget' }).success);
  assert.ok(!AgentInterpretBodySchema.safeParse({ prompt: ' ' }).success);
  assert.ok(!AgentInterpretBodySchema.safeParse({ prompt: 'set my budget', userId: 'u1' }).success);
});

test('conversation intent: rule-based provider recognizes all supported intent types and requests missing details', async () => {
  const llm = new RuleBasedMealLLM();
  const cases = [
    ['Veg dinner under Rs 150', 'FOOD_SEARCH'],
    ['How much budget do I have left?', 'BUDGET_QUERY'],
    ['Set my weekly budget to Rs 2000', 'BUDGET_UPDATE'],
    ['Start a pool for veg dinner', 'POOL_CREATE'],
    ['What is the status of my pool?', 'POOL_STATUS'],
    ['Cancel my pool', 'POOL_CANCEL'],
    ['How many coins do I have?', 'COIN_BALANCE'],
    ['Redeem 10 coins for booking BOOK-1', 'COIN_REDEEM'],
    ['Find Dineout restaurants near campus', 'DINEOUT_SEARCH'],
    ['Book a table at Cafe Alpha on 2026-09-10 for 2 guests', 'DINEOUT_BOOKING'],
    ['Hi, thanks!', 'GENERAL_CHAT'],
    ['Make it happen', 'CLARIFICATION'],
  ] as const;
  for (const [prompt, expectedIntent] of cases) {
    const response = await llm.interpretConversation(prompt);
    assert.equal(response.intent, expectedIntent, prompt);
    assert.ok(ConversationalIntentResponseSchema.safeParse(response).success);
  }

  const missingBudgetAmount = {
    ...conversationOutput(),
    entities: { ...conversationOutput().entities, budgetAmountPaise: null },
    requiresConfirmation: true,
  };
  assert.ok(!ConversationalIntentResponseSchema.safeParse(missingBudgetAmount).success);
  assert.ok(ConversationalIntentResponseSchema.safeParse({
    ...missingBudgetAmount,
    missingInformation: ['budgetAmountPaise'],
    clarificationQuestion: 'What weekly budget would you like to set?',
  }).success);
  assert.ok(!ConversationalIntentResponseSchema.safeParse({
    ...conversationOutput('DINEOUT_BOOKING'),
    requiresConfirmation: true,
  }).success);

  const pool = await llm.interpretConversation('Start a pool for veg dinner');
  assert.deepEqual(pool.missingInformation, ['fallback']);
  assert.ok(pool.clarificationQuestion);
  assert.equal(pool.requiresConfirmation, true);
  assert.equal((await llm.interpretConversation('Cancel my pool')).requiresConfirmation, true);
  assert.equal((await llm.interpretConversation('How many coins do I have?')).requiresConfirmation, false);

  const spentCoins = await llm.interpretConversation('Spend 10 coins');
  assert.equal(spentCoins.intent, 'COIN_REDEEM');
  assert.ok(spentCoins.missingInformation.includes('crewId'));
  assert.ok(!spentCoins.missingInformation.includes('bookingId'));

  for (const prompt of ['Redeem 0 coins', 'Redeem 1000001 coins']) {
    const invalidCoins = await llm.interpretConversation(prompt);
    assert.equal(invalidCoins.entities.coinAmount, null);
    assert.ok(invalidCoins.missingInformation.includes('coinAmount'));
    assert.ok(invalidCoins.clarificationQuestion);
  }

  for (const guestCount of [0, 21]) {
    const invalidGuests = await llm.interpretConversation(
      `Book a table at Cafe Alpha on 2026-12-19 at 7:30 pm for ${guestCount} guests`,
    );
    assert.equal(invalidGuests.entities.guestCount, null);
    assert.ok(invalidGuests.missingInformation.includes('guestCount'));
    assert.ok(invalidGuests.clarificationQuestion);
  }

  const paneer = await llm.interpretConversation('Paneer tikka under Rs 150');
  assert.equal(paneer.entities.foodQuery, 'Paneer tikka');
});

test('conversation intent: both configured LLM providers validate structured output and fall back safely', async () => {
  const output = conversationOutput();
  const openAiBodies: string[] = [];
  const openAi = new HttpJsonMealLLM({
    apiKey: 'k',
    fetchImpl: (async (_url: unknown, init: RequestInit) => {
      openAiBodies.push(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }), { status: 200 });
    }) as typeof fetch,
  });
  const openAiResult = await openAi.interpretConversation('Set my budget to Rs 2500');
  assert.equal(openAiResult.intent, 'BUDGET_UPDATE');
  assert.equal(openAiResult.requiresConfirmation, true);
  assert.equal(openAi.status().lastLlmStatus, 'live');
  assert.ok(!openAiBodies.join('').includes('userId'));

  const gemini = new GeminiMealLLM({
    apiKey: 'gk',
    fetchImpl: (async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }],
    }), { status: 200 })) as typeof fetch,
  });
  const geminiResult = await gemini.interpretConversation('Set my budget to Rs 2500');
  assert.equal(geminiResult.intent, 'BUDGET_UPDATE');
  assert.equal(geminiResult.requiresConfirmation, true);
  assert.equal(gemini.status().lastLlmStatus, 'live');

  const invalid = new HttpJsonMealLLM({
    apiKey: 'k',
    fetchImpl: (async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ ...output, intent: 'DELETE_ACCOUNT' }) } }],
    }), { status: 200 })) as typeof fetch,
  });
  assert.equal((await invalid.interpretConversation('Set my budget to Rs 2500')).intent, 'BUDGET_UPDATE');
  assert.equal(invalid.status().lastLlmStatus, 'fallback');
});

test('POST /agent/interpret: authenticated classification only, with no budget mutation', async () => {
  const w = await world(1);
  const anonymous = await w.app.inject({ method: 'POST', url: '/agent/interpret', payload: { prompt: 'Set my weekly budget to Rs 2500' } });
  assert.equal(anonymous.statusCode, 401);

  const before = await w.http('GET', '/budget', 'u1');
  const interpreted = await w.http('POST', '/agent/interpret', 'u1', { prompt: 'Set my weekly budget to Rs 2500' });
  assert.equal(interpreted.status, 200);
  assert.equal(interpreted.body.intent, 'BUDGET_UPDATE');
  assert.equal(interpreted.body.requiresConfirmation, true);
  const after = await w.http('GET', '/budget', 'u1');
  assert.deepEqual(after.body, before.body);
  await w.close();
});

test('LLM: sees only the typed prompt / minimal fields; clarification stays deterministic', async () => {
  const bodies: string[] = [];
  const fetchImpl = (async (_u: unknown, init: RequestInit) => {
    bodies.push(String(init.body));
    const content = JSON.stringify(bodies.length === 1
      ? { maxPricePaise: 0, diet: null, craving: null, deliverBy: null, needsClarification: true, clarificationQuestion: null }
      : { orderedOptionIds: ['b', 'a', 'ghost'] });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  }) as typeof fetch;
  const llm = new HttpJsonMealLLM({ apiKey: 'k', fetchImpl });
  // LLM claims "clarify" and price 0, but the prompt carries a clear clue -> no clarification, price ignored
  const intent = await llm.parseIntent('veg biryani under Rs 120', {});
  assert.equal(intent.needsClarification, false);
  assert.equal(intent.maxPricePaise, 12000);
  const cands = [
    { optionId: 'a', name: 'A', restaurantName: 'R', veg: true, soloTotalPaise: 1, pooledTotalPaise: 1, userId: 'SECRET', address: 'SECRET', token: 'SECRET' },
    { optionId: 'b', name: 'B', restaurantName: 'R', veg: true, soloTotalPaise: 2, pooledTotalPaise: 2 },
  ] as any;
  const order = await llm.rankOptions(intent, cands);
  assert.deepEqual(order, ['b', 'a']);
  assert.ok(!bodies.join('').includes('SECRET'), 'no extra fields leave the process');
  assert.ok(!/userId|address|latitude|token/i.test(bodies.join('')));
});

test('Gemini LLM: minimal payload only, strict JSON, endpoint/config, graceful fallback', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const gem = (obj: unknown, status = 200) => (async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] } }] }), { status });
  }) as typeof fetch;

  const llm = new GeminiMealLLM({ apiKey: 'gk', fetchImpl: gem({ maxPricePaise: null, diet: null, craving: 'dosa', deliverBy: null, needsClarification: false, clarificationQuestion: null }) });
  const intent = await llm.parseIntent('veg dosa under Rs 120', { hasBudget: true });
  assert.equal(intent.maxPricePaise, 12000);
  assert.equal(calls[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent');
  const b0 = JSON.parse(String(calls[0]!.init.body));
  assert.deepEqual(b0.generationConfig, { responseMimeType: 'application/json', temperature: 0.1 });
  assert.ok(calls[0]!.init.signal, 'has a timeout signal');
  assert.deepEqual(JSON.parse(b0.contents[0].parts[0].text), { text: 'veg dosa under Rs 120', hasBudget: true });

  // rank: extra fields stripped, only the six allowed keys leave the process
  calls.length = 0;
  const rl = new GeminiMealLLM({ apiKey: 'gk', model: 'gemini-x', fetchImpl: gem({ orderedOptionIds: ['b', 'ghost', 'a'] }) });
  const cands = [
    { optionId: 'a', name: 'A', restaurantName: 'R', veg: true, soloTotalPaise: 1, pooledTotalPaise: 1, userId: 'SECRET', address: 'SECRET', latitude: 12.3, token: 'SECRET' },
    { optionId: 'b', name: 'B', restaurantName: 'R', veg: false, soloTotalPaise: 2, pooledTotalPaise: 2 },
  ] as any;
  const order = await rl.rankOptions({ diet: 'ANY', needsClarification: false }, cands);
  assert.deepEqual(order, ['b', 'a']);
  assert.match(calls[0]!.url, /models\/gemini-x:generateContent$/);
  const sent = String(calls[0]!.init.body);
  assert.ok(!/SECRET|userId|address|latitude|token|12\.3/.test(sent), 'zero PII leaked');
  assert.ok(!sent.includes('gk'), 'api key is not in the body');
  const payload = JSON.parse(JSON.parse(sent).contents[0].parts[0].text);
  assert.deepEqual(Object.keys(payload).sort(), ['candidates', 'intent']);
  for (const c of payload.candidates) assert.deepEqual(Object.keys(c).sort(), ['name', 'optionId', 'pooledTotalPaise', 'restaurantName', 'soloTotalPaise', 'veg']);

  // fallbacks: HTTP error, non-JSON, schema-invalid, network throw
  const rb = new RuleBasedMealLLM();
  const expected = await rb.parseIntent('veg dinner under Rs 130');
  for (const f of [gem({}, 500), gem('not json {'), gem({ diet: 'MAYBE' }), (async () => { throw new Error('offline'); }) as unknown as typeof fetch]) {
    const g = new GeminiMealLLM({ apiKey: 'gk', fetchImpl: f });
    assert.deepEqual(await g.parseIntent('veg dinner under Rs 130'), expected);
    assert.deepEqual(await g.rankOptions(expected, cands), await rb.rankOptions(expected, cands));
  }
});

test('LLM factory: Gemini only outside test env and with a key', () => {
  assert.ok(createMealLLM({ NODE_ENV: 'test', GEMINI_API_KEY: 'k' }) instanceof RuleBasedMealLLM);
  assert.ok(createMealLLM({ NODE_ENV: 'development' }) instanceof RuleBasedMealLLM);
  assert.ok(createMealLLM({ NODE_ENV: 'development', GEMINI_API_KEY: 'k' }) instanceof GeminiMealLLM);
  assert.ok(createMealLLM({ LLM_API_KEY: 'k' }) instanceof GeminiMealLLM);
});


/* ------------------------------------------------------------------ patch: env loading, Gemini key routing, status */

const AI_STUDIO_KEY = 'AIzaSyDUMMY-studio-key_1234567890abcdef';
const VERTEX_KEY = 'AQ.Ab8RN6DUMMY-vertex_express.key1234567890';

test('Gemini routing: AIzaSy keys use AI Studio (header), AQ. keys use Vertex AI Express (?key=); same zero-PII contract', async () => {
  const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
  const ok = (async (url: unknown, init: RequestInit) => {
    seen.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ orderedOptionIds: ['b', 'a'] }) }] } }] }), { status: 200 });
  }) as typeof fetch;
  const cands = [
    { optionId: 'a', name: 'A', restaurantName: 'R', veg: true, soloTotalPaise: 1, pooledTotalPaise: 1, userId: 'SECRET', address: 'SECRET' },
    { optionId: 'b', name: 'B', restaurantName: 'R', veg: true, soloTotalPaise: 2, pooledTotalPaise: 2 },
  ] as any;
  const intent = { diet: 'ANY' as const, needsClarification: false };

  // pure routing
  const studio = geminiRoute(AI_STUDIO_KEY);
  assert.equal(studio.endpoint, 'ai-studio');
  assert.equal(studio.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent');
  assert.equal(studio.headers['x-goog-api-key'], AI_STUDIO_KEY);
  assert.ok(!studio.url.includes(AI_STUDIO_KEY), 'AI Studio key never goes in the URL');
  const vertex = geminiRoute(VERTEX_KEY, 'gemini-x');
  assert.equal(vertex.endpoint, 'vertex-express');
  assert.equal(vertex.url, `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-x:generateContent?key=${encodeURIComponent(VERTEX_KEY)}`);
  assert.equal(vertex.headers['x-goog-api-key'], undefined, 'Vertex Express key is not sent as a header');

  // end to end through the class: identical body contract on both routes
  for (const key of [AI_STUDIO_KEY, VERTEX_KEY]) {
    seen.length = 0;
    const llm = new GeminiMealLLM({ apiKey: key, fetchImpl: ok });
    assert.deepEqual(await llm.rankOptions(intent, cands), ['b', 'a']);
    const call = seen[0]!;
    assert.match(call.url, key === VERTEX_KEY ? /^https:\/\/aiplatform\.googleapis\.com\/v1\/publishers\/google\/models\/gemini-2\.5-flash-lite:generateContent\?key=/ : /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash-lite:generateContent$/);
    assert.ok(!call.body.includes(key), 'key is never in the body');
    assert.ok(!/SECRET|userId|address/.test(call.body), 'zero PII in the payload');
    const b = JSON.parse(call.body);
    assert.deepEqual(Object.keys(JSON.parse(b.contents[0].parts[0].text)).sort(), ['candidates', 'intent']);
    assert.deepEqual(b.generationConfig, { responseMimeType: 'application/json', temperature: 0.1 });
    assert.equal(llm.status().llmEndpoint, key === VERTEX_KEY ? 'vertex-express' : 'ai-studio');
    assert.equal(llm.status().lastLlmStatus, 'live');
  }

  // factory selects Gemini for both key styles
  assert.ok(createMealLLM({ NODE_ENV: 'development', GEMINI_API_KEY: VERTEX_KEY }) instanceof GeminiMealLLM);
  assert.ok(createMealLLM({ NODE_ENV: 'development', GEMINI_API_KEY: AI_STUDIO_KEY }) instanceof GeminiMealLLM);
});

test('LLM status: live vs fallback, sanitized HTTP/network reasons, never leaks the key', async () => {
  const cands = [{ optionId: 'a', name: 'A', restaurantName: 'R', veg: true, soloTotalPaise: 1, pooledTotalPaise: 1 }];
  const intent = { diet: 'ANY' as const, needsClarification: false };
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const good = { candidates: [{ content: { parts: [{ text: JSON.stringify({ orderedOptionIds: ['a'] }) }] } }] };

  for (const key of [AI_STUDIO_KEY, VERTEX_KEY]) {
    // untouched: configured but idle
    const llm0 = new GeminiMealLLM({ apiKey: key, fetchImpl: reply(200, good) });
    assert.equal(llm0.status().lastLlmStatus, 'none');
    assert.equal(llm0.status().llmProvider, 'gemini');
    assert.equal(llm0.status().llmModel, 'gemini-2.5-flash-lite');

    // HTTP 400 whose message echoes the key: status + reason survive, key does not
    const bad = new GeminiMealLLM({ apiKey: key, fetchImpl: reply(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: `API key not valid: ${key}. Please pass a valid API key.` } }) });
    await bad.rankOptions(intent, cands);
    const st = bad.status();
    assert.equal(st.lastLlmStatus, 'fallback');
    assert.match(st.lastLlmError!, /HTTP 400/);
    assert.match(st.lastLlmError!, /INVALID_ARGUMENT/);
    assert.ok(!JSON.stringify(st).includes(key), 'status never contains the key');
    assert.ok(!/AIza|AQ\./.test(JSON.stringify(st)), 'nothing key-shaped survives');

    // network error that embeds the request URL (Vertex puts the key there)
    const neterr = new GeminiMealLLM({ apiKey: key, fetchImpl: (async () => { throw new Error(`fetch failed https://x.test/v1/m:generateContent?key=${key}`); }) as unknown as typeof fetch });
    await neterr.parseIntent('veg dinner under Rs 130');
    assert.equal(neterr.status().lastLlmStatus, 'fallback');
    assert.ok(!JSON.stringify(neterr.status()).includes(key));
    assert.match(neterr.status().lastLlmError!, /fetch failed/);

    // recovers: a later good answer flips back to live and clears the error
    let fail = true;
    const flaky = new GeminiMealLLM({ apiKey: key, fetchImpl: (async () => (fail ? new Response('{}', { status: 503 }) : new Response(JSON.stringify(good), { status: 200 }))) as unknown as typeof fetch });
    await flaky.rankOptions(intent, cands);
    assert.equal(flaky.status().lastLlmStatus, 'fallback');
    assert.match(flaky.status().lastLlmError!, /HTTP 503/);
    fail = false;
    await flaky.rankOptions(intent, cands);
    assert.equal(flaky.status().lastLlmStatus, 'live');
    assert.equal(flaky.status().lastLlmError, null);
  }

  assert.equal(new RuleBasedMealLLM().status().lastLlmStatus, 'disabled');
  assert.equal(new RuleBasedMealLLM().status().llmProvider, 'rule-based');
  assert.ok(!sanitizeLlmError(`boom ?key=${VERTEX_KEY}&alt=json x-goog-api-key: ${AI_STUDIO_KEY} Bearer abc.def`).match(/AQ\.|AIza|abc\.def/));
  assert.ok(sanitizeLlmError('x'.repeat(1000)).length <= 200);
});

test('GET /tools/status reports AI engine + Swiggy MCP mode (mock fixtures, no secrets)', async () => {
  const w = await world(1);
  try {
    // default test engine is rule-based
    let r = await w.http('GET', '/tools/status', 'u1');
    assert.equal(r.status, 200);
    for (const k of ['llmProvider', 'llmModel', 'lastLlmStatus', 'lastLlmError', 'swiggyMode', 'mcpConnected']) assert.ok(k in r.body, `${k} present`);
    assert.equal(r.body.llmProvider, 'rule-based');
    assert.equal(r.body.lastLlmStatus, 'disabled');
    assert.equal(r.body.swiggyMode, 'mock');
    assert.equal(r.body.mcpConnected, false);
    assert.equal(r.body.mcpEndpoints, null);
    assert.equal(r.body.mode, 'mock', 'existing gateway fields are unchanged');
    assert.deepEqual(r.body.flags, { allowRealOrders: false, allowRealBookings: false });

    // a Gemini engine that fails with a 403 shows up as a sanitized fallback
    const llm = new GeminiMealLLM({ apiKey: VERTEX_KEY, fetchImpl: (async () => new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: `blocked ${VERTEX_KEY}` } }), { status: 403 })) as unknown as typeof fetch });
    setActiveLlm(llm);
    await llm.parseIntent('veg dinner under Rs 130');
    r = await w.http('GET', '/tools/status', 'u1');
    assert.equal(r.body.llmProvider, 'gemini');
    assert.equal(r.body.llmEndpoint, 'vertex-express');
    assert.equal(r.body.lastLlmStatus, 'fallback');
    assert.match(r.body.lastLlmError, /HTTP 403.*PERMISSION_DENIED/);
    assert.ok(!r.raw.includes(VERTEX_KEY) && !/AQ\./.test(r.raw), 'API key never appears in the response');
    assert.equal(getLlmStatus().lastLlmStatus, 'fallback');
  } finally {
    setActiveLlm(new RuleBasedMealLLM());
    await w.close();
  }
});

test('Monorepo .env loading: apps/api/.env and root .env both load; shell vars and earlier files win; blanks ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pl-env-'));
  try {
    const apiEnv = join(dir, 'api.env');
    const rootEnv = join(dir, 'root.env');
    writeFileSync(apiEnv, 'GEMINI_API_KEY=from-api\nGEMINI_MODEL=\nONLY_API=1\n');
    writeFileSync(rootEnv, 'GEMINI_API_KEY=from-root\nGEMINI_MODEL=model-from-root\nSWIGGY_MODE=staging\nONLY_ROOT=2\n');
    const target: NodeJS.ProcessEnv = { SWIGGY_MODE: 'mock' }; // already exported in the shell
    const res = loadEnv([apiEnv, rootEnv, join(dir, 'missing.env')], target);
    assert.deepEqual(res.loaded, [apiEnv, rootEnv]);
    assert.equal(target.GEMINI_API_KEY, 'from-api', 'apps/api/.env beats root .env');
    assert.equal(target.GEMINI_MODEL, 'model-from-root', 'a blank value does not shadow a real one');
    assert.equal(target.SWIGGY_MODE, 'mock', 'exported shell vars are never overwritten');
    assert.equal(target.ONLY_API, '1');
    assert.equal(target.ONLY_ROOT, '2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP endpoint config: new SWIGGY_MCP_* names win, legacy names still work, display form strips secrets', () => {
  assert.equal(mcpFoodUrl({ SWIGGY_MCP_FOOD_URL: 'https://a.test/food', SWIGGY_FOOD_URL: 'https://b.test/food' } as NodeJS.ProcessEnv), 'https://a.test/food');
  assert.equal(mcpFoodUrl({ SWIGGY_FOOD_URL: 'https://b.test/food' } as NodeJS.ProcessEnv), 'https://b.test/food');
  assert.equal(mcpFoodUrl({} as NodeJS.ProcessEnv), 'https://mcp.swiggy.com/food');
  assert.equal(safeEndpoint('https://user:pw@mcp.swiggy.com/food/?token=abc#x'), 'https://mcp.swiggy.com/food');
});
