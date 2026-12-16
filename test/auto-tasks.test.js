'use strict';
const test = require('node:test');
const assert = require('node:assert');
const at = require('../src/main/auto-tasks');
const { FounderStore } = require('../src/main/founder-store');

const local = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
const base = { title: 'Daily shorts', prompt: 'Make one 30 second short about the product, following the brand rules.', cadence: 'daily', times: ['18:30', '10:00'] };

test('sanitize validates and normalises', () => {
  const f = at.sanitize({ ...base, times: ['9:05', '18:30', '09:05'] });
  assert.deepStrictEqual(f.times, ['09:05', '18:30']);
  assert.deepStrictEqual(f.days, []);
  assert.throws(() => at.sanitize({ ...base, cadence: 'yearly' }), /cadence/);
  assert.strictEqual(at.sanitize({ ...base, cadence: 'hourly' }).every, 60);
  assert.throws(() => at.sanitize({ ...base, times: ['25:00'] }), /HH:MM/);
  assert.throws(() => at.sanitize({ ...base, times: [] }), /times/);
  assert.throws(() => at.sanitize({ ...base, prompt: 'short' }), /prompt/);
  assert.throws(() => at.sanitize({ ...base, cadence: 'weekly' }), /days/);
  assert.deepStrictEqual(at.sanitize({ ...base, cadence: 'weekly', days: ['thu', 'Mon', 1] }).days, [1, 4]);
});

test('daily slots: due after their time, superseded by the next occurrence', () => {
  const task = { status: 'active', cadence: 'daily', times: ['10:00', '18:30'], activeSince: local(2026, 11, 28, 8, 0), done: {} };
  assert.deepStrictEqual(at.dueSlots(task, local(2026, 11, 28, 9, 59)), []);
  const d = at.dueSlots(task, local(2026, 11, 28, 10, 0));
  assert.strictEqual(d.length, 1);
  assert.strictEqual(d[0].key, '10:00');
  // Offline all day: at 19:00 both are due, oldest first, each only once.
  const both = at.dueSlots(task, local(2026, 11, 28, 19, 0));
  assert.deepStrictEqual(both.map((s) => s.key), ['10:00', '18:30']);
  task.done = { '10:00': both[0].occurrence };
  assert.deepStrictEqual(at.dueSlots(task, local(2026, 11, 28, 19, 0)).map((s) => s.key), ['18:30']);
  // Next morning the missed 18:30 of yesterday is still due (moved later), until 18:30 comes round again.
  task.done = { '10:00': local(2026, 11, 29, 10, 0) };
  const next = at.dueSlots(task, local(2026, 11, 29, 11, 0));
  assert.deepStrictEqual(next.map((s) => s.key), ['18:30']);
  assert.strictEqual(next[0].occurrence, local(2026, 11, 28, 18, 30));
});

test('nothing is due before approval time or when not active', () => {
  const task = { status: 'active', cadence: 'daily', times: ['10:00'], activeSince: local(2026, 11, 28, 12, 0), done: {} };
  assert.deepStrictEqual(at.dueSlots(task, local(2026, 11, 28, 13, 0)), []);
  assert.strictEqual(at.nextRunAt(task, local(2026, 11, 28, 13, 0)), local(2026, 11, 29, 10, 0));
  assert.deepStrictEqual(at.dueSlots({ ...task, status: 'paused' }, local(2026, 11, 29, 13, 0)), []);
});

test('weekly slots', () => {
  // 2026-11-28 is a Saturday.
  const task = { status: 'active', cadence: 'weekly', days: [1], times: ['09:00'], activeSince: local(2026, 11, 28, 0, 0), done: {} };
  assert.deepStrictEqual(at.dueSlots(task, local(2026, 11, 29, 23, 0)), []);
  const d = at.dueSlots(task, local(2026, 11, 30, 9, 1));
  assert.strictEqual(d[0].key, 'mon-09:00');
  assert.strictEqual(at.nextRunAt({ ...task, done: { 'mon-09:00': d[0].occurrence } }, local(2026, 11, 30, 10, 0)), local(2026, 12, 7, 9, 0));
});

