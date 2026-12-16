'use strict';
// Autopilot and the Claude subscription limits (weekly-limit cap, 5-hour guard, calibration) + the advisor chat.
const test = require('node:test');
const assert = require('node:assert');
const { AutopilotStore, sanitizeMission, paceOf, shareOf, MIN_MS, HOUR_MS } = require('../src/main/autopilot-store');
const prompts = require('../src/main/autopilot-prompts');
const { createAutopilotMain } = require('../src/main/autopilot-main');
const { FounderStore } = require('../src/main/founder-store');
const { createAdvisor, parseProposal, SID_PREFIX } = require('../src/main/autopilot-advisor');
const { AgentRegistry } = require('../src/main/agent-registry');
const { weightOf } = require('../src/main/usage-calibration');

const P = process.cwd();
const BRIEF = '# Damon Task\n\nBuild the MVP of a small Windows tool: quick launcher, notes, tasks and snippets.';
const T0 = new Date(2026, 11, 7, 9, 0, 0, 0).getTime();
const clock = () => { const c = { t: T0, now: () => c.t }; return c; };
const mission = (extra = {}) => ({ brief: BRIEF, briefName: 'task.md', budgetTokens: 10000000, durationHours: 96, power: 'medium', ...extra });
const OK = { time: 'ok', tokens: 'ok', estimate_tokens: 8000000, estimate_hours: 60, summary: 'fits', approach: 'foundation first' };
const usage = (n, w = 0) => ({ input: n / 2, output: n / 4, cacheWrite: n / 4, cacheRead: 0, weightedUsd: w });

function running(s, extra = {}) {
  s.setOn(P, true);
  s.start(P, mission(extra));
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  s.finishRun(P, a.id, { ok: true });
  const k = s.beginRun(P, { kind: 'kickoff', sessionId: 'K' });
  s.finishRun(P, k.id, { ok: true });
  return s.mission(P);
}
const quota = (c, over = {}) => ({
  at: c.now(), week: { used: 40, resetsAt: c.now() + 3 * 86400000 }, five: { used: 20, resetsAt: c.now() + 2 * HOUR_MS },
  rates: { week: { usdPerPct: 10, tokensPerPct: 500000, confidence: 'medium', segments: 5 }, five: { usdPerPct: 1, tokensPerPct: 50000, confidence: 'high', segments: 9 } },
  trackers: {}, ...over,
});

test('sanitizeMission: optional weekly-limit cap (0.5-100%, empty = none) and a 5-hour guard (default 80%, off)', () => {
  const f = sanitizeMission(mission());
  assert.strictEqual(f.maxWeeklyPct, null);
  assert.strictEqual(f.fiveHourGuard, 80);
  assert.strictEqual(sanitizeMission(mission({ maxWeeklyPct: '4', fiveHourGuard: null })).maxWeeklyPct, 4);
  assert.strictEqual(sanitizeMission(mission({ fiveHourGuard: 0 })).fiveHourGuard, null);
  assert.throws(() => sanitizeMission(mission({ maxWeeklyPct: 0.1 })), /weekly-limit share/);
  assert.throws(() => sanitizeMission(mission({ fiveHourGuard: 10 })), /5-hour guard/);
  assert.deepStrictEqual(sanitizeMission({ maxWeeklyPct: '' }, { partial: true }), { maxWeeklyPct: null });
});

test('share of the weekly limit: from the mission\'s weighted spend when calibrated, else the whole account increase', () => {
  const c = clock();
  const m = { id: 'ms1', usage: { weightedUsd: 25 } };
  assert.strictEqual(shareOf(m, quota(c)).week.used, 2.5);
  assert.strictEqual(shareOf(m, quota(c)).week.source, 'calibrated');
  const q = quota(c, { rates: { week: null, five: null }, trackers: { ms1: { acctPct: 3, localUsd: 50, lastUsed: 43 } } });
  assert.deepStrictEqual([shareOf(m, q).week.used, shareOf(m, q).week.source], [3, 'account']);
  const both = shareOf(m, quota(c, { trackers: { ms1: { acctPct: 3, localUsd: 50, lastUsed: 43 } } })).week;
  assert.strictEqual(both.crossCheck, 1.5, 'account increase × the mission\'s part of the local spend');
  assert.strictEqual(shareOf(m, null).week.used, null);
});

