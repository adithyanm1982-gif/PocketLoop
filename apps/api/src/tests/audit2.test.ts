import { world, rows, type J } from './helpers';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { computeBudget, PutBudgetSchema } from '../auth/budget';
import { consumeState, expirePending, peekPending, s256, startAuth } from '../auth/oauth';
import { parseCookies, sessionCookie } from '../auth/session';
import { AgentExecuteBodySchema, AgentInterpretBodySchema, AgentSearchBodySchema } from '../agent/routes';
import { agentSearch, type SearchDeps } from '../agent/search';
import { createMealLLM, geminiRoute, GeminiMealLLM, getLlmStatus, HttpJsonMealLLM, RuleBasedMealLLM, sanitizeLlmError, setActiveLlm } from '../agent/llm';
import { ConversationalIntentResponseSchema } from '@pocketloop/shared';
import { loadEnv, mcpFoodUrl, safeEndpoint } from '../config';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const json = { accept: 'application/json' };

test('session cookies work across deployed web and API origins by default', () => {
  const original = {
    nodeEnv: process.env.NODE_ENV,
    swiggyMode: process.env.SWIGGY_MODE,
    cookieSameSite: process.env.COOKIE_SAMESITE,
  };
  try {
    process.env.NODE_ENV = 'production';
    process.env.SWIGGY_MODE = 'mock';
    delete process.env.COOKIE_SAMESITE;
    const productionCookie = sessionCookie('test');
    assert.match(productionCookie, /SameSite=None/);
    assert.match(productionCookie, /; Secure/);

    process.env.COOKIE_SAMESITE = 'lax';
    assert.match(sessionCookie('test'), /SameSite=Lax.*; Secure/);

    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SAMESITE;
    const localCookie = sessionCookie('test');
    assert.match(localCookie, /SameSite=Lax/);
    assert.doesNotMatch(localCookie, /; Secure/);
  } finally {
    if (original.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original.nodeEnv;
    if (original.swiggyMode === undefined) delete process.env.SWIGGY_MODE;
    else process.env.SWIGGY_MODE = original.swiggyMode;
    if (original.cookieSameSite === undefined) delete process.env.COOKIE_SAMESITE;
    else process.env.COOKIE_SAMESITE = original.cookieSameSite;
  }
});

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

test('Gemini conversation schema is supplied and valid structured output survives strict validation', async () => {
  const output = { ...conversationOutput('GENERAL_CHAT'), response: 'Gemini says hello.' };
  let requestBody: Record<string, any> | undefined;
  const llm = new GeminiMealLLM({
    apiKey: 'gk',
    fetchImpl: (async (_url: unknown, init: RequestInit) => {
      requestBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] }), { status: 200 });
    }) as typeof fetch,
  });

  const result = await llm.interpretConversation('Hi');
  assert.equal(result.response, 'Gemini says hello.');
  assert.equal(result.intent, 'GENERAL_CHAT');
  assert.equal(llm.status().interpretationStatus, 'live');
  assert.equal(requestBody?.generationConfig.responseMimeType, 'application/json');
  assert.equal(requestBody?.generationConfig.responseJsonSchema.type, 'object');
  assert.ok(requestBody?.generationConfig.responseJsonSchema.required.includes('entities'));
  assert.ok(requestBody?.generationConfig.responseJsonSchema.properties.entities.required.includes('foodQuery'));
});

test('Gemini conversational invalid JSON and schema mismatch remain strict fallbacks', async () => {
  const responseFor = (text: string) => (async () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text }] } }],
  }), { status: 200 })) as typeof fetch;

  const invalidJson = new GeminiMealLLM({ apiKey: 'gk', fetchImpl: responseFor('{not json') });
  await invalidJson.interpretConversation('Hi');
  assert.equal(invalidJson.status().interpretationStatus, 'fallback');
  assert.match(invalidJson.status().interpretationError ?? '', /JSON|position/i);

  const schemaMismatch = new GeminiMealLLM({ apiKey: 'gk', fetchImpl: responseFor(JSON.stringify({
    ...conversationOutput('GENERAL_CHAT'), entities: { foodQuery: null },
  })) });
  const result = await schemaMismatch.interpretConversation('Hi');
  assert.notEqual(result.response, 'Gemini says hello.');
  assert.equal(schemaMismatch.status().interpretationStatus, 'fallback');
  assert.ok(schemaMismatch.status().interpretationError);
});