function harness(now) {
  let clock = now;
  const fs = new FounderStore({ now: () => clock });
  fs.setEnabled('/p', true);
  const calls = { started: [], online: true, free: true };
  const runs = [];
  const runner = new at.AutoTaskRunner({
    list: () => fs.activeAutoTasks(),
    isOnline: async () => calls.online,
    canStart: () => calls.free,
    start: async (projectPath, task, slot) => {
      let resolve; const done = new Promise((r) => { resolve = r; });
      calls.started.push({ task: task.id, slot: slot.key, prompt: at.runPrompt(task, slot, clock) });
      runs.push(resolve);
      return { sessionId: `s${calls.started.length}`, done };
    },
    began: (p, id, slot, sid) => fs.autoTaskBegan(p, id, slot, sid),
    finished: (p, id, slot, r) => fs.autoTaskFinished(p, id, slot, r),
    setWaiting: (p, id, w) => fs.setAutoTaskWaiting(p, id, w),
    skipped: (p, id, slot, late) => fs.autoTaskSkipped(p, id, slot, late),
    complete: (p, id) => fs.autoTaskComplete(p, id),
  }, { now: () => clock });
  return { fs, runner, calls, runs, set: (t) => { clock = t; } };
}

test('founder op proposes; nothing runs until the user approves', async () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  const out = h.fs.applyOps('/p', [{ op: 'auto_task', ...base }]);
  assert.deepStrictEqual(out.notes, []);
  const [t] = h.fs.get('/p').autoTasks;
  assert.strictEqual(t.status, 'proposed');
  h.set(local(2026, 11, 28, 10, 5));
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 0);
  h.fs.decideAutoTask('/p', t.id, 'approve');
  h.set(local(2026, 11, 28, 18, 31));
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 1);
  assert.strictEqual(h.calls.started[0].slot, '18:30');
  assert.match(h.calls.started[0].prompt, /AUTO TASK “Daily shorts”/);
  assert.match(h.fs.directorContext('/p'), /AUTO TASKS/);
});

test('offline run moves to the first online tick; one run per task at a time', async () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  h.fs.applyOps('/p', [{ op: 'auto_task', ...base }]);
  const id = h.fs.get('/p').autoTasks[0].id;
  h.fs.decideAutoTask('/p', id, 'approve');
  h.calls.online = false;
  h.set(local(2026, 11, 28, 10, 1));
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 0);
  assert.strictEqual(h.fs.get('/p').autoTasks[0].waiting.reason, 'offline');
  h.calls.online = true;
  h.set(local(2026, 11, 28, 19, 0)); // internet back in the evening: both slots due
  await h.runner.tick();
  assert.deepStrictEqual(h.calls.started.map((s) => s.slot), ['10:00']);
  await h.runner.tick(); // the first run is still going: no overlap
  assert.strictEqual(h.calls.started.length, 1);
  let t = h.fs.get('/p').autoTasks[0];
  assert.strictEqual(t.runs[0].status, 'running');
  assert.ok(t.runs[0].delayedMin >= 500);
  assert.strictEqual(t.waiting, null);
  h.runs[0]({ ok: true });
  await new Promise((r) => setImmediate(r));
  t = h.fs.get('/p').autoTasks[0];
  assert.strictEqual(t.runs[0].status, 'ok');
  await h.runner.tick();
  assert.deepStrictEqual(h.calls.started.map((s) => s.slot), ['10:00', '18:30']);
  h.runs[1]({ ok: false, error: 'boom' });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(h.fs.get('/p').autoTasks[0].runs[0].status, 'error');
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 2); // nothing left today
});

