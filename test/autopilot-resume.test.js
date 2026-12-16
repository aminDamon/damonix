'use strict';
// Autopilot: a cut-off run (app closed, network lost, Claude limit hit) continues from where it stopped.
const test = require('node:test');
const assert = require('node:assert');
const { AutopilotStore, MIN_MS, HOUR_MS, RESUME_TRIES, RESUME_AFTER_RESTART_MS, RESUME_NETWORK_MS, RESUME_LIMIT_MS, transientOf } = require('../src/main/autopilot-store');
const { createAutopilotMain } = require('../src/main/autopilot-main');
const { FounderStore } = require('../src/main/founder-store');

const P = process.cwd();
const BRIEF = '# Damon Task\n\nBuild the MVP of a small Windows tool: quick launcher, notes, tasks and snippets.';
const T0 = new Date(2026, 11, 7, 9, 0, 0, 0).getTime();
const clock = () => { const c = { t: T0, now: () => c.t }; return c; };
const mission = (extra = {}) => ({ brief: BRIEF, briefName: 'task.md', budgetTokens: 10000000, durationHours: 96, power: 'medium', ...extra });
const OK = { time: 'ok', tokens: 'ok', estimate_tokens: 8000000, estimate_hours: 60, summary: 'fits', approach: 'foundation first' };

function running(s) {
  s.setOn(P, true);
  s.start(P, mission());
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  s.finishRun(P, a.id, { ok: true });
  const k = s.beginRun(P, { kind: 'kickoff', sessionId: 'K' });
  s.finishRun(P, k.id, { ok: true });
  return s.mission(P);
}

test('transientOf: network errors and Claude usage limits are resumable, other errors are not', () => {
  assert.strictEqual(transientOf('API Error: Connection error.').kind, 'network');
  assert.strictEqual(transientOf('request to https://api.anthropic.com failed, reason: getaddrinfo ENOTFOUND').kind, 'network');
  assert.strictEqual(transientOf('API Error: 529 overloaded_error').kind, 'network');
  const lim = transientOf('Claude AI usage limit reached|1797000000');
  assert.deepStrictEqual(lim, { kind: 'limit', resetsAt: 1797000000 * 1000 });
  assert.strictEqual(transientOf('5-hour limit reached ∙ resets 3pm').kind, 'limit');
  assert.strictEqual(transientOf('SyntaxError: Unexpected token'), null);
  assert.strictEqual(transientOf(''), null);
});

test('restart: a run cut off by closing the app is queued to continue; nothing else starts before it', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  running(s);
  c.t += HOUR_MS;
  const r = s.beginRun(P, { kind: 'auto', title: 'Notes module', sessionId: 'W1', autoTaskId: 't1', prompt: 'Build the notes module.' });
  s.activity('W1', { type: 'progress', agent: 'coding', message: 'Editing src/notes.rs' });
  s.interruptRuns(); // the app was closed and opened again
  const m = s.mission(P);
  assert.strictEqual(m.runs.find((x) => x.id === r.id).status, 'interrupted');
  assert.deepStrictEqual([m.resume.runId, m.resume.kind, m.resume.reason, m.resume.sessionId, m.resume.tries], [r.id, 'auto', 'restart', 'W1', 1]);
  assert.strictEqual(m.resume.notBefore, c.t + RESUME_AFTER_RESTART_MS);
  assert.strictEqual(s.nextAction(P, c.t), null, 'waits a minute after the restart');
  assert.strictEqual(s.canRunAuto(P, c.t + 2 * MIN_MS), false, 'auto tasks wait for the resume');
  assert.strictEqual(s.nextAction(P, c.t + 2 * MIN_MS), 'resume');
  // The resume run takes the pending resume and belongs to the same chain.
  const r2 = s.beginRun(P, { kind: 'auto', title: 'Notes module', autoTaskId: 't1', resumeOf: s.pendingResume(P) });
  assert.deepStrictEqual([r2.resumeOf, r2.rootId, r2.resumeTry], [r.id, r.id, 1]);
  assert.strictEqual(s.mission(P).resume, null);
  s.finishRun(P, r2.id, { ok: true });
  assert.strictEqual(s.mission(P).resume, null);
});

