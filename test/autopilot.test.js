'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ap = require('../src/main/autopilot-store');
const { AutopilotStore, sanitizeMission, titleFromBrief, paceOf, tokensOf, migrateMission, HOUR_MS, DAY_MS, MIN_MS } = ap;
const prompts = require('../src/main/autopilot-prompts');
const { AutopilotRunner } = require('../src/main/autopilot-runner');
const { createAutopilotMain } = require('../src/main/autopilot-main');
const { runPrompt, TaskControl } = require('../src/main/orchestrator');
const { AgentRegistry } = require('../src/main/agent-registry');
const { FounderStore } = require('../src/main/founder-store');
const { createFounderRuntime } = require('../src/main/founder-runtime');
const { LOOP } = require('../src/shared/constants');

const P = process.cwd();
const BRIEF = '# Sales app\n\nBuild a small sales management web app with products, invoices and a dashboard.';
const T0 = new Date(2026, 11, 7, 9, 0, 0, 0).getTime(); // a Monday morning, local time
const clock = (start = T0) => { const c = { t: start, now: () => c.t, add: (ms) => { c.t += ms; } }; return c; };
const mission = (extra = {}) => ({ brief: BRIEF, briefName: 'sales.md', budgetTokens: 1000000, durationHours: 7 * 24, power: 'medium', ...extra });
const fresh = (c = clock()) => { const s = new AutopilotStore({ now: c.now }); s.setOn(P, true); return s; };
const usage = (n) => ({ input: n / 2, output: n / 4, cacheWrite: n / 4, cacheRead: 9999999 });
const OK = { time: 'ok', tokens: 'ok', estimate_tokens: 800000, estimate_hours: 30, summary: 'fits', approach: 'foundation first' };

/** Start a mission and walk it through a passing assessment and a finished kickoff: it is 'running'. */
function running(s, c, extra = {}) {
  s.start(P, mission(extra));
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  s.finishRun(P, a.id, { ok: true });
  const k = s.beginRun(P, { kind: 'kickoff', sessionId: 'K' });
  s.finishRun(P, k.id, { ok: true });
  return s.mission(P);
}

test('sanitizeMission: brief, budget for the whole mission, duration in hours (1 h - 90 d), power; title from the heading', () => {
  const f = sanitizeMission(mission());
  assert.deepStrictEqual([f.title, f.budgetTokens, f.durationHours, f.power], ['Sales app', 1000000, 168, 'medium']);
  assert.throws(() => sanitizeMission(mission({ brief: 'short' })), /too short/);
  assert.throws(() => sanitizeMission(mission({ budgetTokens: 10 })), /between/);
  assert.throws(() => sanitizeMission(mission({ durationHours: 0 })), /1 hour/);
  assert.throws(() => sanitizeMission(mission({ durationHours: 91 * 24 })), /1 hour/);
  assert.throws(() => sanitizeMission(mission({ power: 'max' })), /power/);
  assert.strictEqual(sanitizeMission(mission({ durationHours: 1 })).durationHours, 1);
  assert.strictEqual(sanitizeMission({ ...mission(), durationHours: undefined, durationDays: 2 }).durationHours, 48, 'older callers send days');
  assert.strictEqual(sanitizeMission(mission({ title: '  My   mission ' })).title, 'My mission');
  assert.strictEqual(titleFromBrief('no heading here at all', 'crm-plan.md'), 'crm-plan');
  assert.deepStrictEqual(sanitizeMission({ budgetTokens: '200000' }, { partial: true }), { budgetTokens: 200000 });
});

test('tokens are counted like the Usage panel: input + output + cache writes, never cache reads', () => {
  assert.strictEqual(tokensOf({ input: 10, output: 5, cacheWrite: 3, cacheRead: 1000 }), 18);
  assert.strictEqual(tokensOf(null), 0);
});

test('a new mission is assessed first; the clock starts only when the time and tokens fit', () => {
  const c = clock();
  const s = fresh(c);
  s.start(P, mission());
  assert.throws(() => s.start(P, mission()), /already running/);
  let m = s.mission(P);
  assert.deepStrictEqual([m.status, m.startedAt, m.endsAt], ['assessing', null, null]);
  assert.strictEqual(s.nextAction(P, c.now()), 'assess');
  assert.strictEqual(s.canRunAuto(P), false);
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  assert.strictEqual(a.cap, paceOf(s.mission(P), c.now()).assessCap);
  assert.strictEqual(s.nextAction(P, c.now()), null, 'busy while assessing');
  c.add(5 * MIN_MS);
  const notes = s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  assert.ok(notes.some((x) => /work starts/.test(x)));
  s.finishRun(P, a.id, { ok: true, response: 'It fits.' });
  m = s.mission(P);
  assert.strictEqual(m.status, 'kickoff');
  assert.strictEqual(m.startedAt, c.now(), 'the clock starts after the assessment, not at creation');
  assert.strictEqual(m.endsAt, c.now() + 168 * HOUR_MS);
  assert.strictEqual(m.assessment.estimateTokens, 800000);
  assert.strictEqual(s.nextAction(P, c.now()), 'kickoff');
});