test('changes to an approved task need approval; pause, resume, cancel', () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  h.fs.applyOps('/p', [{ op: 'auto_task', ...base }]);
  const id = h.fs.get('/p').autoTasks[0].id;
  h.fs.decideAutoTask('/p', id, 'approve');
  h.fs.applyOps('/p', [{ op: 'auto_task', id, ...base, times: ['07:00'] }]);
  let t = h.fs.get('/p').autoTasks[0];
  assert.deepStrictEqual(t.times, ['10:00', '18:30']);
  assert.deepStrictEqual(t.proposal.times, ['07:00']);
  h.fs.decideAutoTask('/p', id, 'approve');
  t = h.fs.get('/p').autoTasks[0];
  assert.deepStrictEqual(t.times, ['07:00']);
  assert.strictEqual(t.proposal, null);
  h.fs.decideAutoTask('/p', id, 'pause');
  assert.strictEqual(h.fs.activeAutoTasks().length, 0);
  h.fs.decideAutoTask('/p', id, 'resume');
  assert.strictEqual(h.fs.activeAutoTasks().length, 1);
  assert.throws(() => h.fs.decideAutoTask('/p', id, 'approve'), /Nothing waits/);
  const out = h.fs.applyOps('/p', [{ op: 'auto_task_cancel', id }]);
  assert.deepStrictEqual(out.notes, []);
  assert.strictEqual(h.fs.get('/p').autoTasks.length, 0);
});

test('bad op fields are reported back, not thrown', () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  const out = h.fs.applyOps('/p', [{ op: 'auto_task', ...base, times: ['noon'] }, { op: 'auto_task_cancel', id: 'nope' }]);
  assert.strictEqual(out.notes.length, 2);
  assert.strictEqual(h.fs.get('/p').autoTasks.length, 0);
});

test('interrupted runs after a restart', () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  h.fs.applyOps('/p', [{ op: 'auto_task', ...base }]);
  const id = h.fs.get('/p').autoTasks[0].id;
  h.fs.decideAutoTask('/p', id, 'approve');
  h.fs.autoTaskBegan('/p', id, { key: '10:00', occurrence: local(2026, 11, 28, 10, 0) }, 's1');
  h.fs.interruptAutoRuns();
  assert.strictEqual(h.fs.get('/p').autoTasks[0].runs[0].status, 'interrupted');
});

test('no limit on the number of auto tasks or times', () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  const times = Array.from({ length: 30 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
  const ops = Array.from({ length: 25 }, (_, i) => ({ op: 'auto_task', ...base, title: `Task ${i}`, times }));
  for (const chunk of [ops.slice(0, 15), ops.slice(15)]) assert.deepStrictEqual(h.fs.applyOps('/p', chunk).notes, []);
  assert.strictEqual(h.fs.get('/p').autoTasks.length, 25);
  assert.strictEqual(h.fs.get('/p').autoTasks[0].times.length, 30);
});

test('sanitize: new cadences and options', () => {
  const once = at.sanitize({ ...base, cadence: undefined, times: undefined, at: '2026-12-24 18:00' });
  assert.strictEqual(once.cadence, 'once');
  assert.deepStrictEqual(once.dates, ['2026-12-24']);
  assert.deepStrictEqual(once.times, ['18:00']);
  assert.throws(() => at.sanitize({ ...base, cadence: 'once', date: '2026-02-30' }), /YYYY-MM-DD/);
  assert.throws(() => at.sanitize({ ...base, cadence: 'once', date: '2026-11-01' }, { now: local(2026, 11, 28, 8, 0) }), /past/);
  const m = at.sanitize({ ...base, cadence: 'monthly', month_days: ['last', 15, '1'] });
  assert.deepStrictEqual(m.monthDays, [1, 15, -1]);
  const iv = at.sanitize({ ...base, cadence: 'interval', times: undefined, every: '1.5h', between: '09:00-21:00' });
  assert.strictEqual(iv.every, 90);
  assert.deepStrictEqual(iv.between, ['09:00', '21:00']);
  assert.throws(() => at.sanitize({ ...base, cadence: 'interval', every: '2m' }), /every/);
  const opt = at.sanitize({ ...base, start_date: '2026-12-01', end_date: '2026-12-31', max_runs: 5, skip_if_late_min: 60, retries: 2 });
  assert.deepStrictEqual([opt.startDate, opt.endDate, opt.maxRuns, opt.skipIfLateMin, opt.retries, opt.retryAfterMin], ['2026-12-01', '2026-12-31', 5, 60, 2, 10]);
  assert.throws(() => at.sanitize({ ...base, start_date: '2026-12-31', end_date: '2026-12-01' }), /before/);
  assert.throws(() => at.sanitize({ ...base, retries: 9 }), /retries/);
});

test('once: runs late after an offline gap, then completes', async () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  h.fs.applyOps('/p', [{ op: 'auto_task', ...base, cadence: 'once', date: '2026-11-28', times: ['10:00', '12:00'] }]);
  const id = h.fs.get('/p').autoTasks[0].id;
  h.fs.decideAutoTask('/p', id, 'approve');
  h.calls.online = false;
  h.set(local(2026, 11, 28, 12, 30));
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 0);
  h.calls.online = true;
  h.set(local(2026, 11, 30, 9, 0)); // two days later: one-time runs are never superseded
  await h.runner.tick();
  assert.deepStrictEqual(h.calls.started.map((s) => s.slot), ['2026-11-28 10:00']);
  assert.match(h.calls.started[0].prompt, /one-time run/);
  h.runs[0]({ ok: true });
  await new Promise((r) => setImmediate(r));
  await h.runner.tick();
  assert.strictEqual(h.calls.started[1].slot, '2026-11-28 12:00');
  h.runs[1]({ ok: true });
  await new Promise((r) => setImmediate(r));
  const t = h.fs.get('/p').autoTasks[0];
  assert.strictEqual(t.status, 'completed');
  assert.strictEqual(t.runCount, 2);
  assert.strictEqual(h.fs.activeAutoTasks().length, 0);
  assert.match(h.fs.directorContext('/p'), /completed/);
});