test('network loss and Claude limits: the run continues after a delay, or after the limit resets', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  running(s);
  const r = s.beginRun(P, { kind: 'checkin', sessionId: 'C1' });
  s.finishRun(P, r.id, { ok: false, error: 'API Error: Connection error.' });
  let m = s.mission(P);
  assert.deepStrictEqual([m.resume.reason, m.resume.notBefore], ['network', c.t + RESUME_NETWORK_MS]);
  assert.strictEqual(m.status, 'running');
  // A usage limit with its reset time in the text.
  const r2 = s.beginRun(P, { kind: 'checkin', sessionId: 'C2', resumeOf: s.pendingResume(P) });
  const reset = c.t + 3 * HOUR_MS;
  s.finishRun(P, r2.id, { ok: false, error: `Claude AI usage limit reached|${Math.round(reset / 1000)}` });
  m = s.mission(P);
  assert.strictEqual(m.resume.reason, 'limit');
  assert.ok(Math.abs(m.resume.notBefore - (reset + 2 * MIN_MS)) < 1000);
  assert.strictEqual(m.resume.tries, 2, 'the same chain');
  // A limit without a reset time: the 5-hour window reading is used when it is full, else 30 minutes.
  const r3 = s.beginRun(P, { kind: 'checkin', sessionId: 'C3', resumeOf: s.pendingResume(P) });
  s.finishRun(P, r3.id, { ok: false, error: 'rate limit' });
  assert.strictEqual(s.mission(P).resume.notBefore, c.t + RESUME_LIMIT_MS);
  // Not resumable: a stop by a cap, or an ordinary error.
  const s2 = new AutopilotStore({ now: c.now });
  running(s2);
  const a = s2.beginRun(P, { kind: 'checkin', sessionId: 'X' });
  s2.finishRun(P, a.id, { ok: false, stopReason: 'budget', error: 'API Error: Connection error.' });
  assert.strictEqual(s2.mission(P).resume, null);
  const b = s2.beginRun(P, { kind: 'checkin', sessionId: 'Y' });
  s2.finishRun(P, b.id, { ok: false, error: 'something broke' });
  assert.strictEqual(s2.mission(P).resume, null);
});

test('a chain is given up after RESUME_TRIES resumes', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  running(s);
  let r = s.beginRun(P, { kind: 'checkin', sessionId: 'C' });
  for (let i = 0; i < RESUME_TRIES; i++) {
    s.finishRun(P, r.id, { ok: false, error: 'fetch failed' });
    assert.ok(s.mission(P).resume, `resume ${i + 1}`);
    r = s.beginRun(P, { kind: 'checkin', sessionId: 'C', resumeOf: s.pendingResume(P) });
  }
  s.finishRun(P, r.id, { ok: false, error: 'fetch failed' });
  assert.strictEqual(s.mission(P).resume, null);
  assert.match(s.mission(P).log.map((x) => x.text).join('\n'), /given up/);
});

test('final report: cut off or failed, it is written again; a pending work resume is dropped when the work time is over', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  running(s);
  // A work run cut off near the end: the work time ends before it could continue.
  const w = s.beginRun(P, { kind: 'checkin', sessionId: 'W' });
  s.finishRun(P, w.id, { ok: false, error: 'socket hang up' });
  assert.ok(s.mission(P).resume);
  c.t = s.mission(P).endsAt - 10 * MIN_MS;
  // The time is over with budget left: the mission waits for the user (extend or finish); here the user finishes.
  assert.strictEqual(s.nextAction(P, c.t), null);
  assert.strictEqual(s.mission(P).status, 'paused');
  s.control(P, 'finish');
  assert.strictEqual(s.nextAction(P, c.t), 'final');
  assert.strictEqual(s.mission(P).resume, null);
  // The final report is cut off by closing the app: it continues (it used to stay in "finishing" for good).
  s.beginRun(P, { kind: 'final', sessionId: 'F' });
  s.interruptRuns();
  assert.strictEqual(s.mission(P).status, 'finishing');
  assert.strictEqual(s.mission(P).resume.kind, 'final');
  c.t += 2 * MIN_MS;
  assert.strictEqual(s.nextAction(P, c.t), 'resume');
  // A failed final report (not a network error) is tried again, then the mission completes anyway.
  let r = s.beginRun(P, { kind: 'final', sessionId: 'F', resumeOf: s.pendingResume(P) });
  s.finishRun(P, r.id, { ok: false, error: 'bad json' });
  assert.strictEqual(s.mission(P).status, 'finishing');
  assert.strictEqual(s.mission(P).resume.reason, 'error');
  while (s.mission(P).resume) {
    r = s.beginRun(P, { kind: 'final', sessionId: 'F', resumeOf: s.pendingResume(P) });
    s.finishRun(P, r.id, { ok: false, error: 'bad json' });
  }
  assert.strictEqual(s.mission(P).status, 'completed');
  assert.match(s.mission(P).final.report, /could not be written/);
});

