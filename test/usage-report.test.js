const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport } = require('../src/main/usage-report');
const { createUsageLedger, dayOf } = require('../src/main/usage-ledger');

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0, 0).getTime();
const NOW = at(2026, 3, 15, 18);
const row = (ts, extra = {}) => ({
  ts, day: dayOf(ts), hour: new Date(ts).getHours(), session: 's1', project: 'D:\\work\\site', agent: 'coding', model: 'claude-sonnet-5', provider: 'claude',
  in: 10, out: 20, cw: 100, cr: 1000, turns: 1, cost: 0.5, naTurns: 0, ...extra,
});
const rep = (rows, o = {}) => buildReport({ rows, now: NOW, ...o });

test('scopes: chat, project (any chat, deleted ones too) and app', () => {
  const rows = [
    row(at(2026, 3, 14), { session: 's1' }),
    row(at(2026, 3, 14), { session: 's2' }),                                  // other chat, same project
    row(at(2026, 3, 14), { session: 's3', project: 'D:\\other' }),            // other project
  ];
  assert.equal(rep(rows, { scope: 'chat', sessionId: 's1' }).kpi.turns, 1);
  assert.equal(rep(rows, { scope: 'project', projectPath: 'd:/WORK/site/' }).kpi.turns, 2); // path spelling does not matter on Windows
  assert.equal(rep(rows, { scope: 'app' }).kpi.turns, 3);
  assert.equal(rep(rows, { scope: 'chat' }).hasData, false);                // no chat selected
  assert.equal(rep(rows, { scope: 'project' }).hasData, false);
  assert.equal(rep(rows, { scope: 'nonsense' }).scope, 'app');
});

test('project and app scope keep deleted chats; byChat labels them, byProject uses the folder name', () => {
  const rows = [row(at(2026, 3, 14), { session: 'gone', cost: 2 }), row(at(2026, 3, 14), { session: 'live', cost: 1 })];
  const p = rep(rows, { scope: 'project', projectPath: 'D:\\work\\site', labels: { sessions: { live: 'My chat' } } });
  assert.deepEqual(p.byChat.map((c) => [c.label, c.deleted]), [['Deleted chat', true], ['My chat', false]]);
  const a = rep([...rows, row(at(2026, 3, 14), { project: null })], { scope: 'app' });
  assert.deepEqual(a.byProject.map((x) => x.label), ['site', 'Unknown project']);
  assert.equal(a.byChat, null);
  assert.equal(p.byProject, null);
});

test('KPIs: tokens exclude cache reads, cache ratio is cacheRead share of input side', () => {
  const r = rep([row(at(2026, 3, 14), { in: 100, out: 50, cw: 50, cr: 800, cost: 0.4, turns: 2 })], { scope: 'app' });
  assert.equal(r.kpi.tokens, 200);
  assert.equal(r.kpi.cacheRead, 800);
  assert.ok(Math.abs(r.kpi.cacheRatio - 800 / 950) < 1e-9);
  assert.equal(r.kpi.turns, 2);
  assert.ok(Math.abs(r.kpi.avgCostPerTurn - 0.2) < 1e-9);
  assert.equal(r.kpi.activeDays, 1);
  assert.equal(rep([row(at(2026, 3, 14), { in: 0, cw: 0, cr: 0, out: 5 })]).kpi.cacheRatio, null);
});