test('an assessment that finds the time or tokens wrong waits for the user: accept, change, or check again', () => {
  const c = clock();
  const s = fresh(c);
  s.start(P, mission({ durationHours: 2 }));
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: { time: 'too_little', tokens: 'too much', estimate_hours: 20, suggest_hours: 24, suggest_tokens: 400000, summary: 'needs a day' } } });
  s.finishRun(P, a.id, { ok: true });
  let m = s.mission(P);
  assert.deepStrictEqual([m.status, m.startedAt, m.assessment.verdict, m.assessment.tokens], ['review', null, 'adjust', 'too_much']);
  assert.strictEqual(s.nextAction(P, c.now()), null, 'nothing runs while the user decides');
  assert.throws(() => s.control(P, 'finish'), /not started/);
  s.update(P, { durationHours: 24, budgetTokens: 400000 });
  m = s.mission(P);
  assert.deepStrictEqual([m.durationHours, m.budgetTokens, m.endsAt], [24, 400000, null]);
  s.control(P, 'reassess');
  assert.strictEqual(s.mission(P).status, 'assessing');
  assert.strictEqual(s.mission(P).assessment, null);
  const b = s.beginRun(P, { kind: 'assess', sessionId: 'A2' });
  s.applyDecision(P, 'A2', { autopilot: { assessment: { time: 'too_little', tokens: 'ok' } } });
  s.finishRun(P, b.id, { ok: true });
  c.add(HOUR_MS);
  s.control(P, 'accept');
  m = s.mission(P);
  assert.deepStrictEqual([m.status, m.startedAt, m.endsAt], ['kickoff', c.now(), c.now() + 24 * HOUR_MS]);
  assert.throws(() => s.control(P, 'accept'), /no assessment waiting/);
});

test('an assessment with no answer is retried once, then the user decides', () => {
  const c = clock();
  const s = fresh(c);
  s.start(P, mission());
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.finishRun(P, a.id, { ok: false, error: 'offline' });
  assert.strictEqual(s.nextAction(P, c.now()), null, 'waits before the retry');
  c.add(ap.ASSESS_RETRY_MS);
  assert.strictEqual(s.nextAction(P, c.now()), 'assess');
  const b = s.beginRun(P, { kind: 'assess', sessionId: 'B' });
  s.finishRun(P, b.id, { ok: true, response: 'I forgot the object' });
  const m = s.mission(P);
  assert.deepStrictEqual([m.status, m.assessment.verdict], ['review', 'unknown']);
  assert.match(m.assessment.summary, /I forgot the object/);
});

test('pace: the work budget ends at ~93% minus the final reserve and is released over the time', () => {
  const c = clock();
  const s = fresh(c);
  let m = running(s, c, { budgetTokens: 2000000, durationHours: 24 });
  let p = paceOf(m, c.now());
  assert.strictEqual(p.target, 1860000, '2M → plan ends at 1.86M');
  assert.strictEqual(p.finalReserve, 80000);
  assert.strictEqual(p.workCap, 1780000);
  assert.strictEqual(p.front, 0.3);
  assert.strictEqual(p.finalMargin, Math.round(24 * HOUR_MS * 0.06));
  assert.strictEqual(p.released, Math.round(1780000 * 0.3), 'a share is released at the start');
  assert.ok(p.runCap <= 1780000 * 0.3 + 1780000 * 0.08 && p.runCap > 0);
  // the kickoff used 40% of the work budget: ahead of the pace, so nothing new starts until the release catches up
  s.recordUsage('K', usage(700000));
  m = s.mission(P);
  p = paceOf(m, c.now());
  assert.ok(p.ahead);
  assert.ok(p.nextAt > c.now() && p.nextAt < m.endsAt);
  assert.strictEqual(s.canRunAuto(P), false);
  c.add(3 * HOUR_MS);
  assert.strictEqual(s.nextAction(P, c.now()), null, 'no check-in either while ahead of the pace');
  c.t = p.nextAt + MIN_MS;
  assert.strictEqual(s.canRunAuto(P), true, 'the release caught up');
  // halfway through the work time about 65% of the work budget is released
  p = paceOf(s.mission(P), m.startedAt + (paceOf(m, 0).workEnd - m.startedAt) / 2);
  assert.ok(Math.abs(p.released - 1780000 * 0.65) < 2);
});

test('short missions: 1 hour keeps 10 minutes for the final report and may front-load half of the work', () => {
  const c = clock();
  const s = fresh(c);
  const m = running(s, c, { budgetTokens: 300000, durationHours: 1 });
  const p = paceOf(m, c.now());
  assert.strictEqual(p.finalMargin, 10 * MIN_MS);
  assert.strictEqual(p.workEnd, m.endsAt - 10 * MIN_MS);
  assert.strictEqual(p.front, 0.5);
  assert.strictEqual(p.checkinGap, 15 * MIN_MS);
  assert.strictEqual(p.scheduleWindow, 30 * MIN_MS);
});

