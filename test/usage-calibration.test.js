'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LogScanner, UsageCalibrator, ingest, estimateRate, emptyState, weightOf, normModel, MAX_GAP_MS } = require('../src/main/usage-calibration');

const MIN = 60000;
const line = (id, model, u, at) => JSON.stringify({
  type: 'assistant', timestamp: new Date(at).toISOString(), requestId: `req-${id}`,
  message: { id, model, usage: { input_tokens: u[0], output_tokens: u[1], cache_creation_input_tokens: u[2], cache_read_input_tokens: u[3] } },
});

test('weights: model ids are normalised and Opus weighs more than Sonnet, Sonnet more than Haiku', () => {
  assert.strictEqual(normModel('claude-opus-5-5[1m]'), 'claude-opus-5-5');
  assert.strictEqual(normModel('claude-sonnet-5-5-20261101'), 'claude-sonnet-5-5');
  assert.strictEqual(normModel('claude-sonnet-5'), 'claude-sonnet-5');
  const u = { input: 1000, output: 1000, cacheWrite: 10000, cacheRead: 100000 };
  const opus = weightOf('claude-opus-5-5', u);
  const sonnet = weightOf('claude-sonnet-5-5', u);
  const haiku = weightOf('claude-haiku-5-5', u);
  assert.ok(opus > sonnet && sonnet > haiku, `${opus} > ${sonnet} > ${haiku}`);
  assert.ok(weightOf('claude-sonnet-5-5', { ...u, cacheRead: 0 }) < sonnet, 'cache reads count toward the weight');
});

test('LogScanner: baseline first, then only new replies, each reply once, older copied lines ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calib-'));
  const proj = path.join(dir, 'D--proj');
  fs.mkdirSync(path.join(proj, 'sess', 'subagents'), { recursive: true });
  const a = path.join(proj, 'a.jsonl');
  const now = Date.now();
  fs.writeFileSync(a, `${line('m0', 'claude-sonnet-5-5', [10, 10, 0, 0], now - 60 * MIN)}\n`);
  const s = new LogScanner({ root: dir });
  const base = s.scan(now - 10 * MIN);
  assert.strictEqual(base.baseline, true);
  assert.strictEqual(base.usd, 0, 'the baseline counts nothing');

  // The same reply written twice (one line per content block), a partial line, a new subagent file,
  // and a line copied from an older session (timestamp before the last scan).
  const u = [1000, 2000, 3000, 50000];
  fs.appendFileSync(a, `${line('m1', 'claude-sonnet-5-5', u, now - 5 * MIN)}\n${line('m1', 'claude-sonnet-5-5', u, now - 5 * MIN)}\n${line('m2', 'claude-opus-5-5', u, now - 4 * MIN)}\n{"type":"assist`);
  fs.writeFileSync(path.join(proj, 'sess', 'subagents', 'agent-x.jsonl'), `${line('m3', 'claude-haiku-5-5', u, now - 3 * MIN)}\n${line('old', 'claude-opus-5-5', u, now - 3 * 3600000)}\n`);
  const r = s.scan(now);
  assert.strictEqual(r.baseline, false);
  assert.strictEqual(r.replies, 3);
  const expected = weightOf('claude-sonnet-5-5', { input: 1000, output: 2000, cacheWrite: 3000, cacheRead: 50000 })
    + weightOf('claude-opus-5-5', { input: 1000, output: 2000, cacheWrite: 3000, cacheRead: 50000 })
    + weightOf('claude-haiku-5-5', { input: 1000, output: 2000, cacheWrite: 3000, cacheRead: 50000 });
  assert.ok(Math.abs(r.usd - expected) < 1e-5, `${r.usd} vs ${expected}`);
  assert.strictEqual(r.tokens, 3 * 6000, 'tokens = input + output + cache writes');

  // The partial line is completed later: counted then, once.
  fs.appendFileSync(a, `ant","timestamp":"${new Date(now).toISOString()}","message":{"id":"m4","model":"claude-sonnet-5-5","usage":{"input_tokens":5,"output_tokens":5,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}\n`);
  const r2 = s.scan(now + MIN);
  assert.strictEqual(r2.replies, 1);
  assert.strictEqual(r2.tokens, 10);
  assert.strictEqual(s.scan(now + 2 * MIN).usd, 0, 'nothing new');
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Samples every 5 min; `perPct` dollars of local spend per 1% of the weekly window. */
function simulate({ steps = 60, perPct = 10, spendPerStep = 4, extra = () => 0, start = Date.UTC(2026, 11, 1) } = {}) {
  const st = emptyState();
  let usedExact = 20.3;
  const resetsAt = start + 5 * 86400000;
  for (let i = 0; i <= steps; i++) {
    const usd = i === 0 ? 0 : spendPerStep;
    if (i) usedExact += usd / perPct + extra(i);
    ingest(st, { at: start + i * 5 * MIN, week: { used: Math.floor(usedExact), resetsAt }, five: null, usd, tokens: usd * 50000, baseline: i === 0 });
  }
  return st;
}