test('range window and the previous period comparison', () => {
  const rows = [
    row(at(2026, 3, 14), { cost: 3 }),   // current 7 days (Mar 9..15)
    row(at(2026, 3, 9), { cost: 1 }),
    row(at(2026, 3, 8), { cost: 1 }),    // previous 7 days (Mar 2..8)
    row(at(2026, 3, 2), { cost: 1 }),
    row(at(2026, 2, 28), { cost: 50 }),  // outside both
  ];
  const r = rep(rows, { scope: 'app', range: '7d' });
  assert.equal(r.from, '2026-03-09');
  assert.equal(r.to, '2026-03-15');
  assert.equal(r.prevFrom, '2026-03-02');
  assert.equal(r.prevTo, '2026-03-08');
  assert.ok(Math.abs(r.kpi.cost - 4) < 1e-9);
  assert.ok(Math.abs(r.kpi.prev.cost - 2) < 1e-9);
  assert.ok(Math.abs(r.kpi.delta.cost - 1) < 1e-9); // +100%
  assert.equal(r.trend.length, 7);
  assert.equal(r.prevTrend.length, 7);
  assert.equal(r.prevTrend[0].day, '2026-03-02');
});

test('"all" range has no previous period and starts at the first recorded day', () => {
  const r = rep([row(at(2026, 3, 1)), row(at(2026, 3, 14))], { scope: 'app', range: 'all' });
  assert.equal(r.from, '2026-03-01');
  assert.equal(r.trend.length, 15);
  assert.equal(r.kpi.prev, null);
  assert.equal(r.kpi.delta, null);
  assert.equal(r.prevTrend, null);
});

test('trend is dense (zero days included) and sums per day', () => {
  const r = rep([row(at(2026, 3, 13), { cost: 1 }), row(at(2026, 3, 13, 20), { cost: 2 })], { scope: 'app', range: '7d' });
  assert.equal(r.trend.length, 7);
  assert.equal(r.trend.find((d) => d.day === '2026-03-13').cost, 3);
  assert.equal(r.trend.find((d) => d.day === '2026-03-12').cost, 0);
});

test('breakdowns: by agent, model and provider with shares; cost-unknown agents are flagged', () => {
  const rows = [
    row(at(2026, 3, 14), { agent: 'coding', cost: 3 }),
    row(at(2026, 3, 14), { agent: 'docs', model: 'claude-haiku-5-5', cost: 1 }),
    row(at(2026, 3, 14), { agent: 'flow', provider: 'codex', model: 'gpt-x', cost: 0, naTurns: 1 }),
  ];
  const r = rep(rows, { scope: 'app' });
  assert.deepEqual(r.byAgent.map((a) => a.key), ['coding', 'docs', 'flow']);
  assert.ok(Math.abs(r.byAgent[0].share - 0.75) < 1e-9);
  assert.equal(r.byAgent[2].costNA, true);
  assert.equal(r.byModel.length, 3);
  assert.deepEqual(r.byProvider.map((p) => p.key).sort(), ['claude', 'codex']);
});

test('heatmap uses weekday (Monday first) and hour of raw rows only', () => {
  const sunday = at(2026, 3, 15, 9); // 2026-03-15 is a Sunday
  const monday = at(2026, 3, 9, 14);
  const old = { ...row(at(2026, 3, 10)), hour: null }; // aggregated day: no hour
  const r = rep([row(sunday, { turns: 2 }), row(monday), old], { scope: 'app' });
  assert.equal(r.heatmap.cells[6][9], 2);
  assert.equal(r.heatmap.cells[0][14], 1);
  assert.equal(r.heatmap.total, 3);
  assert.equal(r.heatmap.max, 2);
});

const ids = (r) => r.insights.map((i) => i.id);

test('insights: spend change vs previous period (warn up, good down, quiet below the threshold)', () => {
  const prev = [row(at(2026, 3, 5), { cost: 1 })];
  const up = rep([...prev, row(at(2026, 3, 12), { cost: 2 })], { scope: 'app', range: '7d' });
  assert.ok(ids(up).includes('cost-change'));
  assert.equal(up.insights.find((i) => i.id === 'cost-change').level, 'warn');
  const down = rep([row(at(2026, 3, 5), { cost: 4 }), row(at(2026, 3, 12), { cost: 1 })], { scope: 'app', range: '7d' });
  assert.equal(down.insights.find((i) => i.id === 'cost-change').level, 'good');
  const flat = rep([...prev, row(at(2026, 3, 12), { cost: 1.1 })], { scope: 'app', range: '7d' });
  assert.ok(!ids(flat).includes('cost-change'));
});