function mainWorld({ chats = ['W1'] } = {}) {
  const c = clock();
  const founders = new FounderStore({ now: c.now });
  founders.setEnabled(P, true);
  const sent = [];
  const created = [];
  const main = createAutopilotMain({
    founders: () => founders, keyOf: (p) => p, now: c.now,
    createChat: async (projectPath, opts) => { created.push(opts.title); return { ok: true, session: { id: `new${created.length}` } }; },
    runScheduled: (x) => { sent.push(x); return new Promise(() => {}); },
    chatExists: (sid) => chats.includes(sid),
  });
  main.bind(null);
  main.setOn(P, true);
  return { c, main, sent, created, founders };
}

test('main: the resume continues in the same chat with what happened, the last steps and the original task', async () => {
  const { c, main, sent, created } = mainWorld();
  const s = main.store();
  running(s);
  c.t += HOUR_MS;
  const r = s.beginRun(P, { kind: 'auto', title: 'Notes module', sessionId: 'W1', autoTaskId: 't1', prompt: 'Build the notes module with search.' });
  s.activity('W1', { type: 'progress', agent: 'coding', message: 'Editing src/notes.rs' });
  s.interruptRuns();
  c.t += 2 * MIN_MS;
  assert.strictEqual(s.nextAction(P, c.t), 'resume');
  await main.runner.h.launch(P, 'resume');
  assert.deepStrictEqual(created, [], 'no new chat');
  assert.strictEqual(sent[0].sessionId, 'W1');
  const msg = sent[0].prompt;
  assert.match(msg, /RESUME of the work session “Notes module”/);
  assert.match(msg, /the app was closed/);
  assert.match(msg, /SAME chat/);
  assert.match(msg, /git status/);
  assert.match(msg, /Build the notes module with search\./);
  const m = s.mission(P);
  const nr = m.runs.find((x) => x.status === 'running');
  assert.deepStrictEqual([nr.kind, nr.resumeOf, nr.sessionId], ['auto', r.id, 'W1']);
  assert.strictEqual(m.resume, null);
  assert.strictEqual(s.nextAction(P, c.t), null, 'one run at a time');
});

test('main: when the chat is gone the resume starts in a new chat and says so', async () => {
  const { c, main, sent, created } = mainWorld({ chats: [] });
  const s = main.store();
  running(s);
  const r = s.beginRun(P, { kind: 'checkin', sessionId: 'GONE' });
  s.setRunPrompt(P, r.id, '[AUTOPILOT · CHECK-IN] original check-in text');
  s.finishRun(P, r.id, { ok: false, error: 'API Error: Connection error.' });
  c.t += RESUME_NETWORK_MS + MIN_MS;
  await main.runner.h.launch(P, 'resume');
  assert.strictEqual(created.length, 1);
  assert.match(created[0], /resumed/);
  assert.strictEqual(sent[0].sessionId, 'new1');
  assert.match(sent[0].prompt, /NEW chat/);
  assert.match(sent[0].prompt, /internet connection was lost/);
  assert.match(sent[0].prompt, /original check-in text/);
});