test('Gemini planner success does not overwrite a failed interpretation status', async () => {
  let call = 0;
  const llm = new GeminiMealLLM({
    apiKey: 'gk',
    fetchImpl: (async () => {
      call += 1;
      const text = call === 1 ? '{bad json' : JSON.stringify({ steps: [], clarificationQuestion: null });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
    }) as typeof fetch,
  });

  await llm.interpretConversation('Hi');
  assert.equal(llm.status().lastLlmStatus, 'fallback');
  assert.equal(llm.status().interpretationStatus, 'fallback');
  assert.deepEqual(await llm.planReadOnlyTools('Hi'), { steps: [], clarificationQuestion: null });
  assert.equal(llm.status().planningStatus, 'live');
  assert.equal(llm.status().interpretationStatus, 'fallback');
  assert.equal(llm.status().lastLlmStatus, 'fallback');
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

test('POST /agent/execute: FOOD_SEARCH delegates to agentSearch with typed entities', async () => {
  const w = await world(1);
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  let cartItem: string | undefined;
  w.gw.callAsLlm = async (_userId, _server, tool, args) => {
    calls.push({ tool, args });
    switch (tool) {
      case 'get_addresses': return { addresses: [{ address_id: 'a1', gate: 'Main Gate', isDefault: true }] };
      case 'search_restaurants': return { restaurants: [{ restaurantId: 'r1', name: 'Cafe', cuisines: ['Indian'], availabilityStatus: 'OPEN' }] };
      case 'get_restaurant_menu': return {
        restaurantId: 'r1', availabilityStatus: 'OPEN', hasMore: false,
        items: [{ menu_item_id: 'm1', name: 'Veg Thali', pricePaise: 9000, veg: true, inStock: true, category: 'Main' }],
      };
      case 'update_food_cart': {
        const items = args.items as J[];
        cartItem = items[0]?.menu_item_id;
        return {};
      }
      case 'get_food_cart': return {
        restaurantId: 'r1',
        items: [{ menu_item_id: cartItem }],
        pricing: { item_total: 9000, delivery_fee: 1000, platform_fee: 600, taxes: 450, discount: 0, to_pay: 11050 },
      };
      default: throw new Error(`unexpected tool ${tool}`);
    }
  };
  try {
    const response = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Veg dinner under Rs 200' });
    assert.equal(response.status, 200);
    assert.equal(response.body.interpretation.intent, 'FOOD_SEARCH');
    assert.equal(response.body.actionStatus, 'COMPLETED');
    assert.equal(response.body.result.status, 'OK');
    assert.equal(response.body.result.effectiveCapPaise, 20000);
    assert.ok(calls.some((call) => call.tool === 'get_restaurant_menu' && call.args.veg === true));
    assert.ok(!calls.some((call) => call.tool === 'place_food_order'));
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: reads budget and wallet for the authenticated student', async () => {
  const w = await world(2);
  try {
    await w.http('PUT', '/budget', 'u1', { amountPaise: 300000 });
    const budget = await w.http('POST', '/agent/execute', 'u1', { prompt: 'How much budget do I have left?' });
    assert.equal(budget.body.interpretation.intent, 'BUDGET_QUERY');
    assert.equal(budget.body.actionStatus, 'COMPLETED');
    assert.equal(budget.body.result.amountPaise, 300000);

    await w.db.run(
      'INSERT INTO coin_entries (id, user_id, amount, kind, ref_key, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['entry-u1', 'u1', 7, 'DROP', 'execute-test-u1', '2099-12-31T00:00:00.000Z', new Date().toISOString()],
    );
    const coins = await w.http('POST', '/agent/execute', 'u1', { prompt: 'How many coins do I have?' });
    assert.equal(coins.body.interpretation.intent, 'COIN_BALANCE');
    assert.equal(coins.body.actionStatus, 'COMPLETED');
    assert.equal(coins.body.result.availableCoins, 7);
    assert.equal(coins.body.result.entries[0].amount, 7);
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: POOL_STATUS returns only the caller snapshot or a safe empty result', async () => {
  const w = await world(2);
  try {
    const joined = await w.http('POST', '/pools/join', 'u1', {
      restaurantId: 'rst_gate1_tiffins',
      items: [{ itemId: 'itm_g1_002', name: 'Plain Dosa', quantity: 1, pricePaise: 6000 }],
      fallback: 'SOLO',
    });
    assert.equal(joined.status, 200);
    const active = await w.http('POST', '/agent/execute', 'u1', { prompt: 'What is the status of my pool?' });
    assert.equal(active.body.actionStatus, 'COMPLETED');
    assert.equal(active.body.result.poolId, joined.body.poolId);
    assert.ok('myMemberId' in active.body.result);
    assert.ok(!('members' in active.body.result), 'no other students’ membership rows are returned');

    const none = await w.http('POST', '/agent/execute', 'u2', { prompt: 'What is the status of my pool?' });
    assert.equal(none.body.actionStatus, 'NO_ACTIVE_POOL');
    assert.deepEqual(none.body.result, { status: 'NO_ACTIVE_POOL', message: 'You do not have an active pool.' });
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: clarification and unsupported intents do not execute actions', async () => {
  const w = await world(1);
  let calls = 0;
  w.gw.callAsLlm = async () => {
    calls += 1;
    throw new Error('unexpected MCP call');
  };
  try {
    const clarification = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Find food' });
    assert.equal(clarification.body.actionStatus, 'CLARIFICATION_REQUIRED');
    assert.ok(clarification.body.interpretation.clarificationQuestion);
    assert.equal(clarification.body.result, null);
    assert.equal(calls, 0);

    const before = await w.http('GET', '/budget', 'u1');
    const chat = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Hello there' });
    assert.equal(chat.body.interpretation.intent, 'GENERAL_CHAT');
    assert.equal(chat.body.actionStatus, 'COMPLETED');
    assert.ok(typeof chat.body.result.reply === 'string' && chat.body.result.reply.length > 0);
    assert.equal(calls, 0);
    const after = await w.http('GET', '/budget', 'u1');
    assert.deepEqual(after.body, before.body);
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: requires authentication and rejects invalid or extra body fields', async () => {
  const w = await world(1);
  try {
    const anonymous = await w.app.inject({ method: 'POST', url: '/agent/execute', payload: { prompt: 'How many coins do I have?' } });
    assert.equal(anonymous.statusCode, 401);
    assert.ok(!AgentExecuteBodySchema.safeParse({ prompt: ' ' }).success);
    assert.ok(!AgentExecuteBodySchema.safeParse({ prompt: 'x'.repeat(301) }).success);
    assert.ok(!AgentExecuteBodySchema.safeParse({ prompt: 'How many coins do I have?', userId: 'u2' }).success);
    const invalid = await w.app.inject({
      method: 'POST', url: '/agent/execute',
      headers: { 'x-test-user-id': 'u1' },
      payload: { prompt: 'How many coins do I have?', userId: 'u2' },
    });
    assert.equal(invalid.statusCode, 400);
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: BUDGET_UPDATE requires confirmation, binds parameters, and rejects replay', async () => {
  const w = await world(1);
  try {
    const first = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Set my weekly budget to Rs 2500' });
    assert.equal(first.body.actionStatus, 'CONFIRMATION_REQUIRED');
    assert.equal(first.body.confirmation.action, 'BUDGET_UPDATE');
    assert.equal(first.body.confirmation.parameters.amountPaise, 250000);
    assert.equal((await rows(w.db, 'SELECT * FROM budgets WHERE user_id = ?', ['u1'])).length, 0);

    const token = first.body.confirmation.token as string;
    const stored = (await rows(w.db, 'SELECT token_hash, consumed_at FROM pending_agent_actions WHERE user_id = ?', ['u1']))[0]!;
    assert.equal(stored.token_hash, createHash('sha256').update(token).digest('hex'));
    assert.ok(stored.token_hash !== token, 'only a hash of the raw confirmation token is stored');
    assert.equal(stored.consumed_at, null);

    const confirmation = { confirmationToken: token, action: 'BUDGET_UPDATE', parameters: first.body.confirmation.parameters };
    const concurrent = await Promise.all([
      w.http('POST', '/agent/execute', 'u1', confirmation),
      w.http('POST', '/agent/execute', 'u1', confirmation),
    ]);
    assert.equal(concurrent.filter((r) => r.status === 200).length, 1);
    assert.equal(concurrent.filter((r) => r.status === 409).length, 1);
    assert.equal(concurrent.find((r) => r.status === 200)!.body.result.amountPaise, 250000);
    assert.equal((await rows(w.db, 'SELECT * FROM budgets WHERE user_id = ?', ['u1'])).length, 1);
    assert.equal((await w.http('POST', '/agent/execute', 'u1', confirmation)).body.error, 'CONFIRMATION_ALREADY_USED');
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: altered confirmation parameters consume and invalidate the token', async () => {
  const w = await world(1);
  try {
    const first = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Set my weekly budget to Rs 2500' });
    const token = first.body.confirmation.token as string;
    const altered = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: token,
      action: 'BUDGET_UPDATE',
      parameters: { amountPaise: 250001 },
    });
    assert.equal(altered.status, 409);
    assert.equal(altered.body.error, 'CONFIRMATION_MISMATCHED');
    assert.equal((await rows(w.db, 'SELECT * FROM budgets WHERE user_id = ?', ['u1'])).length, 0);
    const replay = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: token,
      action: 'BUDGET_UPDATE',
      parameters: first.body.confirmation.parameters,
    });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.error, 'CONFIRMATION_ALREADY_USED');
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: expired and wrong-user confirmations are rejected safely', async () => {
  const w = await world(2);
  try {
    const expired = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Set my weekly budget to Rs 2000' });
    await w.db.run(
      'UPDATE pending_agent_actions SET expires_at = ? WHERE token_hash = ?',
      ['2000-01-01T00:00:00.000Z', createHash('sha256').update(expired.body.confirmation.token).digest('hex')],
    );
    const expiredUse = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: expired.body.confirmation.token,
      action: 'BUDGET_UPDATE',
      parameters: expired.body.confirmation.parameters,
    });
    assert.equal(expiredUse.status, 410);
    assert.equal(expiredUse.body.error, 'CONFIRMATION_EXPIRED');

    const userBound = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Set my weekly budget to Rs 3000' });
    const wrongUser = await w.http('POST', '/agent/execute', 'u2', {
      confirmationToken: userBound.body.confirmation.token,
      action: 'BUDGET_UPDATE',
      parameters: userBound.body.confirmation.parameters,
    });
    assert.equal(wrongUser.status, 404);
    assert.equal(wrongUser.body.error, 'CONFIRMATION_INVALID');
    const rightfulUser = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: userBound.body.confirmation.token,
      action: 'BUDGET_UPDATE',
      parameters: userBound.body.confirmation.parameters,
    });
    assert.equal(rightfulUser.status, 200);
    assert.equal(rightfulUser.body.result.amountPaise, 300000);
    assert.equal((await rows(w.db, 'SELECT * FROM budgets WHERE user_id = ?', ['u2'])).length, 0);
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: POOL_CREATE and POOL_CANCEL both require and execute exact confirmations', async () => {
  const w = await world(1);
  try {
    const create = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Create a pool for veg dinner with solo fallback',
      poolCreate: {
        restaurantId: 'rst_gate1_tiffins',
        items: [{ itemId: 'itm_g1_002', name: 'Plain Dosa', quantity: 1, pricePaise: 6000 }],
        fallback: 'SOLO',
      },
    });
    assert.equal(create.body.actionStatus, 'CONFIRMATION_REQUIRED');
    assert.equal(create.body.confirmation.action, 'POOL_CREATE');
    assert.equal(await rows(w.db, "SELECT id FROM pools WHERE state = 'OPEN'").then((r) => r.length), 0);

    const createConfirmation = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: create.body.confirmation.token,
      action: 'POOL_CREATE',
      parameters: create.body.confirmation.parameters,
    });
    assert.equal(createConfirmation.status, 200);
    assert.equal(createConfirmation.body.actionStatus, 'COMPLETED');
    const poolId = createConfirmation.body.result.poolId;
    assert.ok(poolId);

    const cancel = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Cancel my pool' });
    assert.equal(cancel.body.actionStatus, 'CONFIRMATION_REQUIRED');
    assert.equal(cancel.body.confirmation.action, 'POOL_CANCEL');
    assert.equal(cancel.body.confirmation.parameters.poolId, poolId);
    assert.equal((await rows(w.db, "SELECT state FROM members WHERE user_id = 'u1'"))[0]!.state, 'JOINED');

    const cancelConfirmation = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: cancel.body.confirmation.token,
      action: 'POOL_CANCEL',
      parameters: cancel.body.confirmation.parameters,
    });
    assert.equal(cancelConfirmation.status, 200);
    assert.deepEqual(cancelConfirmation.body.result, { poolId, memberState: 'CANCELLED' });
    assert.equal((await rows(w.db, "SELECT state FROM members WHERE user_id = 'u1'"))[0]!.state, 'CANCELLED');
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: pool clarification reuses selected item and resumes confirmation-gated creation', async () => {
  const w = await world(1);
  try {
    const context = {
      previousIntent: 'FOOD_SEARCH' as const,
      restaurantId: 'rst_gate1_tiffins',
      selectedRestaurantName: 'Gate 1 Tiffins',
      selectedOptionId: 'itm_g1_002',
      previousOptions: [{
        menuItemId: 'itm_g1_002', name: 'Plain Dosa', restaurantId: 'rst_gate1_tiffins',
        restaurantName: 'Gate 1 Tiffins', pooledTotalPaise: 5200, veg: true,
      }],
    };
    const clarify = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Can I join a pool for this order?', context,
    });
    assert.equal(clarify.status, 200);
    assert.equal(clarify.body.interpretation.intent, 'POOL_CREATE');
    assert.equal(clarify.body.interpretation.entities.foodQuery, 'Plain Dosa');
    assert.equal(clarify.body.interpretation.entities.restaurantId, 'rst_gate1_tiffins');
    assert.deepEqual(clarify.body.interpretation.missingInformation, ['fallback']);
    assert.equal(clarify.body.actionStatus, 'CLARIFICATION_REQUIRED');
    assert.equal((await rows(w.db, 'SELECT token_hash FROM pending_agent_actions WHERE user_id = ?', ['u1'])).length, 0);

    const resumed = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Create a pool for Plain Dosa at Gate 1 Tiffins with solo fallback',
      context: { ...context, previousIntent: 'POOL_CREATE' },
      poolCreate: {
        restaurantId: 'rst_gate1_tiffins',
        items: [{ itemId: 'itm_g1_002', name: 'Plain Dosa', quantity: 1, pricePaise: 5200 }],
        fallback: 'SOLO',
      },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.interpretation.intent, 'POOL_CREATE');
    assert.equal(resumed.body.actionStatus, 'CONFIRMATION_REQUIRED');
    assert.equal(resumed.body.confirmation.action, 'POOL_CREATE');
    assert.equal((await rows(w.db, "SELECT id FROM pools WHERE state = 'OPEN'")).length, 0);

    const confirmed = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: resumed.body.confirmation.token,
      action: 'POOL_CREATE',
      parameters: resumed.body.confirmation.parameters,
    });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.actionStatus, 'COMPLETED');
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: write confirmations reject generic confirmation flags and missing pool details', async () => {
  const w = await world(1);
  try {
    assert.ok(!AgentExecuteBodySchema.safeParse({
      prompt: 'Set my weekly budget to Rs 2500', confirmed: true,
    }).success);
    assert.ok(!AgentExecuteBodySchema.safeParse({
      confirmationToken: 'x'.repeat(43),
      action: 'BUDGET_UPDATE',
      parameters: { amountPaise: 250000 },
      confirmed: true,
    }).success);
    const create = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Create a pool for veg dinner with solo fallback',
    });
    assert.equal(create.body.actionStatus, 'CLARIFICATION_REQUIRED');
    assert.equal(create.body.result.code, 'POOL_DETAILS_REQUIRED');
    assert.equal((await rows(w.db, 'SELECT * FROM pending_agent_actions WHERE user_id = ?', ['u1'])).length, 0);
  } finally {
    await w.close();
  }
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

