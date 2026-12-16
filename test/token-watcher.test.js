const test = require('node:test');
const assert = require('node:assert/strict');
const TokenWatcher = require('../src/main/token-watcher');

const fakeStore = (initial = {}) => {
  const data = { tokenUsage: initial };
  return { get: (k) => data[k], set: (k, v) => { data[k] = v; }, data };
};
const usage = (costUsd, extra = {}) => ({ input: 1, output: 10, cacheWrite: 100, cacheRead: 1000, turns: 1, costUsd, ...extra });

// agent-manager.js emits THIS TURN's cost (costCumulative:false); the watcher just sums it (it keeps no baseline).
test('recordRealUsage sums per-turn costs as they come (no de-cumulation)', () => {
  const w = new TokenWatcher(fakeStore());
  w.recordRealUsage('s1', 'coding', usage(0.5, { costCumulative: false }));
  w.recordRealUsage('s1', 'coding', usage(0.2, { costCumulative: false }));
  w.recordRealUsage('s1', 'coding', usage(0.05, { costCumulative: false }));
  const st = w.getStats('s1');
  assert.ok(Math.abs(st.totalCostUsd - 0.75) < 1e-9);
  assert.ok(Math.abs(st.perAgentCost.coding - 0.75) < 1e-9);
  assert.deepEqual(w.getHistory('s1').map((h) => Math.round(h.cost * 100) / 100), [0.5, 0.2, 0.05]);
});

test('costs are kept per (session, agent)', () => {
  const w = new TokenWatcher(fakeStore());
  w.recordRealUsage('s1', 'coding', usage(0.5));
  w.recordRealUsage('s1', 'reviewer', usage(0.1));
  w.recordRealUsage('s2', 'coding', usage(0.3));
  w.recordRealUsage('s1', 'coding', usage(0.1));
  assert.ok(Math.abs(w.getStats('s1').totalCostUsd - 0.7) < 1e-9);
  assert.ok(Math.abs(w.getStats('s2').totalCostUsd - 0.3) < 1e-9);
});

test('a smaller cost than the previous turn is NOT read as a restart (no baseline here)', () => {
  const w = new TokenWatcher(fakeStore());
  w.recordRealUsage('s1', 'coding', usage(0.8));
  w.recordRealUsage('s1', 'coding', usage(0.2));
  assert.ok(Math.abs(w.getStats('s1').totalCostUsd - 1.0) < 1e-9);
});

test('Codex (costKnown:false): cost stays 0 and the agent is listed as n/a; real cost later clears it', () => {
  const w = new TokenWatcher(fakeStore());
  w.recordRealUsage('s1', 'coding', usage(0, { costKnown: false }));
  w.recordRealUsage('s1', 'coding', usage(0, { costKnown: false }));
  assert.equal(w.getStats('s1').totalCostUsd, 0);
  assert.deepEqual(w.getStats('s1').costUnavailable, ['coding']);
  w.recordRealUsage('s1', 'reviewer', usage(0.1));
  assert.deepEqual(w.getStats('s1').costUnavailable, ['coding']);
  w.recordRealUsage('s1', 'coding', usage(0.3)); // provider switched to a costed one
  assert.deepEqual(w.getStats('s1').costUnavailable, []);
});

test('stored entries with cumulative per-call costs are repaired once on load', () => {
  const hist = [
    { timestamp: 1, agent: 'aminDamon', tokens: 10, cost: 0.03, cumulative: 10, cumulativeCost: 0.03 },
    { timestamp: 2, agent: 'coding', tokens: 10, cost: 0.5, cumulative: 20, cumulativeCost: 0.53 },
    { timestamp: 3, agent: 'aminDamon', tokens: 10, cost: 0.04, cumulative: 30, cumulativeCost: 0.57 },
    { timestamp: 4, agent: 'coding', tokens: 10, cost: 0.7, cumulative: 40, cumulativeCost: 1.27 },
  ];
  const store = fakeStore({ s1: { budget: 100000, total: 40, perAgent: {}, history: hist, lastLevel: 'none', totalCost: 1.27, perAgentCost: { aminDamon: 0.07, coding: 1.2 } } });
  const w = new TokenWatcher(store);
  const st = w.getStats('s1');
  assert.ok(Math.abs(st.totalCostUsd - 0.74) < 1e-9);
  assert.ok(Math.abs(st.perAgentCost.coding - 0.7) < 1e-9);
  assert.ok(Math.abs(st.perAgentCost.aminDamon - 0.04) < 1e-9);
  // Reload must not repair a second time.
  w.flush();
  const w2 = new TokenWatcher(store);
  assert.ok(Math.abs(w2.getStats('s1').totalCostUsd - 0.74) < 1e-9);
});

test('budget level follows the current context of the fullest agent, not the cumulative tokens', () => {
  const w = new TokenWatcher(fakeStore());
  // 16 turns that each write 10k of cache: 160k cumulative, but the context is only 40k.
  let warning = null;
  for (let i = 0; i < 16; i++) warning = w.recordRealUsage('s1', 'analyze', usage(0.1 * (i + 1), { cacheWrite: 10000, context: 40000 })) || warning;
  w.recordRealUsage('s1', 'aminDamon', usage(0.01, { context: 9000 }));
  const st = w.getStats('s1');
  assert.ok(st.totalTokens > 160000);
  assert.equal(st.contextTokens, 40000);
  assert.equal(st.percentOfBudget, 40);
  assert.equal(st.warningLevel, 'none');
  assert.equal(warning, null);
  // The context grows past 75% of the 100k budget: one warning, measured in context tokens.
  const hit = w.recordRealUsage('s1', 'analyze', usage(2, { context: 80000 }));
  assert.equal(hit.level, 'warning');
  assert.equal(hit.tokensUsed, 80000);
  // A compressed / restarted agent reports a small context again: the level drops.
  w.recordRealUsage('s1', 'analyze', usage(0.1, { context: 12000 }));
  assert.equal(w.getStats('s1').warningLevel, 'none');
  w.resetSession('s1');
  assert.equal(w.getStats('s1').contextTokens, 0);
});

test('without a context figure the budget falls back to the cumulative count; old stored entries start at 0', () => {
  const w = new TokenWatcher(fakeStore({ old: { budget: 100000, total: 111157, perAgent: {}, history: [], lastLevel: 'critical', costFixed: true } }));
  assert.equal(w.getStats('old').warningLevel, 'none');
  w.recordRealUsage('s1', 'coding', usage(0.1));
  w.recordRealUsage('s1', 'coding', usage(0.2));
  assert.equal(w.getStats('s1').contextTokens, 222);
});

test('entries created by the fixed code are never "repaired" on the next load', () => {
  const store = fakeStore();
  const w = new TokenWatcher(store);
  w.recordRealUsage('s1', 'coding', usage(0.5));
  w.recordRealUsage('s1', 'coding', usage(0.2)); // per-turn costs
  w.flush();
  const w2 = new TokenWatcher(store);
  assert.ok(Math.abs(w2.getStats('s1').totalCostUsd - 0.7) < 1e-9);
});