test('caps: one run is cut at its cap, the work budget ends the work, the final run has its own cap', () => {
  const c = clock();
  const s = fresh(c);
  running(s, c, { budgetTokens: 1000000, durationHours: 24 });
  c.add(12 * HOUR_MS);
  const run = s.beginRun(P, { kind: 'auto', sessionId: 'S1', autoTaskId: 'at1' });
  assert.ok(run.cap > 0);
  assert.strictEqual(s.recordUsage('other-chat', usage(1000)), null, 'other chats do not count');
  const r1 = s.recordUsage('S1', usage(run.cap - 1000));
  assert.strictEqual(r1.over, null);
  const r2 = s.recordUsage('S1', usage(2000));
  assert.deepStrictEqual([r2.over, r2.cap], ['run', run.cap]);
  assert.strictEqual(s.recordUsage('S1', usage(2000)).over, null, 'reported once (the wrap-up turn is not stopped again)');
  s.finishRun(P, run.id, { ok: true, stopReason: 'budget' });
  assert.strictEqual(s.mission(P).runs[0].status, 'stopped');
  // a run that pushes the mission past the work budget
  const p = paceOf(s.mission(P), c.now());
  const r = s.beginRun(P, { kind: 'checkin', sessionId: 'S2' });
  assert.strictEqual(s.recordUsage('S2', usage(p.workLeft + 10)).over, 'budget');
  s.finishRun(P, r.id, { ok: true, stopReason: 'budget' });
  assert.strictEqual(s.nextAction(P, c.now()), 'final', 'work budget used up → the final report');
  assert.strictEqual(s.mission(P).status, 'finishing');
  const f = s.beginRun(P, { kind: 'final', sessionId: 'F' });
  assert.ok(f.cap >= 10000 && f.cap <= 150000);
  assert.ok(s.mission(P).usage.total + f.cap <= 1000000, 'the final report fits in the budget');
});

test('time: the work ends before the deadline, overdue runs are flagged once; with budget left it waits for the user', () => {
  const c = clock();
  const s = fresh(c);
  const m = running(s, c, { durationHours: 24 });
  const p = paceOf(m, c.now());
  c.t = p.workEnd - 30 * MIN_MS;
  const run = s.beginRun(P, { kind: 'auto', sessionId: 'S1' });
  s.attachRun(P, run.id, { taskId: 'T1' });
  c.t = p.workEnd + MIN_MS;
  assert.deepStrictEqual(s.overdueRuns(c.now()), [], 'a grace period first');
  assert.strictEqual(s.nextAction(P, c.now()), null);
  assert.strictEqual(s.mission(P).status, 'running', 'nothing changes while a run is going');
  c.t = p.workEnd + 25 * MIN_MS;
  const late = s.overdueRuns(c.now());
  assert.deepStrictEqual(late.map((x) => x.run.id), [run.id]);
  assert.deepStrictEqual(s.overdueRuns(c.now()), [], 'flagged once');
  s.finishRun(P, run.id, { ok: true, stopReason: 'time' });
  // Budget left: no final report on its own; the mission waits for the user to extend the time or finish.
  assert.strictEqual(s.nextAction(P, c.now()), null);
  assert.strictEqual(s.mission(P).status, 'paused');
  assert.ok(s.mission(P).timeUp && s.get(P).mission.extendHint.timeUp);
  assert.throws(() => s.control(P, 'resume'), /extend the time first/);
  s.control(P, 'finish');
  assert.strictEqual(s.nextAction(P, c.now()), 'final');
  const f = s.beginRun(P, { kind: 'final', sessionId: 'F' });
  s.finishRun(P, f.id, { ok: true, response: '## Summary\nDone.' });
  const done = s.mission(P);
  assert.strictEqual(done.status, 'completed');
  assert.match(done.final.report, /Summary/);
  assert.ok(done.endedAt < done.endsAt, 'delivered before the deadline');
  assert.deepStrictEqual(s.toRelease().map((x) => x.projectPath), [P]);
  s.start(P, mission({ title: 'Second' }));
  assert.strictEqual(s.get(P).archive[0].title, 'Sales app');
});

test('check-ins: none while a session is scheduled soon; after the gap when nothing is; at once after a new brief', () => {
  const c = clock();
  const s = fresh(c);
  const m = running(s, c, { budgetTokens: 5000000 });
  const gap = paceOf(m, c.now()).checkinGap;
  c.add(gap);
  assert.strictEqual(s.nextAction(P, c.now(), { autoTasksActive: true }), null);
  assert.strictEqual(s.nextAction(P, c.now()), 'checkin');
  const r = s.beginRun(P, { kind: 'checkin', sessionId: 'C1' });
  s.finishRun(P, r.id, { ok: true });
  s.update(P, { brief: `${BRIEF}\n\nAlso: CSV export.`, briefName: 'sales-v2.md' });
  assert.strictEqual(s.nextAction(P, c.now(), { autoTasksActive: true }), 'checkin', 'a replaced brief means re-planning now');
  s.beginRun(P, { kind: 'checkin', sessionId: 'C2' });
  assert.strictEqual(s.mission(P).briefSeenRev, 2);
});

test('a failed kickoff is retried; a kickoff cut by its cap counts as done', () => {
  const c = clock();
  const s = fresh(c);
  s.start(P, mission());
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  s.finishRun(P, a.id, { ok: true });
  const k1 = s.beginRun(P, { kind: 'kickoff', sessionId: 'K1' });
  s.finishRun(P, k1.id, { ok: false, error: 'the reply had no plan' });
  assert.strictEqual(s.nextAction(P, c.now()), null);
  c.add(ap.KICKOFF_RETRY_MS);
  assert.strictEqual(s.nextAction(P, c.now()), 'kickoff');
  const k2 = s.beginRun(P, { kind: 'kickoff', sessionId: 'K2' });
  s.finishRun(P, k2.id, { ok: true, stopReason: 'budget' });
  assert.strictEqual(s.mission(P).status, 'running');
});