test('insights: a daily spend spike needs a baseline and a minimum amount', () => {
  const base = [8, 9, 10, 11, 12].map((d) => row(at(2026, 3, d), { cost: 0.2 }));
  const spike = rep([...base, row(at(2026, 3, 15), { cost: 1.5 })], { scope: 'app', range: '30d' });
  assert.ok(ids(spike).includes('cost-spike'));
  assert.ok(!ids(rep([...base, row(at(2026, 3, 15), { cost: 0.3 })], { scope: 'app', range: '30d' })).includes('cost-spike'));
  assert.ok(!ids(rep([row(at(2026, 3, 14), { cost: 0.2 }), row(at(2026, 3, 15), { cost: 3 })], { scope: 'app', range: '30d' })).includes('cost-spike')); // < 3 baseline days
});

test('insights: concentration, low cache, expensive turns, cost-unknown, peak time', () => {
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(row(at(2026, 3, 14, 10), { cost: 0.9, in: 50000, cw: 50000, cr: 1000, agent: 'coding' }));
  rows.push(row(at(2026, 3, 14, 11), { agent: 'docs', cost: 0.2 }));
  rows.push(row(at(2026, 3, 14, 11), { agent: 'flow', provider: 'codex', cost: 0, naTurns: 1 }));
  for (let i = 0; i < 8; i++) rows.push(row(at(2026, 3, 14, 10), { agent: 'docs', cost: 0.01 }));
  const r = rep(rows, { scope: 'app' });
  for (const id of ['agent-concentration', 'low-cache', 'expensive-turns', 'cost-na', 'peak-time']) assert.ok(ids(r).includes(id), id);
  // warnings are listed before info
  const levels = r.insights.map((i) => i.level);
  assert.deepEqual(levels, [...levels].sort((a, b) => ({ warn: 0, good: 1, info: 2 }[a] - { warn: 0, good: 1, info: 2 }[b])));
});

test('insights: a high cache hit rate is reported as good news', () => {
  const r = rep([row(at(2026, 3, 14), { in: 1000, cw: 1000, cr: 500000, cost: 0.05 })], { scope: 'app' });
  assert.equal(r.insights.find((i) => i.id === 'high-cache').level, 'good');
});

test('no data: empty report, no insights, hasAnyData tells whether other ranges have data', () => {
  const none = rep([], { scope: 'app' });
  assert.equal(none.hasData, false);
  assert.deepEqual(none.insights, []);
  assert.equal(none.kpi.turns, 0);
  assert.equal(none.trend.length, 30);
  const old = rep([row(at(2026, 1, 1))], { scope: 'app', range: '7d' });
  assert.equal(old.hasData, false);
  assert.equal(old.hasAnyData, true);
});

test('end to end: ledger rows (raw + condensed) feed the report', () => {
  const clock = { t: at(2025, 11, 1) };
  const ledger = createUsageLedger({ store: { get() {}, set() {} }, now: () => clock.t, resolveProject: () => 'D:\\work\\site' });
  const e = { sessionId: 's1', agent: 'coding', input: 10, output: 20, cacheWrite: 100, cacheRead: 1000, turns: 1, costUsd: 1, costKnown: true, provider: 'claude', model: 'm' };
  ledger.record(e);                       // will be condensed
  clock.t = at(2026, 3, 14); ledger.record(e);
  clock.t = NOW; ledger.compact();
  const r = buildReport({ rows: ledger.rows(), scope: 'chat', sessionId: 's1', range: 'all', now: NOW });
  assert.equal(r.kpi.turns, 2);
  assert.equal(r.kpi.cost, 2);
  assert.equal(r.heatmap.total, 1); // the condensed day has no hour
  assert.equal(r.trend.length, 135); // 2025-11-01 .. 2026-03-15, dense
});