test('calibration: tick-to-tick segments give the spend per 1% of the weekly window', () => {
  const st = simulate({ steps: 120, perPct: 10, spendPerStep: 4 });
  assert.ok(st.segments.week.length >= 20);
  const r = estimateRate(st.segments.week, Date.UTC(2026, 11, 1) + 10 * 3600000);
  assert.ok(Math.abs(r.usdPerPct - 10) / 10 < 0.1, `≈ 10 $ per 1%, got ${r.usdPerPct}`);
  assert.ok(Math.abs(r.tokensPerPct - 500000) / 500000 < 0.1);
  assert.strictEqual(r.confidence, 'high');
});

test('calibration: use elsewhere (claude.ai, phone) shows up as low outliers and is dropped', () => {
  // Every 15th step someone used 2% of the weekly limit outside this computer.
  const st = simulate({ steps: 180, perPct: 10, spendPerStep: 4, extra: (i) => (i % 15 === 0 ? 2 : 0) });
  const r = estimateRate(st.segments.week, Date.UTC(2026, 11, 2));
  assert.ok(r.dropped > 0, 'some segments were dropped');
  assert.ok(Math.abs(r.usdPerPct - 10) / 10 < 0.25, `still ≈ 10, got ${r.usdPerPct}`);
});

test('calibration: a gap between samples, a baseline scan or a window reset break the open segment', () => {
  const st = emptyState();
  const t0 = Date.UTC(2026, 11, 1);
  const R = t0 + 3 * 86400000;
  const s = (i, used, usd, extra = {}) => ingest(st, { at: t0 + i * 5 * MIN, week: { used, resetsAt: R }, five: null, usd, tokens: 0, ...extra });
  s(0, 10, 0, { baseline: true });
  s(1, 11, 5); // first tick: the segment opens here
  s(2, 11, 5);
  ingest(st, { at: t0 + 2 * 5 * MIN + MAX_GAP_MS + MIN, week: { used: 12, resetsAt: R }, five: null, usd: 30, tokens: 0 }); // after a gap
  assert.strictEqual(st.segments.week.length, 0, 'the gap broke the segment');
  // A new weekly window (reset moved): no segment across it.
  ingest(st, { at: t0 + 3 * 3600000, week: { used: 1, resetsAt: R + 7 * 86400000 }, five: null, usd: 5, tokens: 0 });
  assert.strictEqual(st.segments.week.length, 0);
  assert.strictEqual(estimateRate([], Date.now()), null);
});

test('trackers: the account weekly increase since a mission began, across a reset', () => {
  const st = emptyState();
  const t0 = Date.UTC(2026, 11, 1);
  st.trackers.ms1 = { since: t0, acctPct: 0, localUsd: 0, lastUsed: 40, lastReset: t0 + 86400000, gaps: 0, endedAt: null };
  ingest(st, { at: t0, week: { used: 40, resetsAt: t0 + 86400000 }, five: null, usd: 0, tokens: 0, baseline: true });
  ingest(st, { at: t0 + 5 * MIN, week: { used: 43, resetsAt: t0 + 86400000 }, five: null, usd: 12, tokens: 0 });
  ingest(st, { at: t0 + 10 * MIN, week: { used: 2, resetsAt: t0 + 8 * 86400000 }, five: null, usd: 6, tokens: 0 }); // the week reset
  assert.strictEqual(st.trackers.ms1.acctPct, 5);
  assert.strictEqual(st.trackers.ms1.localUsd, 18);
});

test('UsageCalibrator: samples the CLI limits + logs, persists segments and trackers, reports a view', async () => {
  let t = Date.UTC(2026, 11, 1);
  let used = 30;
  const saved = {};
  const fakeStore = { get: (k) => saved[k], set: (k, v) => { saved[k] = JSON.parse(JSON.stringify(v)); } };
  let first = true;
  const scanner = { scan: () => { const r = { usd: first ? 0 : 5, tokens: first ? 0 : 250000, replies: 1, baseline: first }; first = false; return r; } };
  const cal = new UsageCalibrator({
    readLimits: async () => ({ windows: [{ label: '5-hour', remaining: 100 - used, resetsAt: t + 3 * 3600000 }, { label: 'Weekly', remaining: 100 - used, resetsAt: t + 4 * 86400000 }] }),
    store: fakeStore, scanner, now: () => t,
  });
  await cal.sample();
  cal.track('ms1');
  for (let i = 0; i < 12; i++) { t += 5 * MIN; used += 0.5; await cal.sample(); }
  const v = cal.view();
  assert.ok(v.latest && v.latest.week.used === 36);
  assert.ok(v.rates.week && Math.abs(v.rates.week.usdPerPct - 10) < 0.01, JSON.stringify(v.rates.week));
  assert.strictEqual(cal.tracker('ms1').acctPct, 6);
  assert.ok(saved.usageCalibration.segments.week.length > 0, 'persisted');
  const again = new UsageCalibrator({ readLimits: async () => ({ windows: [] }), store: fakeStore, now: () => t });
  assert.ok(again.rates().week, 'the learned rate survives a restart');
  assert.strictEqual(await again.sample(), null, 'no limits reported → no sample');
  assert.ok(again.view().error);
});