test('weekly cap is a warning only: no hold, no stop, no early end; one warning per cap value', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  s.setQuota(quota(c));
  running(s, { maxWeeklyPct: 4 });
  let p = paceOf(s.mission(P), c.now(), s.quota);
  assert.strictEqual(p.week.cap, 4);
  assert.ok(Math.abs(p.week.target - 3.72) < 1e-9 && Math.abs(p.week.work - 3.56) < 1e-9);
  const free = paceOf({ ...s.mission(P), maxWeeklyPct: null }, c.now(), s.quota);
  const r = s.beginRun(P, { kind: 'auto', sessionId: 'S' });
  assert.strictEqual(r.cap, free.runCap, 'the run cap follows the token budget only');
  // 1% of the weekly limit = 10 $ here: 20 $ is ahead of the weekly release, but nothing is held.
  s.recordUsage('S', usage(100000, 20));
  p = paceOf(s.mission(P), c.now(), s.quota);
  assert.strictEqual(p.week.used, 2);
  assert.ok(p.week.ahead && !p.ahead, 'the weekly pace does not hold sessions');
  // Past the cap: a warning, the run is not stopped, the mission keeps running.
  const o = s.recordUsage('S', usage(100000, 26));
  assert.strictEqual(o.over, null);
  assert.ok(s.mission(P).log.some((x) => /Warning: .*past your cap of 4%/.test(x.text)));
  s.recordUsage('S', usage(100000, 5));
  assert.strictEqual(s.mission(P).log.filter((x) => /past your cap/.test(x.text)).length, 1, 'warned once');
  s.finishRun(P, r.id, { ok: true });
  assert.strictEqual(s.mission(P).status, 'running');
  assert.notStrictEqual(s.nextAction(P, c.now()), 'final');
  assert.strictEqual(s.canRunAuto(P, c.now()), true);
  // The final report is not cut by the weekly cap either.
  s.update(P, { maxWeeklyPct: 5 });
  const f = s.beginRun(P, { kind: 'final', sessionId: 'F' });
  assert.strictEqual(s.recordUsage('F', usage(10000, 5)).over, null);
  assert.strictEqual(s.mission(P).log.filter((x) => /past your cap/.test(x.text)).length, 2, 'a new cap warns again');
  // A report that only points at the answer keeps the full answer.
  s.applyDecision(P, 'F', { autopilot: { report: 'same as above' } });
  const long = '# Final ' + 'x'.repeat(800);
  s.finishRun(P, f.id, { ok: true, response: long });
  assert.strictEqual(s.mission(P).final.report, long);
});

test('5-hour guard: no new session while the account\'s 5-hour window is at or above it; a stale reading does not hold', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  running(s);
  c.t += 7 * HOUR_MS; // a check-in would be due (the gap is 6 h for a 4-day mission)
  s.setQuota(quota(c, { five: { used: 85, resetsAt: c.now() + HOUR_MS } }));
  assert.strictEqual(paceOf(s.mission(P), c.now(), s.quota).five.hold, c.now() + HOUR_MS);
  assert.strictEqual(s.nextAction(P, c.now()), null);
  assert.strictEqual(s.canRunAuto(P, c.now()), false);
  s.setQuota(quota(c, { five: { used: 60, resetsAt: c.now() + HOUR_MS } }));
  assert.strictEqual(s.nextAction(P, c.now()), 'checkin');
  s.setQuota({ ...quota(c, { five: { used: 95, resetsAt: c.now() + HOUR_MS } }), at: c.now() - 2 * HOUR_MS });
  assert.strictEqual(paceOf(s.mission(P), c.now(), s.quota).five.hold, null, 'stale');
  s.update(P, { fiveHourGuard: null });
  assert.strictEqual(s.mission(P).fiveHourGuard, null);
});

test('recordUsage counts the weighted spend and the spend in the current 5-hour window', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  s.setQuota(quota(c));
  running(s);
  const r = s.beginRun(P, { kind: 'auto', sessionId: 'S' });
  s.recordUsage('S', usage(1000, 1.5));
  s.recordUsage('S', usage(1000, 0.5));
  let m = s.mission(P);
  assert.deepStrictEqual([m.usage.weightedUsd, m.usage.fiveUsd, m.runs.find((x) => x.id === r.id).weightedUsd], [2, 2, 2]);
  assert.strictEqual(paceOf(m, c.now(), s.quota).five.missionPct, 2);
  s.setQuota(quota(c, { five: { used: 1, resetsAt: c.now() + 5 * HOUR_MS } })); // a new 5-hour window
  s.recordUsage('S', usage(1000, 0.25));
  m = s.mission(P);
  assert.deepStrictEqual([m.usage.weightedUsd, m.usage.fiveUsd], [2.25, 0.25]);
});