const AI_STUDIO_KEY = 'mock-test-key-000';
const VERTEX_KEY = 'AQ.mock-test-key-000';

test('Gemini routing: explicit Developer API ignores key prefix; Vertex remains explicitly selectable', async () => {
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
  assert.equal(studio.endpoint, 'developer-api');
  assert.equal(studio.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent');
  assert.equal(studio.headers['x-goog-api-key'], AI_STUDIO_KEY);
  assert.ok(!studio.url.includes(AI_STUDIO_KEY), 'AI Studio key never goes in the URL');
  const vertex = geminiRoute(VERTEX_KEY, 'gemini-x');
  assert.equal(vertex.endpoint, 'vertex-express');
  assert.equal(vertex.url, `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-x:generateContent?key=${encodeURIComponent(VERTEX_KEY)}`);
  assert.equal(vertex.headers['x-goog-api-key'], undefined, 'Vertex Express key is not sent as a header');

  const explicitDeveloper = geminiRoute(VERTEX_KEY, 'gemini-3.5-flash-lite', 'developer-api');
  assert.equal(explicitDeveloper.endpoint, 'developer-api');
  assert.equal(explicitDeveloper.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(explicitDeveloper.headers['x-goog-api-key'], VERTEX_KEY);
  assert.ok(!explicitDeveloper.url.includes(VERTEX_KEY));

  const explicitVertex = geminiRoute(AI_STUDIO_KEY, 'gemini-x', 'vertex-express');
  assert.equal(explicitVertex.endpoint, 'vertex-express');
  assert.equal(explicitVertex.url, `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-x:generateContent?key=${encodeURIComponent(AI_STUDIO_KEY)}`);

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
    assert.equal(llm.status().llmEndpoint, key === VERTEX_KEY ? 'vertex-express' : 'developer-api');
    assert.equal(llm.status().lastLlmStatus, 'live');
  }

  // factory selects Gemini for both key styles
  assert.ok(createMealLLM({ NODE_ENV: 'development', GEMINI_API_KEY: VERTEX_KEY }) instanceof GeminiMealLLM);
  assert.ok(createMealLLM({ NODE_ENV: 'development', GEMINI_API_KEY: AI_STUDIO_KEY }) instanceof GeminiMealLLM);

  const forcedDeveloper = createMealLLM({ NODE_ENV: 'development', GEMINI_API_KEY: VERTEX_KEY, GEMINI_API_MODE: 'developer-api' }, ok);
  assert.ok(forcedDeveloper instanceof GeminiMealLLM);
  assert.equal(forcedDeveloper.status().llmEndpoint, 'developer-api');
});

test('Gemini Developer API parses responses, uses the API-key header, and falls back safely', async () => {
  const key = VERTEX_KEY;
  const intentResponse = {
    maxPricePaise: null,
    diet: 'VEG',
    craving: 'dosa',
    deliverBy: null,
    needsClarification: false,
    clarificationQuestion: null,
  };
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const llm = new GeminiMealLLM({
    apiKey: key,
    model: 'gemini-3.5-flash-lite',
    apiMode: 'developer-api',
    fetchImpl: (async (url: unknown, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(intentResponse) }] } }] }), { status: 200 });
    }) as typeof fetch,
  });
  const parsed = await llm.parseIntent('vegetarian dosa', { hasBudget: true });
  assert.equal(parsed.craving, 'dosa');
  assert.equal(parsed.diet, 'VEG');
  assert.equal(llm.status().llmEndpoint, 'developer-api');
  assert.equal(llm.status().lastLlmStatus, 'live');
  assert.equal(calls[0]?.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(calls[0]?.headers['x-goog-api-key'], key);

  const fallback = new GeminiMealLLM({
    apiKey: key,
    model: 'gemini-3.5-flash-lite',
    apiMode: 'developer-api',
    fetchImpl: (async () => new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'temporarily unavailable' } }), { status: 403 })) as typeof fetch,
  });
  const expected = await new RuleBasedMealLLM().parseIntent('vegetarian dosa');
  assert.deepEqual(await fallback.parseIntent('vegetarian dosa'), expected);
  assert.equal(fallback.status().lastLlmStatus, 'fallback');
  assert.match(fallback.status().lastLlmError ?? '', /HTTP 403.*PERMISSION_DENIED/);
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
  assert.ok(!sanitizeLlmError(`boom ?key=${VERTEX_KEY}&alt=json x-goog-api-key: ${AI_STUDIO_KEY} ${['AI', 'za', 'mock'.repeat(4)].join('')} Bearer abc.def`).match(/AQ\.|AIza|abc\.def/));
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

