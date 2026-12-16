const test = require('node:test');
const assert = require('node:assert/strict');
const { claudeLimits, codexLimits } = require('../src/main/providers/account-limits');

test('Claude limits distinguish an unused window from a missing utilization', () => {
  const reset = '2026-12-01T10:00:00Z';
  const report = claudeLimits({ rate_limits: {
    five_hour: { utilization: 0, resets_at: reset },
    seven_day: { utilization: 100 },
    seven_day_sonnet: { utilization: null },
    model_scoped: [{ display_name: 'Fable', utilization: 24.5 }],
    extra_usage: { is_enabled: false, utilization: 0 },
  } });
  assert.deepEqual(report.windows, [
    { label: '5-hour', remaining: 100, resetsAt: Date.parse(reset) },
    { label: 'Weekly', remaining: 0, resetsAt: null },
    { label: 'Weekly · Fable', remaining: 75.5, resetsAt: null },
  ]);
});

test('Codex uses the reported durations, deduplicates the default bucket and keeps a zero balance', () => {
  const base = { limitId: 'codex', primary: { windowDurationMins: 10080, usedPercent: 35, resetsAt: 1800000000 }, credits: { balance: '0' } };
  const report = codexLimits({ rateLimits: base, rateLimitsByLimitId: {
    codex: base, other: { limitName: 'Other model', secondary: { windowDurationMins: 300, usedPercent: 90 } },
  } });
  assert.deepEqual(report, { windows: [
    { label: 'Weekly', remaining: 65, resetsAt: 1800000000000 },
    { label: '5-hour · Other model', remaining: 10, resetsAt: null },
  ], balance: '0' });
  assert.deepEqual(codexLimits({ rateLimits: base }).windows, report.windows.slice(0, 1));
});

test('Accounts without quota data do not acquire a fictional balance or window', () => {
  assert.deepEqual(codexLimits(null), { windows: [], balance: null });
  assert.deepEqual(claudeLimits({ rate_limits: null }), { windows: [] });
  assert.equal(codexLimits({ rateLimits: { credits: { unlimited: true } } }).balance, 'Unlimited');
});