test('sign-in after a restart: the user\'s store is bound later than the start-up sweep; its stale running run is resumed', () => {
  // At start-up nobody is signed in (empty store); the user's data is bound after sign-in with the run still 'running'.
  const c = clock();
  const saved = {};
  const userStore = { get: (k) => saved[k], set: (k, v) => { saved[k] = JSON.parse(JSON.stringify(v)); } };
  const before = new AutopilotStore({ store: userStore, now: c.now });
  running(before);
  const k = before.beginRun(P, { kind: 'kickoff', sessionId: 'K9' });
  void k;
  const founders = new FounderStore({ now: c.now });
  founders.setEnabled(P, true);
  const main = createAutopilotMain({ founders: () => founders, keyOf: (p) => p, now: c.now, createChat: async () => ({ ok: true, session: { id: 'x' } }), runScheduled: () => new Promise(() => {}) });
  main.bind(null); // start-up: signed out
  main.store().interruptRuns(); // the start-up sweep sees nothing
  c.t += MIN_MS;
  main.bind(userStore); // sign-in
  const m = main.store().mission(P);
  assert.strictEqual(m.runs.find((r) => r.sessionId === 'K9').status, 'interrupted');
  assert.deepStrictEqual([m.resume.kind, m.resume.sessionId, m.resume.reason], ['kickoff', 'K9', 'restart']);
});

test('one session = one chat: planned sessions without an auto task are scheduled by the app; moved or replaced ones are removed', () => {
  const { c, main, founders: fs } = mainWorld();
  const s = main.store();
  running(s);
  const pad = (n) => String(n).padStart(2, '0');
  const local = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const plan = (hours) => ({ autopilot: { schedule: hours.map((h, i) => ({ at: c.t + h * HOUR_MS, title: `Session ${i + 2}`, goal: `goal ${i + 2}`, tokens: 500000, milestone: `m${i + 2}` })) } });
  s.applyDecision(P, 'K', plan([2, 8, 20]));
  const notes = main.ensureScheduled(P);
  const tasks = () => fs.get(P).autoTasks.filter((t) => t.status === 'active');
  assert.strictEqual(tasks().length, 3, notes.join('\n'));
  assert.ok(tasks().every((t) => t.cadence === 'once' && /made by the app from YOUR schedule/.test(t.prompt)));
  assert.deepStrictEqual(s.mission(P).madeTaskIds.length, 3);
  assert.deepStrictEqual(main.ensureScheduled(P), [], 'idempotent');
  // aminDamon moves session 3 (8h → 10h) and creates his own task for session 2's slot.
  fs.applyOps(P, [{ op: 'auto_task', cadence: 'once', at: local(c.t + 2 * HOUR_MS + 10 * MIN_MS), title: 'His session 2', prompt: 'Build the tasks feature end to end with tests.' }], { by: 'aminDamon' });
  main.approvePendingAutoTasks(P);
  s.applyDecision(P, 'K', plan([2, 10, 20]));
  main.ensureScheduled(P);
  const titles = tasks().map((t) => t.title).sort();
  assert.deepStrictEqual(titles, ['His session 2', 'Session 3', 'Session 4']);
  const s3 = tasks().find((t) => t.title === 'Session 3');
  assert.ok(Math.abs(s3.nextRunAt - (c.t + 10 * HOUR_MS)) < 60000, 'the moved session is at its new time');
  assert.strictEqual(s.mission(P).madeTaskIds.length, 2);
});

test('a due app-made session is never removed; a missed planned session gets one catch-up run', () => {
  const { c, main, founders: fs } = mainWorld();
  const s = main.store();
  running(s);
  s.applyDecision(P, 'K', { autopilot: { schedule: [2, 9].map((h, i) => ({ at: c.t + h * HOUR_MS, title: `Session ${i + 2}`, goal: `goal ${i + 2}`, tokens: 500000 })) } });
  main.ensureScheduled(P);
  const active = () => fs.get(P).autoTasks.filter((t) => t.status === 'active');
  assert.strictEqual(active().length, 2);
  // 30 s before session 2's slot its schedule item is no longer "future": it must stay (this once deleted it).
  c.t += 2 * HOUR_MS - 30000;
  main.ensureScheduled(P);
  assert.deepStrictEqual(active().map((t) => t.title).sort(), ['Session 2', 'Session 3']);
  // The slot passes without a run (task gone): one catch-up run is scheduled, and only once.
  const s2 = active().find((t) => t.title === 'Session 2');
  fs.applyOps(P, [{ op: 'auto_task_cancel', id: s2.id }], { by: 'autopilot' });
  c.t += HOUR_MS;
  const notes = main.ensureScheduled(P);
  assert.ok(notes.some((n) => /catch-up/.test(n)), notes.join(' | '));
  const cu = active().find((t) => /catch-up/.test(t.title));
  assert.ok(cu && /did not run/.test(cu.prompt) && cu.nextRunAt - c.t <= 3 * MIN_MS);
  main.ensureScheduled(P);
  assert.strictEqual(active().filter((t) => /catch-up/.test(t.title)).length, 1, 'only once');
});

