import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RuleBasedMealLLM } from '../agent/llm';
import { deterministicPlanSummary, executeReadOnlyPlan, MAX_READ_ONLY_STEPS, ReadOnlyPlanSchema, type ReadOnlyPlan } from '../agent/orchestration';
import { world } from './helpers';

const twoStepPlan: ReadOnlyPlan = {
  steps: [
    { tool: 'BUDGET_RETRIEVAL', args: {} },
    { tool: 'COIN_BALANCE', args: {} },
  ],
  clarificationQuestion: null,
};

test('multi-tool request runs the planner-selected tools and summarizes actual observations', async () => {
  let selected = '';
  const llm = Object.assign(new RuleBasedMealLLM(), {
    planReadOnlyTools: async (prompt: string) => {
      selected = prompt;
      return twoStepPlan;
    },
    summarizeReadOnlyResults: async (_prompt: string, observations: unknown[]) => {
      const rows = observations as { tool: string; ok: boolean; result?: Record<string, unknown> }[];
      assert.deepEqual(rows.map((x) => x.tool), ['BUDGET_RETRIEVAL', 'COIN_BALANCE']);
      assert.equal(rows.every((x) => x.ok), true);
      return `Budget remaining: ${(rows[0]!.result!.remainingPaise as number) / 100}; coins: ${rows[1]!.result!.availableCoins}.`;
    },
  });
  const w = await world(1, llm);
  try {
    const response = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Check my budget and coin balance.' });
    assert.equal(selected, 'Check my budget and coin balance.');
    assert.equal(response.status, 200, response.raw);
    assert.match(response.body.assistantMessage, /Budget remaining: .* coins:/);
    assert.deepEqual(response.body.result.orchestration.map((x: { tool: string }) => x.tool), ['BUDGET_RETRIEVAL', 'COIN_BALANCE']);
  } finally { await w.close(); }
});

test('strict plan rejects unknown tools, malformed arguments, and plans above the execution limit', () => {
  assert.throws(() => ReadOnlyPlanSchema.parse({ steps: [{ tool: 'PLACE_ORDER', args: {} }], clarificationQuestion: null }));
  assert.throws(() => ReadOnlyPlanSchema.parse({ steps: [{ tool: 'FOOD_SEARCH', args: { query: 'dosa', price: 1 } }], clarificationQuestion: null }));
  assert.throws(() => ReadOnlyPlanSchema.parse({ steps: Array.from({ length: MAX_READ_ONLY_STEPS + 1 }, () => ({ tool: 'COIN_BALANCE', args: {} })), clarificationQuestion: null }));
});

test('tool failure preserves successful results and produces an honest partial summary', async () => {
  const w = await world(1);
  try {
    const result = await executeReadOnlyPlan({
      db: w.db,
      gateway: { callAsLlm: async () => { throw new Error('simulated provider outage'); }, call: async () => { throw new Error('not used'); } },
      llm: new RuleBasedMealLLM(),
    }, 'u1', {
      steps: [{ tool: 'BUDGET_RETRIEVAL', args: {} }, { tool: 'DINEOUT_SEARCH', args: {} }],
      clarificationQuestion: null,
    });
    assert.equal(result.observations[0]!.ok, true);
    assert.equal(result.observations[1]!.ok, false);
    assert.match(deterministicPlanSummary(result.observations), /could not be completed/);
  } finally { await w.close(); }
});

test('planner observes completed results before selecting a follow-up tool and stays within the call cap', async () => {
  const w = await world(1);
  const seen: unknown[][] = [];
  try {
    const result = await executeReadOnlyPlan({
      db: w.db,
      gateway: { callAsLlm: async () => { throw new Error('not used'); }, call: async () => { throw new Error('not used'); } },
      llm: new RuleBasedMealLLM(),
    }, 'u1', { steps: [{ tool: 'BUDGET_RETRIEVAL', args: {} }], clarificationQuestion: null }, async (observations) => {
      seen.push(structuredClone(observations));
      return observations.length === 1
        ? { steps: [{ tool: 'COIN_BALANCE', args: {} }], clarificationQuestion: null }
        : { steps: [], clarificationQuestion: null };
    });
    assert.equal(seen[0]!.length, 1);
    assert.equal((seen[0]![0] as { ok: boolean }).ok, true);
    assert.deepEqual(result.observations.map((x) => x.tool), ['BUDGET_RETRIEVAL', 'COIN_BALANCE']);
    assert.ok(result.observations.length <= MAX_READ_ONLY_STEPS);
  } finally { await w.close(); }
});

test('missing information asks for clarification without executing tools', async () => {
  const result = await executeReadOnlyPlan({
    db: {} as never,
    gateway: { callAsLlm: async () => { throw new Error('should not execute'); }, call: async () => { throw new Error('should not execute'); } },
    llm: new RuleBasedMealLLM(),
  }, 'u1', { steps: [], clarificationQuestion: 'Which restaurant do you mean?' });
  assert.equal(result.clarificationQuestion, 'Which restaurant do you mean?');
  assert.deepEqual(result.observations, []);
});

test('planner unavailability leaves the existing single-intent path and write confirmation gate intact', async () => {
  const w = await world(1);
  try {
    const read = await w.http('POST', '/agent/execute', 'u1', { prompt: 'How many coins do I have?' });
    assert.equal(read.status, 200);
    assert.equal(read.body.interpretation.intent, 'COIN_BALANCE');
    const write = await w.http('POST', '/agent/execute', 'u1', { prompt: 'Set my weekly budget to 500 rupees.' });
    assert.equal(write.status, 200);
    assert.equal(write.body.actionStatus, 'CONFIRMATION_REQUIRED');
    assert.ok(write.body.confirmation.token);
  } finally { await w.close(); }
});