test('prompts: the mission block tells aminDamon about the weekly cap and the 5-hour window; the assessment converts % to tokens', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  s.setQuota(quota(c));
  s.setOn(P, true);
  s.start(P, mission({ maxWeeklyPct: 4 }));
  const a = prompts.assessPrompt(s.mission(P), c.now(), { quota: s.quota });
  assert.match(a, /at most 4% of the weekly Claude limit \(1% ≈ 500,000 tokens[^)]*≈ 2,000,000 tokens\)/);
  const block = prompts.missionBlock(s.mission(P), c.now(), { quota: s.quota });
  assert.match(block, /ACCOUNT LIMITS: the mission may use at most 4% of the user's WEEKLY Claude limit[\s\S]*5-hour window is 20% used \(no new session starts at 80% or more\)/);
});

function mainWorld({ advisor = null } = {}) {
  const c = clock();
  const founders = new FounderStore({ now: c.now });
  founders.setEnabled(P, true);
  const listeners = new Set();
  let view = { latest: { at: c.now(), week: { used: 40, resetsAt: c.now() + 86400000 }, five: { used: 10, resetsAt: c.now() + HOUR_MS } }, rates: { week: { usdPerPct: 10, tokensPerPct: 500000, confidence: 'medium', segments: 4 }, five: null }, error: null };
  const tracked = [];
  const calibrator = {
    view: () => view, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    track: (id) => tracked.push(id), untrack: () => {}, tracker: () => null, sample: async () => view,
    set: (v) => { view = v; listeners.forEach((fn) => fn()); },
  };
  const stopped = [];
  const main = createAutopilotMain({
    founders: () => founders, keyOf: (p) => p, now: c.now, calibrator, weightOf, advisor,
    createChat: async () => ({ ok: true, session: { id: 'chat1' } }), runScheduled: () => new Promise(() => {}),
    stopTask: (sid, tid, reason) => stopped.push([sid, tid, reason]),
  });
  main.bind(null);
  main.setOn(P, true);
  return { c, main, calibrator, stopped, tracked };
}

function fakeIpc() {
  const handlers = {};
  return { handlers, ipcMain: { handle: (ch, fn) => { handlers[ch] = (args) => fn(null, args); } } };
}
const CH = { GET: 'g', START: 's', UPDATE: 'u', CONTROL: 'c', EXPORT: 'e', ACCOUNT: 'acc', ADVISOR_GET: 'ag', ADVISOR_SEND: 'as', ADVISOR_MODEL: 'am', ADVISOR_RESET: 'ar', ADVISOR_APPLY: 'aa', ADVISOR_SAVE: 'asv' };

test('main: the calibrator view reaches the store; only Claude Code turns are weighted; a mission start is tracked', async () => {
  const { c, main, stopped, tracked } = mainWorld();
  const s = main.store();
  assert.strictEqual(s.quota.rates.week.usdPerPct, 10);
  const { handlers, ipcMain } = fakeIpc();
  main.registerIpc({ ipcMain, projectOf: (a) => a.projectPath, guardErr: (err) => ({ ok: false, error: err.message }), dialog: {}, getWindow: () => null, channels: CH });
  const r = await handlers.s({ projectPath: P, ...mission({ maxWeeklyPct: 3 }) });
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.state.mission.maxWeeklyPct, 3);
  assert.deepStrictEqual(tracked, [r.state.mission.id]);
  const g = await handlers.g({ projectPath: P });
  assert.strictEqual(g.account.rates.week.tokensPerPct, 500000);
  // Weighted spend: Claude Code turns only (a Codex turn costs nothing of the Claude limits).
  const run = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  main.onUsage({ sessionId: 'A', provider: 'claude', model: 'claude-opus-5-5', input: 1000, output: 1000, cacheWrite: 0, cacheRead: 100000 });
  main.onUsage({ sessionId: 'A', provider: 'codex', model: 'gpt-6-astra', input: 1000, output: 1000, cacheWrite: 0, cacheRead: 0 });
  const w = s.mission(P).usage.weightedUsd;
  assert.ok(Math.abs(w - weightOf('claude-opus-5-5', { input: 1000, output: 1000, cacheWrite: 0, cacheRead: 100000 })) < 1e-6);
  assert.strictEqual(s.mission(P).runs.find((x) => x.id === run.id).tokens, 4000);
  assert.deepStrictEqual(stopped, []);
  assert.match(main.advisorFacts(P), /1% of the weekly limit ≈ 500,000 tokens[\s\S]*live mission: “Damon Task” \(assessing\)/);
  void c;
});