test('a work run that ends without the PROJECT TIER is asked once, in the same chat; the answer is stored', async () => {
  const { main, sent } = mainWorld();
  const s = main.store();
  running(s);
  const run = s.beginRun(P, { kind: 'checkin', sessionId: 'C1' });
  s.attachRun(P, run.id, { taskId: 'T1' });
  const hooks = main.promptHooks({ projectPath: P, sessionId: 'C1', taskId: 'T1' });
  hooks.ended({ ok: true, response: 'done' });
  await new Promise((r) => setTimeout(r, 1700));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].sessionId, 'C1');
  assert.match(sent[0].prompt, /PROJECT TIER REQUIRED/);
  // His tier-only answer in that chat (a new task) is stored and does not touch the finished run.
  const follow = main.promptHooks({ projectPath: P, sessionId: 'C1', taskId: 'T2' });
  await follow.wrapFounder({ applyDecision: async () => ({ notes: [] }) }).applyDecision({ decision: 'answer', autopilot: { tier: 'personal', tier_why: 'a local tool' } });
  follow.ended({ ok: true });
  assert.strictEqual(s.mission(P).tier, 'personal');
  assert.strictEqual(s.mission(P).runs.find((r) => r.id === run.id).status, 'ok');
  // Asked once per run; nothing is asked when the tier is set.
  hooks.ended({ ok: true });
  const run2 = s.beginRun(P, { kind: 'auto', sessionId: 'C2', title: 'S' });
  s.attachRun(P, run2.id, { taskId: 'T3' });
  main.promptHooks({ projectPath: P, sessionId: 'C2', taskId: 'T3' }).ended({ ok: true });
  await new Promise((r) => setTimeout(r, 1700));
  assert.strictEqual(sent.length, 1);
});

test('app-made sessions follow his rewritten schedule (new title/goal → the task is made again)', () => {
  const { c, main, founders: fs } = mainWorld();
  const s = main.store();
  running(s);
  const at = c.t + 6 * HOUR_MS;
  s.applyDecision(P, 'K', { autopilot: { schedule: [{ at, title: 'Session 3: Native features', goal: 'tray and hotkey', tokens: 500000 }] } });
  main.ensureScheduled(P);
  s.applyDecision(P, 'K', { autopilot: { schedule: [{ at, title: 'Session 3: Launcher + Snippets', goal: 'launcher window and snippets', tokens: 600000 }] } });
  main.ensureScheduled(P);
  const active = fs.get(P).autoTasks.filter((t) => t.status === 'active');
  assert.deepStrictEqual(active.map((t) => t.title), ['Session 3: Launcher + Snippets']);
  assert.match(active[0].prompt, /launcher window and snippets/);
  assert.ok(Math.abs(active[0].nextRunAt - at) < 60000);
  assert.deepStrictEqual(main.ensureScheduled(P), [], 'stable afterwards');
});

test('the kickoff has a small cap (a share of the work budget) so later phases go to their own sessions', () => {
  const c = clock();
  const s = new AutopilotStore({ now: c.now });
  s.setOn(P, true);
  s.start(P, mission());
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  s.applyDecision(P, 'A', { autopilot: { assessment: OK } });
  s.finishRun(P, a.id, { ok: true });
  const k = s.beginRun(P, { kind: 'kickoff', sessionId: 'K' });
  const p = s.get(P).mission.pace;
  assert.ok(k.cap <= Math.round(p.workCap * 0.12) + 1 && k.cap < p.runCap, `${k.cap} vs ${p.workCap} / ${p.runCap}`);
});