test('monthly: day 31 runs on the last day of a short month; "last" works', () => {
  const task = { status: 'active', cadence: 'monthly', monthDays: [31], times: ['09:00'], activeSince: local(2027, 2, 1, 0, 0), done: {} };
  assert.strictEqual(at.nextRunAt(task, local(2027, 2, 10, 0, 0)), local(2027, 2, 28, 9, 0));
  assert.strictEqual(at.dueSlots(task, local(2027, 2, 28, 9, 1))[0].occurrence, local(2027, 2, 28, 9, 0));
  const last = { ...task, monthDays: [-1], done: { 'mlast-09:00': local(2027, 2, 28, 9, 0) } };
  assert.strictEqual(at.nextRunAt(last, local(2027, 3, 1, 0, 0)), local(2027, 3, 31, 9, 0));
});

test('interval: grid from the anchor, inside the daily window', () => {
  const task = { status: 'active', cadence: 'interval', every: 120, times: ['08:00'], between: ['08:00', '20:00'], activeSince: local(2026, 11, 28, 9, 0), done: {} };
  assert.strictEqual(at.nextRunAt(task, local(2026, 11, 28, 9, 0)), local(2026, 11, 28, 10, 0));
  assert.strictEqual(at.dueSlots(task, local(2026, 11, 28, 11, 0))[0].occurrence, local(2026, 11, 28, 10, 0));
  // After 20:00 the next start is 08:00 next morning; at 23:00 the last due one is 20:00.
  assert.strictEqual(at.nextRunAt({ ...task, done: { every: local(2026, 11, 28, 20, 0) } }, local(2026, 11, 28, 23, 0)), local(2026, 11, 29, 8, 0));
  // Without an anchor the first run is right at approval.
  const free = { status: 'active', cadence: 'interval', every: 30, times: [], activeSince: local(2026, 11, 28, 9, 7), done: {} };
  assert.strictEqual(at.dueSlots(free, local(2026, 11, 28, 9, 7))[0].occurrence, local(2026, 11, 28, 9, 7));
});