/** A fake agent manager for the advisor: records messages, answers with `reply(msg)`. */
function fakeManager(reply) {
  const m = {
    sessions: new Map(), registry: new AgentRegistry(), sent: [], killed: [],
    async createSession(sid, projectPath) { m.sessions.set(sid, { projectPath }); },
    async sendToAgent(sid, agent, msg) { m.sent.push({ sid, agent, msg, def: m.registry.dynamicDef(sid, agent) }); return typeof reply === 'function' ? reply(msg) : reply; },
    killSession(sid) { m.killed.push(sid); m.sessions.delete(sid); },
    forgetResumeId() {},
  };
  return m;
}

const PROPOSAL = 'Here is the file.\n\nMISSION_PROPOSAL\ntitle: Damon Task MVP\nbudget_tokens: 3M\nduration_hours: 72\npower: high\nmax_weekly_pct: 4\nbrief_name: damon-task\nBRIEF_BEGIN\n# Damon Task\n\n> Instructions for Autopilot: MVP only.\n\nBuild the quick launcher, notes, tasks and snippets.\nBRIEF_END\nMISSION_PROPOSAL_END';

test('parseProposal: the block is cut from the text; fields and the brief are read; no block → null', () => {
  const r = parseProposal(PROPOSAL);
  assert.strictEqual(r.text, 'Here is the file.');
  assert.deepStrictEqual({ ...r.proposal, brief: undefined }, { title: 'Damon Task MVP', budgetTokens: 3000000, durationHours: 72, power: 'high', maxWeeklyPct: 4, briefName: 'damon-task.md', brief: undefined });
  assert.match(r.proposal.brief, /^# Damon Task[\s\S]*snippets\.$/);
  assert.deepStrictEqual(parseProposal('Just advice, no block.'), { text: 'Just advice, no block.', proposal: null });
  assert.deepStrictEqual(parseProposal('ok\nMISSION_PROPOSAL\npower: low\nmax_weekly_pct: none\nfive_hour_guard: off\nMISSION_PROPOSAL_END').proposal, { power: 'low', maxWeeklyPct: null, fiveHourGuard: null });
});

test('advisor: read-only agent with the chosen model; facts + form draft in the message; reply and proposal stored', async () => {
  const saved = {};
  const store = { get: (k) => saved[k], set: (k, v) => { saved[k] = JSON.parse(JSON.stringify(v)); } };
  const mgr = fakeManager(PROPOSAL);
  const adv = createAdvisor({ manager: () => mgr, store, keyOf: (p) => p, facts: () => 'FACT-LINE', models: () => [{ id: 'claude-opus-5-5', label: 'Opus' }, { id: 'claude-sonnet-5-5', label: 'Sonnet' }], defaultModel: () => 'claude-sonnet-5-5' });
  adv.setModel(P, 'claude-opus-5-5');
  assert.throws(() => adv.setModel(P, 'gpt-x'), /Unknown model/);
  const r = await adv.ask(P, { text: 'Is my file ok?', draft: { brief: BRIEF, briefName: 'task.md', budgetTokens: 2000000, durationHours: 24, power: 'medium' } });
  assert.strictEqual(r.message.role, 'assistant');
  assert.strictEqual(r.message.proposal.budgetTokens, 3000000);
  const sent = mgr.sent[0];
  assert.strictEqual(sent.sid, `${SID_PREFIX}${P}`);
  assert.deepStrictEqual([sent.def.model, sent.def.tools, sent.def.project], ['claude-opus-5-5', ['Read', 'Grep', 'Glob'], false]);
  assert.match(sent.msg, /FACT-LINE[\s\S]*THE MISSION FORM[\s\S]*token budget: 2,000,000[\s\S]*Build the MVP[\s\S]*\[USER\]\nIs my file ok\?/);
  // The same form is not sent again; an attachment is.
  await adv.ask(P, { text: 'And this one?', attachment: { name: 'other.md', text: '# Other\n\nanother brief text here' }, draft: { brief: BRIEF, briefName: 'task.md', budgetTokens: 2000000, durationHours: 24, power: 'medium' } });
  assert.doesNotMatch(mgr.sent[1].msg, /THE MISSION FORM/);
  assert.match(mgr.sent[1].msg, /\[ATTACHED FILE other\.md\][\s\S]*another brief/);
  const view = adv.get(P);
  assert.deepStrictEqual(view.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepStrictEqual(view.messages[2].attachments, [{ name: 'other.md', chars: '# Other\n\nanother brief text here'.length, dropped: false }]);
  assert.strictEqual(adv.proposalOf(P, view.messages[1].id).power, 'high');
  assert.ok(adv.markApplied(P, view.messages[1].id, 'form'));
  assert.strictEqual(adv.get(P).messages[1].applied.how, 'form');

  // A new app run (or a model change): the conversation is replayed into the first message of the new process.
  const mgr2 = fakeManager('Sure.');
  const adv2 = createAdvisor({ manager: () => mgr2, store, keyOf: (p) => p, facts: () => '' });
  await adv2.ask(P, { text: 'Continue' });
  assert.match(mgr2.sent[0].msg, /THE LATEST MESSAGES OF THIS CHAT[\s\S]*USER: Is my file ok\?[\s\S]*you proposed mission settings[\s\S]*\[attached file other\.md\]\n<<<\n# Other/);
  await adv2.ask(P, { text: 'Next' });
  assert.doesNotMatch(mgr2.sent[1].msg, /THE LATEST MESSAGES/);
  adv2.setModel(P, null);
  assert.ok(mgr2.killed.includes(`${SID_PREFIX}${P}`), 'a model change stops the process');
  adv2.reset(P);
  assert.deepStrictEqual(adv2.get(P).messages, []);
});

test('advisor: a failed turn is an error message and the process is restarted; one question at a time', async () => {
  let release;
  const mgr = fakeManager(() => new Promise((resolve) => { release = resolve; }));
  const adv = createAdvisor({ manager: () => mgr, keyOf: (p) => p });
  const first = adv.ask(P, { text: 'Hi' });
  await new Promise((r) => setImmediate(r));
  assert.ok(adv.get(P).busy);
  await assert.rejects(() => adv.ask(P, { text: 'again' }), /still answering/);
  release('Hello!');
  assert.strictEqual((await first).message.text, 'Hello!');
  const bad = createAdvisor({ manager: () => ({ ...fakeManager(''), sendToAgent: async () => { throw new Error('CLI crashed'); } }), keyOf: (p) => p });
  const r = await bad.ask(P, { text: 'Hi' });
  assert.deepStrictEqual([r.message.role, r.message.text], ['error', 'CLI crashed']);
  await assert.rejects(() => adv.ask(P, { text: '  ' }), /Write a message/);
  const gated = createAdvisor({ manager: () => mgr, keyOf: (p) => p, gate: () => { throw new Error('License limit'); } });
  await assert.rejects(() => gated.ask(P, { text: 'Hi' }), /License limit/);
});

test('main IPC: advisor send carries the live mission; apply to the form returns the proposal, to the mission updates it', async () => {
  const mgr = fakeManager(PROPOSAL);
  const advisor = createAdvisor({ manager: () => mgr, keyOf: (p) => p, facts: () => 'F' });
  const { main } = mainWorld({ advisor });
  const { handlers, ipcMain } = fakeIpc();
  main.registerIpc({ ipcMain, projectOf: (a) => a.projectPath, guardErr: (err) => ({ ok: false, error: err.message }), dialog: {}, getWindow: () => null, channels: CH });
  await handlers.s({ projectPath: P, ...mission() });
  const r = await handlers.as({ projectPath: P, text: 'Should I change anything?' });
  assert.ok(r.ok, r.error);
  assert.match(mgr.sent[0].msg, /A mission is live \(assessing\)[\s\S]*token budget: 10,000,000/);
  const id = r.message.id;
  const f = await handlers.aa({ projectPath: P, messageId: id, target: 'form' });
  assert.strictEqual(f.proposal.title, 'Damon Task MVP');
  const u = await handlers.aa({ projectPath: P, messageId: id, target: 'mission' });
  assert.ok(u.ok, u.error);
  assert.deepStrictEqual([u.state.mission.budgetTokens, u.state.mission.durationHours, u.state.mission.power, u.state.mission.maxWeeklyPct], [3000000, 72, 'high', 4]);
  assert.match(u.state.mission.brief, /MVP only/);
  const none = await handlers.aa({ projectPath: P, messageId: 'nope', target: 'form' });
  assert.strictEqual(none.ok, false);
});

test('advisor files: several text files per message; too many or too long is refused; only the newest texts are kept', async () => {
  const saved = {};
  const store = { get: (k) => saved[k], set: (k, v) => { saved[k] = JSON.parse(JSON.stringify(v)); } };
  const mgr = fakeManager('Read them.');
  const adv = createAdvisor({ manager: () => mgr, store, keyOf: (p) => p });
  const f = (n, len = 50) => ({ name: `f${n}.md`, text: `# F${n}\n${'x'.repeat(len)}` });
  await adv.ask(P, { text: 'Two files', attachments: [f(1), f(2)] });
  assert.match(mgr.sent[0].msg, /\[ATTACHED FILE f1\.md\][\s\S]*\[ATTACHED FILE f2\.md\]/);
  await assert.rejects(() => adv.ask(P, { text: 'many', attachments: [1, 2, 3, 4, 5, 6, 7].map((n) => f(n)) }), /at most 6 files/);
  await assert.rejects(() => adv.ask(P, { text: 'big', attachments: [f(1, 130000)] }), /too long/);
  await assert.rejects(() => adv.ask(P, { text: 'big', attachments: [f(1, 110000), f(2, 110000)] }), /too long together/);
  for (let i = 3; i <= 10; i++) await adv.ask(P, { text: `file ${i}`, attachments: [f(i)] });
  const all = adv.get(P).messages.flatMap((m) => m.attachments || []);
  assert.strictEqual(all.length, 10);
  assert.deepStrictEqual(all.filter((x) => x.dropped).map((x) => x.name), ['f1.md', 'f2.md'], 'the two oldest texts are no longer stored');
});

test('advisor context: past the threshold it writes a summary and the next message starts from summary + latest messages', async () => {
  let ctx = 10000;
  const mgr = fakeManager((msg) => (msg.startsWith('[COMPACT') ? `## The user and the goal\nBuild Damon Task MVP. ${'Decided: medium power, 4 days, 3M tokens. '.repeat(3)}` : 'answer'));
  mgr.contextInfo = () => ({ tokens: ctx, window: 200000 });
  const adv = createAdvisor({ manager: () => mgr, keyOf: (p) => p, compactAt: 50000 });
  await adv.ask(P, { text: 'first question' });
  assert.strictEqual(adv.get(P).context.tokens, 10000);
  assert.strictEqual(adv.get(P).memory, null);
  ctx = 55000;
  await adv.ask(P, { text: 'second question', attachments: [{ name: 'spec.md', text: '# Spec\n\nthe spec text' }] });
  assert.ok(mgr.sent.some((x) => x.msg.startsWith('[COMPACT')), 'asked for a summary');
  const v = adv.get(P);
  assert.ok(v.memory && v.memory.chars > 80, 'summary stored');
  assert.strictEqual(v.memory.upTo, v.messages[v.messages.length - 1].id);
  assert.strictEqual(v.live, false, 'the process was stopped');
  assert.strictEqual(v.busy, null);
  ctx = 8000;
  await adv.ask(P, { text: 'third question' });
  const first = mgr.sent[mgr.sent.length - 1].msg;
  assert.match(first, /SUMMARY OF THIS CHAT SO FAR[\s\S]*Build Damon Task MVP/);
  assert.doesNotMatch(first, /first question|second question/, 'the summarised messages are not replayed');
  await adv.compact(P);
  assert.strictEqual(adv.get(P).live, false);
  await assert.rejects(() => adv.compact(P), /nothing to compact/);
  // A failed summary still restarts the process; the next one replays the latest messages instead.
  const bad = fakeManager((msg) => (msg.startsWith('[COMPACT') ? '' : 'ok'));
  bad.contextInfo = () => ({ tokens: 99999, window: 200000 });
  const adv2 = createAdvisor({ manager: () => bad, keyOf: (p) => p, compactAt: 50000 });
  await adv2.ask(P, { text: 'q1' });
  assert.strictEqual(adv2.get(P).memory, null);
  await adv2.ask(P, { text: 'q2' });
  const lastAsk = bad.sent.filter((x) => !x.msg.startsWith('[COMPACT')).pop().msg;
  assert.match(lastAsk, /THE LATEST MESSAGES OF THIS CHAT[\s\S]*USER: q1/);
});