test('POST /agent/execute: DINEOUT_SEARCH, slot retrieval, DINEOUT_BOOKING, and COIN_REDEEM use existing Dineout flow', async () => {
  const w = await world(2);
  try {
    const searchRes = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Find Dineout restaurants near campus' });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.actionStatus, 'COMPLETED');
    assert.equal(searchRes.body.interpretation.intent, 'DINEOUT_SEARCH');
    assert.ok(Array.isArray(searchRes.body.result.restaurants));
    assert.ok(searchRes.body.result.restaurants.length > 0);

    const firstRestaurant = searchRes.body.result.restaurants[0];
    const slotsRes = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Find Dineout restaurants near campus',
      dineoutSlots: { restaurantId: firstRestaurant.restaurantId, date: '2026-12-16', guestCount: 2 },
    });
    assert.equal(slotsRes.status, 200);
    assert.equal(slotsRes.body.actionStatus, 'COMPLETED');
    assert.ok(Array.isArray(slotsRes.body.result.slots));

    const missingDetails = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Book a Dineout table for 2' });
    assert.equal(missingDetails.status, 200);
    assert.equal(missingDetails.body.actionStatus, 'CLARIFICATION_REQUIRED');
    assert.equal(missingDetails.body.result, null);
    assert.ok(missingDetails.body.interpretation.clarificationQuestion);

    const crewRes = await w.http('POST', '/crews', 'u1', { name: 'Dinner Crew' });
    assert.equal(crewRes.status, 200);
    const crewId = crewRes.body.crew?.id ?? crewRes.body.crewId ?? crewRes.body.id;
    const slotId = slotsRes.body.result.slots[0]?.slotId ?? 'slot_1';
    const bookingParams = {
      crewId,
      restaurantId: firstRestaurant.restaurantId,
      restaurantName: firstRestaurant.name ?? 'Campus Bistro',
      slotId,
      reservationTime: '2026-12-16T19:30:00+05:30',
      guestCount: 2,
      latitude: 12.9716,
      longitude: 77.5946,
    };

    const redeemPrompt = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Redeem my coins for a Dineout booking',
      dineoutBooking: bookingParams,
    });
    assert.equal(redeemPrompt.status, 200, JSON.stringify(redeemPrompt.body));
    assert.equal(redeemPrompt.body.actionStatus, 'CONFIRMATION_REQUIRED');
    assert.equal(redeemPrompt.body.confirmation.action, 'COIN_REDEEM');

    const confirmed = await w.http('POST', '/agent/execute', 'u1', {
      confirmationToken: redeemPrompt.body.confirmation.token,
      action: 'COIN_REDEEM',
      parameters: redeemPrompt.body.confirmation.parameters,
    });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.actionStatus, 'COMPLETED');
    assert.ok(confirmed.body.result.booking?.id ?? confirmed.body.result.bookingId);
  } finally {
    await w.close();
  }
});