test('end date and max runs complete a recurring task', async () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  h.fs.applyOps('/p', [{ op: 'auto_task', ...base, times: ['10:00'], max_runs: 1 }]);
  const id = h.fs.get('/p').autoTasks[0].id;
  h.fs.decideAutoTask('/p', id, 'approve');
  h.set(local(2026, 11, 28, 10, 1));
  await h.runner.tick();
  h.runs[0]({ ok: true });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(h.fs.get('/p').autoTasks[0].status, 'completed');

  const task = { status: 'active', cadence: 'daily', times: ['10:00'], endDate: '2026-11-28', activeSince: local(2026, 11, 28, 8, 0), done: { '10:00': local(2026, 11, 28, 10, 0) } };
  assert.strictEqual(at.nextRunAt(task, local(2026, 11, 28, 11, 0)), null);
  assert.match(at.finishedReason(task, local(2026, 11, 28, 11, 0)), /end date/);
  const later = { ...task, startDate: '2026-12-05', endDate: null, done: {} };
  assert.deepStrictEqual(at.dueSlots(later, local(2026, 11, 29, 11, 0)), []);
  assert.strictEqual(at.nextRunAt(later, local(2026, 11, 29, 11, 0)), local(2026, 12, 5, 10, 0));
});

test('skip if late, retries, run now', async () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  h.fs.applyOps('/p', [{ op: 'auto_task', ...base, times: ['10:00'], skip_if_late_min: 60, retries: 1, retry_after_min: 15 }]);
  const id = h.fs.get('/p').autoTasks[0].id;
  h.fs.decideAutoTask('/p', id, 'approve');
  h.set(local(2026, 11, 28, 12, 0)); // two hours late: skipped, not run
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 0);
  let t = h.fs.get('/p').autoTasks[0];
  assert.strictEqual(t.runs[0].status, 'skipped');
  assert.strictEqual(t.runCount, 0);

  h.set(local(2026, 11, 29, 10, 0));
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 1);
  h.runs[0]({ ok: false, error: 'render failed' });
  await new Promise((r) => setImmediate(r));
  t = h.fs.get('/p').autoTasks[0];
  assert.strictEqual(t.retry.attempt, 1);
  assert.strictEqual(t.nextRunAt, local(2026, 11, 29, 10, 15));
  h.set(local(2026, 11, 29, 10, 16));
  await h.runner.tick();
  assert.strictEqual(h.calls.started[1].slot, '10:00');
  assert.match(h.calls.started[1].prompt, /retry 1 of 1/);
  h.runs[1]({ ok: false, error: 'again' });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(h.fs.get('/p').autoTasks[0].retry, null); // no retries left

  // Run now works while paused and does not move the schedule or count towards max runs.
  h.fs.decideAutoTask('/p', id, 'pause');
  h.fs.decideAutoTask('/p', id, 'run_now');
  assert.throws(() => h.fs.decideAutoTask('/p', id, 'run_now'), /already queued/);
  await h.runner.tick();
  assert.strictEqual(h.calls.started.length, 3);
  assert.strictEqual(h.calls.started[2].slot, 'manual');
  assert.match(h.calls.started[2].prompt, /run now/);
  t = h.fs.get('/p').autoTasks[0];
  assert.strictEqual(t.manual, null);
  assert.strictEqual(t.runCount, 1);
  assert.strictEqual(t.runs[0].kind, 'manual');
  assert.throws(() => h.fs.decideAutoTask('/p', id, 'run_now'), /in progress/);
});

test('an interrupted run is retried after a restart when retries are set', () => {
  const h = harness(local(2026, 11, 28, 8, 0));
  h.fs.applyOps('/p', [{ op: 'auto_task', ...base, retries: 2 }]);
  const id = h.fs.get('/p').autoTasks[0].id;
  h.fs.decideAutoTask('/p', id, 'approve');
  h.fs.autoTaskBegan('/p', id, { key: '10:00', time: '10:00', occurrence: local(2026, 11, 28, 10, 0) }, 's1');
  h.set(local(2026, 11, 28, 11, 0));
  h.fs.interruptAutoRuns();
  const t = h.fs.get('/p').autoTasks[0];
  assert.strictEqual(t.runs[0].status, 'interrupted');
  assert.deepStrictEqual([t.retry.key, t.retry.attempt, t.retry.at], ['10:00', 1, local(2026, 11, 28, 11, 10)]);
});
