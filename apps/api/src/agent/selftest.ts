/* Phase 4 verification: `npm run verify:agent -w @pocketloop/api` (no network, mock Swiggy, in-memory SQLite). */
process.env.NODE_ENV = 'test';
process.env.SWIGGY_MODE = 'mock';
delete process.env.LLM_API_KEY;

import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { FOOD_CART_MAX_PAISE, nowIso } from '@pocketloop/shared';
import { getDerivedBudget } from '../auth/budget';
import { resetRateLimits } from '../auth/middleware';
import { registerAuthRoutes } from '../auth/routes';
import { createDb } from '../db/client';
import { migrate } from '../db/schema';
import { createSwiggyGateway } from '../mcp/gateway';
import { LLM_ALLOWED_TOOLS, SwiggyError } from '../mcp/types';
import { poolKey } from '../pools/key';
import {
  createMealAssistantLLM, GeminiMealLLM, HttpJsonMealLLM, RuleBasedMealLLM,
  type MealAssistantLLM, type MinimalRankCandidate,
} from './llm';
import { registerAgentRoutes } from './routes';
import { agentSearch, MAX_CANDIDATES } from './search';

type J = Record<string, any>;
let passed = 0, failed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name}`, detail ?? ''); }
}

const fixture = JSON.parse(readFileSync(new URL('../../../../fixtures/food.json', import.meta.url), 'utf8')) as J;
const restaurants: J[] = fixture.search_restaurants.restaurants;
const menus: Record<string, J[]> = fixture.get_restaurant_menu.menus;
const rest = (id: string) => restaurants.find((r) => r.restaurantId === id)!;
const menuItem = (rid: string, id: string) => menus[rid]!.find((i) => i.menu_item_id === id);
/** Independent re-computation of the mock cart's to_pay for a single-item cart. */
const expectedToPay = (rid: string, price: number) => price + rest(rid).fees.deliveryFeePaise + rest(rid).fees.platformFeePaise + Math.round((price * 5) / 100);
const OUT_OF_STOCK = new Set(['itm_g1_008', 'itm_bb_007', 'itm_hb_006']);
const CLOSED = new Set(restaurants.filter((r) => r.availabilityStatus !== 'OPEN').map((r) => r.restaurantId));

async function main() {
  const db = await createDb('sqlite::memory:');
  await migrate(db);
  const gw = createSwiggyGateway({ db });
  await gw.init();

  const toolsUsed: string[] = [];
  const spy = {
    call: gw.call.bind(gw),
    callAsLlm: (u: string, s: 'food' | 'dineout', t: string, a: Record<string, unknown>, c?: string) => { toolsUsed.push(t); return gw.callAsLlm(u, s, t, a, c); },
  };

  const app = Fastify();
  app.decorate('db', db);
  registerAuthRoutes(app);
  registerAgentRoutes(app, spy); // default LLM => RuleBasedMealLLM in mock mode
  await app.ready();

  for (const id of ['u1', 'u2']) {
    await db.run('INSERT INTO users (id, swiggy_ref_hash, gate, hostel_block, pool_consent, crew_consent) VALUES (?, ?, ?, ?, 1, 1)', [id, `h_${id}`, 'Main Gate', 'B']);
  }
  const bodies: J[] = [];
  const search = async (body: unknown, user = 'u1') => {
    const r = await app.inject({ method: 'POST', url: '/agent/search', headers: { 'x-test-user-id': user }, payload: body as object });
    const j = r.json<J>();
    if (r.statusCode === 200) bodies.push(j);
    return { status: r.statusCode, body: j };
  };

  console.log('rule-based intent parsing');
  const rb = new RuleBasedMealLLM();
  const p = (t: string, ctx?: { hasBudget?: boolean }) => rb.parseIntent(t, ctx);
  check('"under Rs 130" -> 13000', (await p('under Rs 130')).maxPricePaise === 13000);
  check('"below 150" -> 15000', (await p('dinner below 150')).maxPricePaise === 15000);
  check('"₹100" -> 10000', (await p('something for ₹100')).maxPricePaise === 10000);
  check('"Rs. 99.50" -> 9950', (await p('under Rs. 99.50')).maxPricePaise === 9950);
  check('"under 1,000" -> 100000', (await p('under 1,000')).maxPricePaise === 100000);
  check('"130 rupees" -> 13000', (await p('biryani 130 rupees')).maxPricePaise === 13000);
  check('veg / vegetarian -> VEG', (await p('veg dinner')).diet === 'VEG' && (await p('vegetarian lunch')).diet === 'VEG');
  check('non-veg / chicken / egg -> NON_VEG', (await p('non-veg please')).diet === 'NON_VEG' && (await p('chicken roll')).diet === 'NON_VEG' && (await p('egg biryani')).diet === 'NON_VEG');
  check('"by 8pm" -> 20:00', (await p('dinner by 8pm')).deliverBy === '20:00');
  check('"at 20:30" -> 20:30', (await p('veg at 20:30')).deliverBy === '20:30');
  check('"before 9:15 pm" -> 21:15', (await p('veg before 9:15 pm')).deliverBy === '21:15');
  check('time is not mistaken for price', (await p('veg dinner by 8pm')).maxPricePaise === undefined);
  const pv = await p('Veg dinner under Rs 130');
  check('full prompt: veg + 13000, no clarification, no craving', pv.diet === 'VEG' && pv.maxPricePaise === 13000 && !pv.needsClarification && pv.craving === undefined, pv);
  check('craving extracted', (await p('I want chicken biryani under 250')).craving === 'chicken biryani');
  for (const v of ['hungry', 'food', 'dinner by 8pm']) {
    const i = await p(v);
    check(`"${v}" -> needsClarification with ONE question`, i.needsClarification && (i.clarificationQuestion?.match(/\?/g) ?? []).length === 1, i);
  }
  check('"hungry" with saved budget -> no clarification', !(await p('hungry', { hasBudget: true })).needsClarification);

  console.log('endpoint basics');
  check('no auth -> 401', (await app.inject({ method: 'POST', url: '/agent/search', payload: { prompt: 'veg' } })).statusCode === 401);
  check('empty prompt -> 400', (await search({ prompt: '' })).status === 400);
  check('prompt > 300 chars -> 400', (await search({ prompt: 'x'.repeat(301) })).status === 400);
  check('non-integer maxPricePaise -> 400', (await search({ prompt: 'veg', maxPricePaise: 12.5 })).status === 400);
  check('bad diet -> 400', (await search({ prompt: 'veg', diet: 'KETO' })).status === 400);

  console.log('vague prompt -> clarification');
  toolsUsed.length = 0;
  const vague = await search({ prompt: 'hungry' });
  check('CLARIFICATION_NEEDED with question, no options', vague.body.status === 'CLARIFICATION_NEEDED' && !!vague.body.clarificationQuestion && vague.body.options.length === 0 && vague.body.nearestOverBudgetOption === null, vague.body);
  check('clarification makes zero MCP calls', toolsUsed.length === 0, toolsUsed);
  const override = await search({ prompt: 'hungry', maxPricePaise: 20000 });
  check('explicit maxPricePaise skips clarification', override.body.status !== 'CLARIFICATION_NEEDED' && override.body.effectiveCapPaise === 20000, override.body.status);

  console.log('"Veg dinner under Rs 130"');
  toolsUsed.length = 0;
  const v130 = await search({ prompt: 'Veg dinner under Rs 130' });
  const vo: J[] = v130.body.options;
  check('status OK with options', v130.body.status === 'OK' && vo.length > 0 && v130.body.nearestOverBudgetOption === null, v130.body.status);
  check(`cap 13000 enforced on every option (authoritative to_pay)`, vo.every((o) => o.soloTotalPaise <= 13000), vo.map((o) => o.soloTotalPaise));
  check('all options veg', vo.every((o) => o.veg === true && menuItem(o.restaurantId, o.menuItemId)?.veg === true));
  check('only in-stock items', vo.every((o) => !OUT_OF_STOCK.has(o.menuItemId) && menuItem(o.restaurantId, o.menuItemId)?.inStock === true));
  check('only OPEN restaurants (no Midnight Dosa)', vo.every((o) => !CLOSED.has(o.restaurantId) && o.restaurantId !== 'rst_midnight_dosa'));
  check('no more than MAX_CANDIDATES options', vo.length <= MAX_CANDIDATES);
  check('every option exists in MCP menu; name + price match fixture', vo.every((o) => {
    const it = menuItem(o.restaurantId, o.menuItemId);
    return !!it && it.name === o.name && o.optionId === `${o.restaurantId}:${o.menuItemId}` && o.soloTotalPaise === expectedToPay(o.restaurantId, it.pricePaise);
  }));
  check('pooled = solo - 1000, simulated flag, coin tiers', vo.every((o) => o.pooledTotalPaise === Math.max(0, o.soloTotalPaise - 1000) && o.simulated === true && o.coinTierSmall === 5 && o.coinTierLarge === 10));
  check('all options <= cart cap', vo.every((o) => o.soloTotalPaise <= FOOD_CART_MAX_PAISE));
  check('attribution present', v130.body.attribution?.text === 'Powered by Swiggy' && v130.body.attribution?.provider === 'swiggy');
  check('parsedIntent echoed', v130.body.parsedIntent.maxPricePaise === 13000 && v130.body.parsedIntent.diet === 'VEG' && v130.body.effectiveCapPaise === 13000);
  const cart = (await gw.call('u1', 'food', 'get_food_cart', {})) as J;
  check('priced cart is cleared afterwards', cart.items.length === 0);
  const vetoed = await search({ prompt: 'dinner under Rs 200', diet: 'VEG' });
  check('request.diet overrides intent', vetoed.body.options.length > 0 && vetoed.body.options.every((o: J) => o.veg));

  console.log('"Veg dinner under Rs 50" -> nearest over budget');
  const v50 = await search({ prompt: 'Veg dinner under Rs 50' });
  const near: J = v50.body.nearestOverBudgetOption;
  const cheapestVeg = Math.min(...restaurants.filter((r) => r.availabilityStatus === 'OPEN').flatMap((r) =>
    menus[r.restaurantId]!.filter((i) => i.veg && i.inStock && !/serves|party/i.test(i.name)).map((i) => expectedToPay(r.restaurantId, i.pricePaise))));
  check('status OVER_BUDGET, no options', v50.body.status === 'OVER_BUDGET' && v50.body.options.length === 0, v50.body.status);
  check('nearest is the lowest-priced valid option', near && near.soloTotalPaise === cheapestVeg && near.veg === true, near);
  check('overByPaise = solo - cap', near && near.overByPaise === near.soloTotalPaise - 5000 && near.overByPaise > 0);

  console.log('non-veg search');
  const nv = await search({ prompt: 'chicken biryani under Rs 250' });
  check('OK, all non-veg, within cap', nv.body.status === 'OK' && nv.body.options.length > 0 && nv.body.options.every((o: J) => o.veg === false && o.soloTotalPaise <= 25000), nv.body.status);
  check('craving boost puts Chicken Biryani first', nv.body.options[0]?.name === 'Chicken Biryani', nv.body.options.map((o: J) => o.name));
  const nv2 = await search({ prompt: 'non-veg dinner under Rs 150' });
  check('non-veg never returns veg items', nv2.body.options.every((o: J) => o.veg === false));

  console.log('budget-derived cap');
  await db.run('INSERT INTO budgets (user_id, week_start, amount_paise) VALUES (?, ?, ?)', ['u2', (await getDerivedBudget(db, 'u2')).weekStart, 70000]);
  const b = await getDerivedBudget(db, 'u2');
  const withBudget = await search({ prompt: 'hungry' }, 'u2');
  check('saved budget: vague prompt proceeds and cap = suggestedMealCapPaise', withBudget.body.status !== 'CLARIFICATION_NEEDED' && withBudget.body.effectiveCapPaise === b.suggestedMealCapPaise, withBudget.body);
  check('budget cap enforced on options', withBudget.body.options.every((o: J) => o.soloTotalPaise <= b.suggestedMealCapPaise));
  const explicit = await search({ prompt: 'veg under Rs 200' }, 'u2');
  check('explicit price beats budget cap', explicit.body.effectiveCapPaise === 20000);

  console.log('open pool attach');
  const NOW = new Date();
  const key = poolKey('Main Gate', 'rst_gate1_tiffins');
  const deadline = new Date(NOW.getTime() + 10 * 60_000).toISOString();
  await db.run("INSERT INTO pools (id, key, restaurant_id, state, opened_at, deadline) VALUES ('pool1', ?, 'rst_gate1_tiffins', 'OPEN', ?, ?)", [key, nowIso(NOW), deadline]);
  for (const [i, st] of [['m1', 'JOINED'], ['m2', 'PAID'], ['m3', 'CANCELLED']] as const) {
    await db.run("INSERT INTO members (id, pool_id, user_id, items_json, quoted_paise, fallback, state) VALUES (?, 'pool1', ?, '[]', 1, 'SOLO', ?)", [i, `x_${i}`, st]);
  }
  const withPool = await agentSearch({ db, gateway: spy, llm: new RuleBasedMealLLM(), now: () => NOW }, 'u1', { prompt: 'veg dinner under Rs 130' });
  const tiffin = withPool.options.find((o) => o.restaurantId === 'rst_gate1_tiffins');
  const other = withPool.options.find((o) => o.restaurantId !== 'rst_gate1_tiffins');
  check('openPool attached for matching (gate, restaurant)', tiffin?.openPool?.id === 'pool1' && tiffin.openPool.memberCount === 2 && tiffin.openPool.deadline === deadline, tiffin?.openPool);
  check('other restaurants have openPool null', !other || other.openPool === null);

  console.log('LLM cannot invent dishes/prices or reach side-effect tools');
  const seen: MinimalRankCandidate[][] = [];
  const evil: MealAssistantLLM = {
    parseIntent: (t, c) => new RuleBasedMealLLM().parseIntent(t, c),
    async rankOptions(_i, cands) {
      seen.push(cands);
      return ['rst_fake:itm_invented_truffle_pizza', "'; DROP TABLE users;--", cands[cands.length - 1]!.optionId, cands[cands.length - 1]!.optionId, ...cands.map((c) => c.optionId).reverse()];
    },
  };
  const ev = await agentSearch({ db, gateway: spy, llm: evil }, 'u1', { prompt: 'veg dinner under Rs 130' });
  const real = new Set(vo.map((o) => o.optionId));
  check('invented / duplicate ids from LLM are dropped', ev.options.length > 0 && ev.options.every((o) => real.has(o.optionId)) && new Set(ev.options.map((o) => o.optionId)).size === ev.options.length);
  check('LLM-chosen order honoured for real ids', ev.options[0]?.optionId === seen[0]![seen[0]!.length - 1]!.optionId);
  check('prices remain MCP-authoritative under a hostile LLM', ev.options.every((o) => o.soloTotalPaise === expectedToPay(o.restaurantId, menuItem(o.restaurantId, o.menuItemId)!.pricePaise)));
  const keys = Object.keys(seen[0]![0]!).sort().join(',');
  check('LLM candidates have ONLY the 6 minimal fields', keys === 'name,optionId,pooledTotalPaise,restaurantName,soloTotalPaise,veg', keys);
  const leaked = JSON.stringify(seen);
  check('no user id / address / coords / token in LLM payload', !/u1|addr_|latitude|longitude|Main Gate|token|Bearer|restaurantId|menu_item_id/i.test(leaked), leaked.slice(0, 200));
  let blocked: unknown; try { await gw.callAsLlm('u1', 'food', 'place_food_order', {}); } catch (e) { blocked = e; }
  check('callAsLlm(place_food_order) -> TOOL_NOT_ALLOWED', blocked instanceof SwiggyError && blocked.code === 'TOOL_NOT_ALLOWED');
  let blocked2: unknown; try { await gw.callAsLlm('u1', 'dineout', 'book_table', {}); } catch (e) { blocked2 = e; }
  check('callAsLlm(book_table) -> TOOL_NOT_ALLOWED', blocked2 instanceof SwiggyError && blocked2.code === 'TOOL_NOT_ALLOWED');
  check('every tool the agent used is on the LLM allow-list', toolsUsed.length > 0 && toolsUsed.every((t) => LLM_ALLOWED_TOOLS.has(t)), [...new Set(toolsUsed)]);
  check('agent never called place_food_order / book_table', !toolsUsed.includes('place_food_order') && !toolsUsed.includes('book_table'));
  const src = ['search.ts', 'llm.ts', 'routes.ts'].map((f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')).join('\n');
  check('agent sources never name side-effect tools', !/place_food_order|book_table/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  check('agent never uses unrestricted gateway.call', !/gateway\.call\(/.test(src));

  console.log('NO_MATCH + cart-cap rejection');
  const stub = (patch: (tool: string, out: J) => J | undefined): Pick<typeof gw, 'callAsLlm'> => ({
    async callAsLlm(u, s, t, a, c) { const out = (await gw.callAsLlm(u, s, t, a, c)) as J; return patch(t, out) ?? out; },
  });
  const allClosed = stub((t, out) => (t === 'search_restaurants' ? { ...out, restaurants: out.restaurants.map((r: J) => ({ ...r, availabilityStatus: 'CLOSED' })) } : undefined));
  const nm = await agentSearch({ db, gateway: allClosed, llm: rb }, 'u1', { prompt: 'veg dinner under Rs 200' });
  check('no open restaurants -> NO_MATCH', nm.status === 'NO_MATCH' && nm.options.length === 0 && nm.nearestOverBudgetOption === null && nm.attribution.provider === 'swiggy');
  const oversized = stub((t, out) => (t === 'get_food_cart' ? { ...out, pricing: { ...out.pricing, to_pay: FOOD_CART_MAX_PAISE + 1 } } : undefined));
  const ov = await agentSearch({ db, gateway: oversized, llm: rb }, 'u1', { prompt: 'veg dinner' });
  check('to_pay above Rs 1,000 cart cap is rejected -> NO_MATCH', ov.status === 'NO_MATCH' && ov.options.length === 0);
  const noVegItems = stub((t, out) => (t === 'get_restaurant_menu' ? { ...out, items: out.items.map((i: J) => ({ ...i, inStock: false })) } : undefined));
  check('all items out of stock -> NO_MATCH', (await agentSearch({ db, gateway: noVegItems, llm: rb }, 'u1', { prompt: 'veg dinner under Rs 200' })).status === 'NO_MATCH');
  const lying = stub((t, out) => (t === 'get_restaurant_menu' ? { ...out, items: out.items.map((i: J) => ({ ...i, veg: false })) } : undefined));
  check('diet filter applied in code on MCP data', (await agentSearch({ db, gateway: lying, llm: rb }, 'u1', { prompt: 'veg dinner under Rs 200' })).status === 'NO_MATCH');

  console.log('HTTP LLM provider + fallback');
  const mk = (fetchImpl: typeof fetch) => new HttpJsonMealLLM({ apiKey: 'sk-test', fetchImpl });
  const reply = (obj: unknown, status = 200) => async () => new Response(JSON.stringify({ choices: [{ message: { content: typeof obj === 'string' ? obj : JSON.stringify(obj) } }] }), { status });
  const ruleIntent = await rb.parseIntent('Veg dinner under Rs 130');
  const cands: MinimalRankCandidate[] = [
    { optionId: 'a', name: 'A', restaurantName: 'R', veg: true, soloTotalPaise: 9000, pooledTotalPaise: 8000 },
    { optionId: 'b', name: 'B', restaurantName: 'R', veg: true, soloTotalPaise: 7000, pooledTotalPaise: 6000 },
  ];
  const ruleRank = await rb.rankOptions(ruleIntent, cands);
  const down = mk((async () => { throw new Error('network down'); }) as typeof fetch);
  check('network error -> rule-based parse', JSON.stringify(await down.parseIntent('Veg dinner under Rs 130')) === JSON.stringify(ruleIntent));
  check('network error -> rule-based rank', JSON.stringify(await down.rankOptions(ruleIntent, cands)) === JSON.stringify(ruleRank));
  const junk = mk(reply('not json at all') as typeof fetch);
  check('unparseable JSON -> fallback', JSON.stringify(await junk.parseIntent('Veg dinner under Rs 130')) === JSON.stringify(ruleIntent));
  const bad = mk(reply({ needsClarification: 'maybe' }) as typeof fetch);
  check('schema-invalid JSON -> fallback', JSON.stringify(await bad.parseIntent('Veg dinner under Rs 130')) === JSON.stringify(ruleIntent));
  check('HTTP 500 -> fallback', JSON.stringify(await mk(reply({}, 500) as typeof fetch).parseIntent('Veg dinner under Rs 130')) === JSON.stringify(ruleIntent));
  const good = mk(reply({ maxPricePaise: 99900, diet: 'NON_VEG', craving: 'pizza', deliverBy: null, needsClarification: false, clarificationQuestion: null }) as typeof fetch);
  const gi = await good.parseIntent('Veg dinner under Rs 130');
  check('valid LLM JSON accepted but deterministic price/diet win', gi.maxPricePaise === 13000 && gi.diet === 'VEG' && gi.craving === 'pizza');
  const gi2 = await mk(reply({ maxPricePaise: 15000, diet: 'ANY', craving: 'noodles', deliverBy: '20:00', needsClarification: false, clarificationQuestion: null }) as typeof fetch).parseIntent('something please');
  check('LLM fills gaps the rules left', gi2.maxPricePaise === 15000 && gi2.craving === 'noodles' && gi2.deliverBy === '20:00');
  let sentBody = '';
  const spyFetch = (async (_u: unknown, init?: RequestInit) => { sentBody = String(init?.body); return reply({ orderedOptionIds: ['zzz', 'b', 'b'] })(); }) as typeof fetch;
  const rr = await mk(spyFetch).rankOptions(ruleIntent, [{ ...cands[0]!, userId: 'u1', address: 'secret', latitude: 1 } as MinimalRankCandidate, cands[1]!]);
  check('HTTP rank: unknown ids dropped, missing appended', JSON.stringify(rr) === JSON.stringify(['b', 'a']), rr);
  check('HTTP rank payload strips extra fields', !/u1|secret|latitude/.test(sentBody) && /json_schema/.test(sentBody) && /"strict":true/.test(sentBody), sentBody.slice(0, 200));
  check('factory: no key -> rule-based', createMealAssistantLLM({}) instanceof RuleBasedMealLLM);
  check('factory: NODE_ENV=test -> rule-based', createMealAssistantLLM({ NODE_ENV: 'test', GEMINI_API_KEY: 'k' }) instanceof RuleBasedMealLLM);
  check('factory: key -> Gemini', createMealAssistantLLM({ LLM_API_KEY: 'k' }) instanceof GeminiMealLLM);
  check('factory: explicit LLM_BASE_URL -> HTTP provider', createMealAssistantLLM({ LLM_API_KEY: 'k', LLM_BASE_URL: 'https://x.test/v1' }) instanceof HttpJsonMealLLM);

  console.log('cross-cutting');
  check('every 200 response carries Swiggy attribution', bodies.length > 5 && bodies.every((x) => x.attribution?.text === 'Powered by Swiggy' && x.attribution?.provider === 'swiggy'));
  resetRateLimits();
  const codes: number[] = [];
  for (let i = 0; i < 31; i++) codes.push((await app.inject({ method: 'POST', url: '/agent/search', headers: { 'x-test-user-id': 'u1' }, payload: { prompt: 'hungry' } })).statusCode);
  check('rate limit: 30/min then 429', codes.slice(0, 30).every((c) => c === 200) && codes[30] === 429, codes.join());

  await app.close();
  await db.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