test('POST /agent/execute: multi-turn context resolves follow-ups without fabricating IDs', async () => {
  const w = await world(2);
  try {
    // A. "Find vegetarian dinner under ₹150." -> "Show cheaper options."
    const vegSearch = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Find vegetarian dinner under ₹150.',
    });
    assert.equal(vegSearch.status, 200);
    assert.equal(vegSearch.body.interpretation.intent, 'FOOD_SEARCH');
    assert.equal(vegSearch.body.interpretation.entities.diet, 'VEG');
    assert.equal(vegSearch.body.interpretation.entities.maxPricePaise, 15000);

    const cheaper = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Show cheaper options.',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 15000,
        optionCount: vegSearch.body.result.options.length,
      },
    });
    assert.equal(cheaper.status, 200);
    assert.equal(cheaper.body.interpretation.intent, 'FOOD_SEARCH');
    assert.equal(cheaper.body.interpretation.entities.diet, 'VEG');
    assert.equal(cheaper.body.interpretation.entities.maxPricePaise, 12000);
    assert.match(cheaper.body.assistantMessage, /Lowered your price cap from ₹150 to ₹120/);

    const tooCheap = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Show cheaper options.',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 5000,
      },
    });
    assert.equal(tooCheap.status, 200);
    assert.equal(tooCheap.body.result.options.length, 0);
    assert.match(tooCheap.body.assistantMessage, /No matching options were found under ₹50/);

    // B. "Find vegetarian dinner under ₹150." -> "Show non-veg options."
    const nonVeg = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Show non-veg options.',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 15000,
      },
    });
    assert.equal(nonVeg.status, 200);
    assert.equal(nonVeg.body.interpretation.intent, 'FOOD_SEARCH');
    assert.equal(nonVeg.body.interpretation.entities.diet, 'NON_VEG');
    assert.equal(nonVeg.body.interpretation.entities.maxPricePaise, 15000);

    // C. "Find restaurants near my location." -> "Show the second one." (no fabricated IDs)
    const secondOne = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Show the second one.',
      context: { previousIntent: 'DINEOUT_SEARCH', optionCount: 3 },
    });
    assert.equal(secondOne.status, 200);
    assert.equal(secondOne.body.interpretation.entities.restaurantId, null);

    // D. Food search -> "Can we pool this with friends?"
    const poolFollowup = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Can we pool this with friends?',
      context: { previousIntent: 'FOOD_SEARCH', optionCount: 2 },
    });
    assert.equal(poolFollowup.status, 200, JSON.stringify(poolFollowup.body));
    assert.equal(poolFollowup.body.interpretation.intent, 'POOL_CREATE');
    assert.equal(poolFollowup.body.actionStatus, 'CLARIFICATION_REQUIRED');

    // E. Budget query -> "How much will I have left if I spend ₹100?"
    await w.http('PUT', '/budget', 'u1', { amountPaise: 50000 });
    const budgetFollowup = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'How much will I have left if I spend ₹100?',
      context: { previousIntent: 'BUDGET_QUERY' },
    });
    assert.equal(budgetFollowup.status, 200, JSON.stringify(budgetFollowup.body));
    assert.equal(budgetFollowup.body.interpretation.intent, 'BUDGET_QUERY');
    assert.match(budgetFollowup.body.assistantMessage, /400/);

    // F. "What about the same restaurant?" with multiple, one, and zero previous restaurants
    const multiRest = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'What about the same restaurant?',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 12000,
        previousRestaurants: [
          { restaurantId: 'r_g1', restaurantName: 'Gate 1 Tiffins' },
          { restaurantId: 'r_hb', restaurantName: 'The Healthy Bowl' },
        ],
      },
    });
    assert.equal(multiRest.status, 200);
    assert.equal(multiRest.body.actionStatus, 'CLARIFICATION_REQUIRED');
    assert.match(multiRest.body.interpretation.clarificationQuestion, /Gate 1 Tiffins/);
    assert.match(multiRest.body.interpretation.clarificationQuestion, /The Healthy Bowl/);

    const singleRest = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'What about the same restaurant?',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 15000,
        previousRestaurants: [{ restaurantId: 'r_g1', restaurantName: 'Gate 1 Tiffins' }],
      },
    });
    assert.equal(singleRest.status, 200);
    assert.equal(singleRest.body.interpretation.intent, 'FOOD_SEARCH');
    assert.equal(singleRest.body.interpretation.entities.restaurantId, 'r_g1');
    assert.equal(singleRest.body.interpretation.entities.diet, 'VEG');

    const emptyRest = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'What about the same restaurant?',
      context: { previousIntent: 'FOOD_SEARCH', previousRestaurants: [] },
    });
    assert.equal(emptyRest.status, 200);
    assert.equal(emptyRest.body.actionStatus, 'CLARIFICATION_REQUIRED');
    assert.match(emptyRest.body.interpretation.clarificationQuestion, /didn't return any restaurants/i);

    // G. Select Gate 1 Tiffins -> "What else can I order from there?"
    const selectGate1 = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'Select Gate 1 Tiffins',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 15000,
        previousRestaurants: [
          { restaurantId: 'rest_g1', restaurantName: 'Gate 1 Tiffins' },
          { restaurantId: 'rest_hb', restaurantName: 'The Healthy Bowl' },
        ],
      },
    });
    assert.equal(selectGate1.status, 200);
    assert.equal(selectGate1.body.interpretation.intent, 'FOOD_SEARCH');
    assert.equal(selectGate1.body.interpretation.entities.restaurantId, 'rest_g1');

    const whatElse = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'What else can I order from there?',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 15000,
        restaurantId: 'rest_g1',
        selectedRestaurantName: 'Gate 1 Tiffins',
      },
    });
    assert.equal(whatElse.status, 200);
    assert.equal(whatElse.body.interpretation.intent, 'FOOD_SEARCH');
    assert.equal(whatElse.body.interpretation.entities.restaurantId, 'rest_g1');
    for (const opt of whatElse.body.result.options) {
      assert.equal(opt.restaurantId, 'rest_g1');
    }

    const whatElseMissing = await w.http('POST', '/agent/execute', 'u1', {
      prompt: 'What else can I order from there?',
      context: { previousIntent: 'FOOD_SEARCH', previousRestaurants: [] },
    });
    assert.equal(whatElseMissing.status, 200);
    assert.equal(whatElseMissing.body.actionStatus, 'CLARIFICATION_REQUIRED');

    // H. COMPARE_RESULTS, SELECT_ITEM, and OPEN_POOL_PANEL natural language variations
    const prevOptions = [
      { menuItemId: 'itm_1', name: 'Masala Dosa', restaurantId: 'rest_g1', restaurantName: 'Gate 1 Tiffins', pooledTotalPaise: 9000, veg: true },
      { menuItemId: 'itm_2', name: 'Paneer Bowl', restaurantId: 'rest_hb', restaurantName: 'The Healthy Bowl', pooledTotalPaise: 14000, veg: true },
    ];
    for (const p of ['Show me the cheapest item.', 'Which one costs the least?', "What's the most affordable option here?"]) {
      const cmp = await w.http('POST', '/agent/execute', 'u2', {
        prompt: p,
        context: { previousIntent: 'FOOD_SEARCH', previousOptions: prevOptions },
      });
      assert.equal(cmp.status, 200);
      assert.equal(cmp.body.interpretation.intent, 'COMPARE_RESULTS');
      assert.equal(cmp.body.uiAction.type, 'SELECT_OPTION');
      assert.equal(cmp.body.uiAction.optionId, 'itm_1');
    }

    const pickOrd = await w.http('POST', '/agent/execute', 'u2', {
      prompt: 'Pick the second item.',
      context: { previousIntent: 'FOOD_SEARCH', previousOptions: prevOptions },
    });
    assert.equal(pickOrd.status, 200);
    assert.equal(pickOrd.body.interpretation.intent, 'SELECT_ITEM');
    assert.equal(pickOrd.body.uiAction.optionId, 'itm_2');

    const pickName = await w.http('POST', '/agent/execute', 'u2', {
      prompt: "Let's go with the dosa.",
      context: { previousIntent: 'FOOD_SEARCH', previousOptions: prevOptions },
    });
    assert.equal(pickName.status, 200);
    assert.equal(pickName.body.interpretation.intent, 'SELECT_ITEM');
    assert.equal(pickName.body.uiAction.optionId, 'itm_1');

    for (const p of ['Open the pool option for this.', 'I want to order this with friends.', 'Can you show my cart?', 'Create a pool for this item.', "Let's order together."]) {
      const openPanel = await w.http('POST', '/agent/execute', 'u2', {
        prompt: p,
        context: { previousIntent: 'SELECT_ITEM', selectedOptionId: 'itm_1', previousOptions: prevOptions },
      });
      assert.equal(openPanel.status, 200);
      assert.equal(openPanel.body.interpretation.intent, 'OPEN_POOL_PANEL');
      assert.equal(openPanel.body.uiAction.type, 'OPEN_JOIN_SHEET');
      assert.equal(openPanel.body.uiAction.optionId, 'itm_1');
    }

    for (const p of ['How many people have joined?', 'How much time is left?', 'Has the pool reached its minimum?']) {
      const statusRes = await w.http('POST', '/agent/execute', 'u2', {
        prompt: p,
        context: { previousIntent: 'OPEN_POOL_PANEL', selectedOptionId: 'itm_1', previousOptions: prevOptions },
      });
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.body.interpretation.intent, 'POOL_STATUS');
    }

    await w.http('PUT', '/budget', 'u2', { amountPaise: 50000 });
    const affordOk = await w.http('POST', '/agent/execute', 'u2', { prompt: 'Can I afford a ₹120 dinner?' });
    assert.equal(affordOk.status, 200);
    assert.equal(affordOk.body.interpretation.intent, 'BUDGET_QUERY');
    assert.match(affordOk.body.assistantMessage, /^Yes, ₹120 fits/);

    const affordNo = await w.http('POST', '/agent/execute', 'u2', { prompt: 'Can I afford a ₹900 dinner?' });
    assert.equal(affordNo.status, 200);
    assert.equal(affordNo.body.interpretation.intent, 'BUDGET_QUERY');
    assert.match(affordNo.body.assistantMessage, /^No, ₹900 exceeds/);

    // I. Pooling savings intent ("Will pooling help me save money?")
    const poolSave = await w.http('POST', '/agent/execute', 'u2', { prompt: 'Will pooling help me save money?' });
    assert.equal(poolSave.status, 200);
    assert.equal(poolSave.body.interpretation.intent, 'POOL_STATUS');
    assert.match(poolSave.body.assistantMessage, /split the delivery fee/i);

    // J. "What else can I order from there?" when selectedOptionId is the only item -> honest empty explanation
    const onlyItemRes = await w.http('POST', '/agent/execute', 'u2', {
      prompt: 'What else can I order from there?',
      context: {
        previousIntent: 'FOOD_SEARCH',
        diet: 'VEG',
        maxPricePaise: 15000,
        restaurantId: 'rest_g1',
        selectedRestaurantName: 'Gate 1 Tiffins',
        selectedOptionId: 'itm_g1_001',
      },
    });
    assert.equal(onlyItemRes.status, 200);
    for (const opt of onlyItemRes.body.result.options) {
      assert.notEqual(opt.menuItemId, 'itm_g1_001');
    }
  } finally {
    await w.close();
  }
});