test('aminDamon\'s "autopilot" field: plan, milestones, schedule (with warnings), additions, progress, report, complete', () => {
  const c = clock();
  const s = fresh(c);
  running(s, c, { budgetTokens: 1000000, durationHours: 48 });
  const run = s.beginRun(P, { kind: 'checkin', sessionId: 'C' });
  const at = (h) => { const d = new Date(c.now() + h * HOUR_MS); const z = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
  const notes = s.applyDecision(P, 'C', { autopilot: {
    plan: '## Plan\n1. API', progress: 140,
    milestones: [{ id: 'm1', title: 'API', status: 'doing' }, { title: 'UI', status: 'weird' }, { note: 'no title' }],
    schedule: [{ at: at(20), title: 'UI', goal: 'screens', tokens: 900000 }, { at: at(2), title: 'API', goal: 'endpoints', tokens: 300000, milestone: 'm1' }, { at: 'tomorrow', title: 'bad' }, { at: at(47.9), title: 'Too late', tokens: 1 }],
    additions: ['Search on every list', { text: 'CSV export' }, ''],
    report: 'Built the API skeleton.',
  } });
  let m = s.mission(P);
  assert.strictEqual(m.plan, '## Plan\n1. API');
  assert.strictEqual(m.progress, 100);
  assert.deepStrictEqual(m.milestones.map((x) => [x.id, x.status]), [['m1', 'doing'], ['m2', 'todo']]);
  assert.deepStrictEqual(m.schedule.map((x) => x.title), ['API', 'UI', 'Too late'], 'sorted, unreadable dates dropped');
  assert.deepStrictEqual(m.additions, ['Search on every list', 'CSV export']);
  assert.strictEqual(m.runs[0].report, 'Built the API skeleton.');
  assert.ok(notes.some((n) => /more tokens .* than the work budget left/.test(n)));
  assert.ok(notes.some((n) => /after the work end/.test(n)));
  s.applyDecision(P, 'C', { autopilot: { milestones: [{ id: 'm1', status: 'done' }, { id: 'm2', title: 'UI', status: 'doing' }] } });
  m = s.mission(P);
  assert.deepStrictEqual(m.milestones.map((x) => [x.title, x.status]), [['API', 'done'], ['UI', 'doing']]);
  assert.ok(m.log.some((l) => /Milestone done: API/.test(l.text)));
  s.finishRun(P, run.id, { ok: true, response: 'ignored, a report exists' });
  assert.strictEqual(s.mission(P).runs[0].report, 'Built the API skeleton.');
  s.applyDecision(P, 'user-chat', { autopilot: { report: 'A note from a chat the user opened.', complete: true } });
  m = s.mission(P);
  assert.strictEqual(m.status, 'finishing');
  assert.ok(m.log.some((l) => /A note from a chat/.test(l.text)));
  assert.deepStrictEqual(s.applyDecision(P, 'C', {}), []);
});

test('the live feed: what the running run is doing right now (newest first, no duplicates)', () => {
  const c = clock();
  const s = fresh(c);
  running(s, c);
  s.beginRun(P, { kind: 'auto', sessionId: 'S1' });
  s.activity('S1', { type: 'working', agent: 'dev', data: { task: 'Build the products page\nwith filters' } });
  s.activity('S1', { type: 'working', agent: 'dev', data: { task: 'Build the products page\nwith filters' } });
  s.activity('S1', { type: 'working', agent: 'aminDamon', message: 'aminDamon is working...' });
  s.activity('S1', { type: 'agent_done', agent: 'dev' });
  s.activity('other', { type: 'agent_done', agent: 'dev' });
  const live = s.mission(P).runs[0].live;
  assert.deepStrictEqual(live.map((x) => x.text), ['dev finished', 'dev: Build the products page with filters']);
});

test('the user controls the mission: pause, resume, finish, stop; leaving Autopilot pauses it', () => {
  const c = clock();
  const s = fresh(c);
  s.start(P, mission());
  s.control(P, 'pause');
  assert.strictEqual(s.mission(P).status, 'paused');
  assert.strictEqual(s.nextAction(P, c.now()), null);
  assert.throws(() => s.control(P, 'pause'), /already paused/);
  s.control(P, 'resume');
  assert.strictEqual(s.mission(P).status, 'assessing', 'resumes where it was');
  s.setOn(P, false);
  assert.strictEqual(s.mission(P).status, 'paused');
  assert.throws(() => s.control(P, 'resume'), /Autopilot mode first/);
  s.setOn(P, true);
  s.control(P, 'resume');
  s.control(P, 'stop');
  assert.strictEqual(s.mission(P).status, 'stopped');
  assert.throws(() => s.control(P, 'resume'), /already ended/);
});

test('update while running: budget, duration (from the start), power; a duration already over is refused', () => {
  const c = clock();
  const s = fresh(c);
  running(s, c, { durationHours: 48 });
  c.add(30 * HOUR_MS);
  assert.throws(() => s.update(P, { durationHours: 24 }), /passed/);
  s.recordUsage('K', usage(400000));
  assert.throws(() => s.update(P, { budgetTokens: 300000 }), /must be larger/);
  s.update(P, { durationHours: 72, budgetTokens: 3000000, power: 'high' });
  const m = s.mission(P);
  assert.strictEqual(m.endsAt, m.startedAt + 72 * HOUR_MS);
  assert.deepStrictEqual([m.budgetTokens, m.power], [3000000, 'high']);
  assert.ok(m.log.some((l) => /power medium → high/.test(l.text)));
});

test('auto tasks follow the mission: held while it cannot run, released when it ends', () => {
  const c = clock();
  const s = fresh(c);
  assert.strictEqual(s.holdsAutoTask(P, 'x'), true, 'Autopilot without a mission runs nothing');
  s.start(P, mission({ budgetTokens: 5000000 }));
  s.addAutoTask(P, 'at1');
  assert.strictEqual(s.holdsAutoTask(P, 'at1'), true, 'assessment first');
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  s.finishRun(P, a.id, { ok: true });
  const k = s.beginRun(P, { kind: 'kickoff', sessionId: 'K' });
  s.finishRun(P, k.id, { ok: true });
  assert.strictEqual(s.holdsAutoTask(P, 'at1'), false);
  assert.strictEqual(s.holdsAutoTask(P, 'founder-task'), false, 'any task of an Autopilot project counts as a mission session');
  s.setOn(P, false);
  assert.strictEqual(s.holdsAutoTask(P, 'at1'), true, "the mission's own task waits for the mission");
  assert.strictEqual(s.holdsAutoTask(P, 'founder-task'), false, 'other founder tasks run as usual');
  assert.strictEqual(new AutopilotStore().holdsAutoTask(P, 'x'), false, 'projects that never used Autopilot are not affected');
  s.setOn(P, true);
  s.control(P, 'stop');
  s.setOn(P, false);
  assert.strictEqual(s.holdsAutoTask(P, 'at1'), false, 'a task of an ended mission that the user resumes in Founder mode runs');
});

test('persistence: runs still marked running after a restart become interrupted; older weekly missions are migrated', () => {
  const mem = new Map();
  const backing = { get: (k) => mem.get(k), set: (k, v) => mem.set(k, JSON.parse(JSON.stringify(v))) };
  const s = new AutopilotStore({ store: backing });
  s.setOn(P, true);
  s.start(P, mission());
  s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  const again = new AutopilotStore({ store: backing });
  again.interruptRuns();
  assert.strictEqual(again.mission(P).runs[0].status, 'interrupted');
  assert.strictEqual(again.isOn(P), true);
  assert.strictEqual(again.nextAction(P), 'assess', 'the assessment is tried again');
  const old = migrateMission({ weeklyTokens: 500000, durationDays: 10, status: 'budget', usage: { total: 5, windows: { 0: 5 } } });
  assert.deepStrictEqual([old.budgetTokens, old.durationHours, old.status, old.power, old.usage.windows, old.weeklyTokens], [1000000, 240, 'running', 'medium', undefined, undefined]);
});

test('prompts: assessment asks for the verdict only; the mission block has power, time, pace, best practice and the schedule', () => {
  const c = clock();
  const s = fresh(c);
  s.start(P, mission({ power: 'high', budgetTokens: 2000000, durationHours: 24 }));
  const assess = prompts.assessPrompt(s.mission(P), c.now());
  assert.match(assess, /ASSESSMENT[\s\S]*clock has NOT started[\s\S]*2,000,000 tokens for the whole mission and 1 day[\s\S]*Do NOT route[\s\S]*"time":"ok\|too_little\|too_much"[\s\S]*Build a small sales/);
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  s.finishRun(P, a.id, { ok: true });
  const k = s.beginRun(P, { kind: 'kickoff', sessionId: 'K' });
  s.applyDecision(P, 'K', { autopilot: { plan: 'PLAN-TEXT', report: 'REPORT-ONE', milestones: [{ id: 'm1', title: 'API', status: 'done' }], schedule: [{ at: c.now() + 2 * HOUR_MS, title: 'SESSION-X', tokens: 300000 }], additions: ['ADD-ONE'] } });
  const m = s.mission(P);
  const kick = prompts.kickoffPrompt(m, c.now(), { run: k });
  assert.match(kick, /KICKOFF[\s\S]*WORK END[\s\S]*foundation → design system[\s\S]*autopilot\.schedule[\s\S]*Build a small sales/);
  assert.match(kick, /POWER HIGH/);
  s.finishRun(P, k.id, { ok: true });
  const block = prompts.missionBlock(s.mission(P), c.now(), { kind: 'auto', run: { cap: 123456, tokens: 0 } });
  assert.match(block, /AUTOPILOT MODE — mission “Sales app”/);
  assert.match(block, /POWER HIGH/);
  assert.match(block, /BUDGET: 2,000,000 tokens for the whole mission[\s\S]*Target end ≈ 1,860,000 \(93%\)/);
  assert.match(block, /PACE: .* released by now/);
  assert.match(block, /THIS RUN: cap 123,456 tokens/);
  assert.match(block, /WORK LIKE A SENIOR TEAM[\s\S]*Design system/);
  assert.match(block, /SESSION-X/);
  assert.match(block, /ADD-ONE/);
  assert.match(block, /\[x\] m1: API/);
  assert.match(block, /REPORT-ONE/);
  assert.match(block, /MISSION BRIEF/);
  assert.match(block, /YOUR ASSESSMENT[\s\S]*foundation first/);
  assert.match(prompts.checkinPrompt(s.mission(P), c.now()), /CHECK-IN/);
  assert.match(prompts.finalPrompt(s.mission(P), c.now()), /FINAL REPORT[\s\S]*Do NOT route[\s\S]*Additions[\s\S]*your estimate at the start was 800,000[\s\S]*REPORT-ONE/);
  assert.match(prompts.missionBlock(null, c.now()), /no mission yet/);
  for (const lv of ['low', 'medium', 'high']) assert.ok(prompts.POWER_GUIDE[lv]);
});

test('AutopilotRunner starts the due run once online and free, one per project, and sweeps every tick', async () => {
  let next = 'assess';
  let online = false;
  let sweeps = 0;
  const launched = [];
  let finish;
  const runner = new AutopilotRunner({
    list: () => [{ projectPath: P }],
    next: () => next,
    isOnline: async () => online,
    canStart: () => true,
    sweep: () => { sweeps++; },
    launch: async (p, kind) => { launched.push(kind); return { done: new Promise((r) => { finish = r; }) }; },
  });
  await runner.tick();
  assert.deepStrictEqual(launched, [], 'offline: nothing starts, the run stays due');
  online = true;
  await runner.tick();
  await runner.tick();
  assert.deepStrictEqual(launched, ['assess'], 'one run in flight per project');
  next = null;
  finish();
  await new Promise((r) => setImmediate(r));
  next = 'kickoff';
  await runner.tick();
  assert.deepStrictEqual(launched, ['assess', 'kickoff']);
  assert.strictEqual(sweeps, 4);
});

// ---- autopilot-main + orchestrator: a whole autonomous task -------------------------------------------------------
function world({ script, replies = {} } = {}) {
  const c = clock();
  const founders = new FounderStore({ now: c.now });
  founders.setEnabled(P, true);
  const calls = [];
  const manager = {
    registry: new AgentRegistry(),
    async sendToAgent(sessionId, agent, msg) {
      calls.push({ agent, msg });
      if (agent === 'aminDamon') { const n = typeof script === 'function' ? script(msg) : script.shift(); return typeof n === 'string' ? n : JSON.stringify(n); }
      const r = replies[agent];
      return typeof r === 'function' ? r(msg) : r ?? `done ${agent}`;
    },
    resetAgent() {},
    maybeResetForNewTask() { return false; },
  };
  const runtime = createFounderRuntime({
    founders: () => founders, manager,
    agentCatalog: { anySkill: () => null, overviewFor: () => '' }, agentSkills: {}, skillsRoot: () => require('os').tmpdir(),
    installSkill: async () => ({ ok: true }), proposeMcp: async () => ({ notes: [], installed: true }),
    providerTools: () => ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write'],
  });
  const stopped = [];
  const applied = [];
  const chats = [];
  const powers = [];
  const scheduled = []; // resolvers of runScheduled: a run ends when the test says so (like a real task)
  const main = createAutopilotMain({
    founders: () => founders, keyOf: (p) => p, now: c.now,
    createChat: async (projectPath, opts) => { const session = { id: `chat${chats.length + 1}`, projectPath, title: opts.title }; chats.push(session); return { ok: true, session }; },
    runScheduled: () => new Promise((resolve) => scheduled.push(resolve)),
    stopTask: (sid, tid, reason) => stopped.push([sid, tid, reason]),
    setChatPower: (sid, power) => powers.push([sid, power]),
    cabinet: { apply: async (_p, proposal, agent) => { applied.push([agent, proposal]); return { ok: true, message: 'added' }; }, changed: () => {} },
  });
  main.bind(null);
  main.setOn(P, true);
  const opts = (sessionId, extra = {}) => {
    const hooks = main.promptHooks({ projectPath: P, sessionId, taskId: 'T1' });
    return {
      hooks,
      run: () => runPrompt({
        manager, sessionId, prompt: 'go', emit: (ev) => hooks.activity(ev), notify: () => {}, control: new TaskControl(), projectPath: P,
        confirm: async () => { throw new Error('confirm must not be called in autopilot'); },
        askUser: async () => { throw new Error('the user must not be asked in autopilot'); },
        proposeCabinet: (agent, list) => hooks.cabinet(agent, list),
        founder: hooks.wrapFounder(runtime.hooks({ sessionId, taskId: 'T1', projectPath: P })),
        power: hooks.power, autonomous: true, ...extra,
      }),
    };
  };
  const release = () => { while (scheduled.length) scheduled.shift()({ ok: true }); };
  return { c, founders, manager, calls, main, opts, stopped, applied, chats, powers, release };
}

test('promptHooks: null outside Autopilot mode; carries the mission power', () => {
  const { main } = world({ script: [] });
  assert.strictEqual(main.promptHooks({ projectPath: P, sessionId: 'S', taskId: 'T' }).power, null, 'no mission yet');
  main.store().start(P, mission({ power: 'high' }));
  assert.strictEqual(main.promptHooks({ projectPath: P, sessionId: 'S', taskId: 'T' }).power, 'high');
  main.setOn(P, false);
  assert.strictEqual(main.promptHooks({ projectPath: P, sessionId: 'S', taskId: 'T' }), null);
});

test('an autonomous assessment then kickoff: chats at the mission power, auto tasks active at once, cabinet applied, live feed, report saved', async () => {
  const { founders, calls, main, opts, applied, chats, powers, release } = world({
    script: [
      { decision: 'answer', response: 'It fits.', autopilot: { assessment: OK } },
      { decision: 'answer', response: 'Kickoff done.',
        staff: [{ op: 'auto_task', title: 'Build sessions', cadence: 'daily', times: ['10:00', '16:00'], prompt: 'Work on the next open milestone of the mission and finish with the autopilot report.' }],
        cabinet: [{ op: 'add', reason: 'track', doc: { kind: 'note', title: 'Mission notes', body: 'x' } }],
        autopilot: { plan: '## Plan', milestones: [{ id: 'm1', title: 'API', status: 'todo' }], progress: 5, report: 'Studied the empty folder and planned.' } },
    ],
  });
  main.store().start(P, mission({ power: 'high' }));
  const assess = await main.launch(P, 'assess');
  assert.match(chats[0].title, /Assessment · Sales app/);
  const one = opts('chat1');
  one.hooks.ended({ ok: true, response: (await one.run()).response });
  release();
  await assess.done;
  assert.match(calls[0].msg, /POWER LEVEL of this chat: HIGH/);
  assert.strictEqual(main.store().mission(P).status, 'kickoff');
  const kick = await main.launch(P, 'kickoff');
  assert.match(chats[1].title, /Kickoff · Sales app/);
  const two = opts('chat2');
  two.hooks.ended({ ok: true, response: (await two.run()).response });
  release();
  await kick.done;
  assert.deepStrictEqual(powers, [['chat1', 'high'], ['chat2', 'high']]);
  assert.match(calls[1].msg, /AUTOPILOT MODE — mission “Sales app”[\s\S]*THIS RUN: cap/);
  const t = founders.get(P).autoTasks[0];
  assert.strictEqual(t.status, 'active', 'no approval needed');
  const m = main.store().mission(P);
  assert.deepStrictEqual(m.autoTaskIds, [t.id]);
  assert.strictEqual(m.status, 'running');
  assert.strictEqual(m.runs[0].report, 'Studied the empty folder and planned.');
  assert.ok(m.runs[0].live.some((x) => /deciding the next step/.test(x.text)), 'the live feed recorded the run');
  assert.strictEqual(applied.length, 1, 'the cabinet change was applied without a dialog');
  assert.ok(m.log.some((l) => /Scheduled work session/.test(l.text)));
});

test('autonomous runs never ask: extra hand-offs are confirmed automatically and questions are answered by the app', async () => {
  let hired = false;
  const hire = () => { if (hired) return undefined; hired = true; return [{ op: 'hire', id: 'res', title: 'Researcher', role: 'looks things up', department: 'Research', prompt: 'You research the project and report facts. Never edit files.', tools: ['Read', 'Grep'] }]; };
  const { calls, main, opts } = world({
    script: (msg) => (/may not route any further/.test(msg)
      ? { decision: 'answer', response: 'Stopped at the hand-off limit.' }
      : { decision: 'route', target: 'res', task: 'research the next thing', staff: hire() }),
    replies: {
      res: (msg) => (/Nobody can answer questions/.test(msg) ? 'Assumed SQLite. Found it.' : 'WHY_QUESTION: {"questions":[{"id":"db","question":"Which database?"}]}'),
    },
  });
  main.store().start(P, mission());
  const { run } = opts('S');
  const result = await run();
  const toRes = calls.filter((c) => c.agent === 'res');
  const handoffs = toRes.filter((c) => !/Nobody can answer/.test(c.msg)).length;
  assert.strictEqual(handoffs, LOOP.AUTOPILOT_FREE_PASSES + LOOP.EXTRA_PASSES_AFTER_CONFIRM);
  assert.strictEqual(toRes.filter((c) => /Nobody can answer/.test(c.msg)).length, handoffs);
  assert.match(result.response, /hand-off limit/);
});

test('onUsage stops a run at its cap; sweep stops overdue runs and pauses the auto tasks of an ended mission', () => {
  const { c, founders, main, stopped } = world({ script: [] });
  const s = main.store();
  running(s, c, { budgetTokens: 1000000, durationHours: 24 });
  const r = s.beginRun(P, { kind: 'auto', sessionId: 'S1' });
  main.onUsage({ sessionId: 'S1', taskId: 'T9', ...usage(r.cap - 5000) });
  assert.deepStrictEqual(stopped, []);
  main.onUsage({ sessionId: 'S1', taskId: 'T9', ...usage(10000) });
  assert.deepStrictEqual(stopped, [['S1', 'T9', 'budget']]);
  assert.ok(s.mission(P).log.some((l) => /Run stopped: the run reached its cap/.test(l.text)));
  // past the work end + grace: the sweep stops it
  s.attachRun(P, r.id, { taskId: 'T9' });
  c.t = paceOf(s.mission(P), c.now()).workEnd + 30 * MIN_MS;
  main.sweep();
  assert.deepStrictEqual(stopped[1], ['S1', 'T9', 'time']);
  s.finishRun(P, r.id, { ok: true, stopReason: 'time' });
  // an active mission task is paused once the mission ended
  founders.applyOps(P, [{ op: 'auto_task', title: 'Build sessions', cadence: 'daily', times: ['10:00'], prompt: 'Work on the next open milestone of the mission and report.' }]);
  main.approvePendingAutoTasks(P);
  const id = founders.get(P).autoTasks[0].id;
  assert.strictEqual(founders.get(P).autoTasks[0].status, 'active');
  s.control(P, 'stop');
  main.sweep();
  assert.strictEqual(founders.get(P).autoTasks.find((t) => t.id === id).status, 'paused');
  assert.deepStrictEqual(s.toRelease(), []);
});

test('an auto task run of an Autopilot project is a mission work session at the mission power', () => {
  const { c, main, powers } = world({ script: [] });
  const s = main.store();
  running(s, c, { power: 'low' });
  main.autoTaskBegan(P, 'at1', 'Build sessions', 'A1');
  assert.strictEqual(s.mission(P).runs[0].kind, 'auto');
  assert.deepStrictEqual(powers, [['A1', 'low']]);
  main.onUsage({ sessionId: 'A1', ...usage(1000) });
  assert.strictEqual(s.mission(P).runs[0].tokens, 1000);
  main.autoTaskFinished(P, 'at1', { ok: false, error: 'boom' });
  assert.strictEqual(s.mission(P).runs[0].status, 'error');
});

test('exportMarkdown has the final report, assessment, additions, milestones, every run report and the brief', () => {
  const { c, main } = world({ script: [] });
  const s = main.store();
  running(s, c);
  const r = s.beginRun(P, { kind: 'checkin', sessionId: 'C' });
  s.applyDecision(P, 'C', { autopilot: { report: 'R-ONE', additions: ['ADD-X'], milestones: [{ id: 'm1', title: 'API', status: 'done' }] } });
  s.finishRun(P, r.id, { ok: true });
  s.control(P, 'finish');
  const f = s.beginRun(P, { kind: 'final', sessionId: 'F' });
  s.finishRun(P, f.id, { ok: true, response: 'FINAL-TEXT' });
  const md = main.exportMarkdown(s.mission(P));
  assert.match(md, /# Autopilot mission: Sales app[\s\S]*Power: medium[\s\S]*## Final report[\s\S]*FINAL-TEXT[\s\S]*## Assessment[\s\S]*## Additions[\s\S]*ADD-X[\s\S]*\[x\] API[\s\S]*R-ONE[\s\S]*## Mission brief[\s\S]*sales management/);
});

test('time over: the final report is written on its own only when the work budget is used up', () => {
  const c = clock();
  const s = fresh(c);
  const m = running(s, c, { durationHours: 24, budgetTokens: 1000000 });
  const p = paceOf(m, c.now());
  const r = s.beginRun(P, { kind: 'auto', sessionId: 'S1' });
  s.recordUsage('S1', { input: p.workCap, output: 0, cacheWrite: 0 });
  s.finishRun(P, r.id, { ok: true });
  c.t = p.workEnd + MIN_MS;
  assert.strictEqual(s.nextAction(P, c.now()), 'final');
  assert.strictEqual(s.mission(P).status, 'finishing');
});

test('extend: after downtime the deadline moves, the missed sessions move to after now; an ended-by-time mission reopens', () => {
  const c = clock();
  const s = fresh(c);
  running(s, c, { durationHours: 48 });
  const t0 = c.now();
  const a = s.beginRun(P, { kind: 'auto', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { report: 'r', schedule: [
    { at: new Date(t0 + 5 * HOUR_MS).toISOString(), title: 'S2', goal: 'g2' },
    { at: new Date(t0 + 10 * HOUR_MS).toISOString(), title: 'S3', goal: 'g3' },
    { at: new Date(t0 + 20 * HOUR_MS).toISOString(), title: 'S4', goal: 'g4' }] } });
  s.finishRun(P, a.id, { ok: true });
  // The app was off for 4 days: the time ran out, nothing ran.
  c.t = t0 + 4 * 24 * HOUR_MS;
  assert.strictEqual(s.nextAction(P, c.now()), null);
  const hint = s.get(P).mission.extendHint;
  assert.strictEqual(hint.missed.length, 3);
  assert.ok(hint.downtimeMs > 3 * 24 * HOUR_MS && hint.suggestHours >= 17, JSON.stringify(hint));
  const out = s.extend(P, { hours: hint.suggestHours });
  const m = s.mission(P);
  assert.strictEqual(m.status, 'running');
  assert.strictEqual(out.moved, 3);
  assert.ok(m.endsAt >= c.now() + hint.suggestHours * HOUR_MS - HOUR_MS);
  assert.ok(m.schedule.every((x) => x.at > c.now() && x.at < paceOf(m, c.now()).workEnd), 'all after now, before the work end');
  assert.strictEqual(m.schedule[1].at - m.schedule[0].at, 5 * HOUR_MS, 'spacing kept');
  assert.ok(m.log.some((x) => x.kind === 'user' && /extended the time/.test(x.text)));
  assert.throws(() => s.extend(P, { hours: 0.2 }), /at least 1 hour/);
  // An older mission that ended by its time reopens with extend.
  const s2 = fresh(c);
  running(s2, c, { durationHours: 24 });
  s2.control(P, 'finish');
  const f = s2.beginRun(P, { kind: 'final', sessionId: 'F' });
  s2.finishRun(P, f.id, { ok: true, response: 'report' });
  assert.throws(() => s2.extend(P, { hours: 10 }), /time was over/);
});
