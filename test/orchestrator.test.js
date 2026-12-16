const test = require('node:test');
const assert = require('node:assert');
const { runPrompt, TaskControl, formatAnswers } = require('../src/main/orchestrator');
const { AgentManager } = require('../src/main/agent-manager');
const fileLock = require('../src/main/file-lock');

/**
 * Fake manager: aminDamon replies come from a per-task script, every other agent answers "done <agent>".
 * `hook(agent, taskId)` may return a promise to hold that agent's reply.
 */
function fakeManager(scripts, hook = async () => {}) {
  const calls = [];
  return {
    calls,
    async sendToAgent(sessionId, agent, msg, timeoutMs, taskId, modelOverride) {
      calls.push({ sessionId, agent, taskId, modelOverride, msg });
      const reply = await hook(agent, taskId);
      if (agent === 'aminDamon') {
        const next = scripts[taskId || 'legacy'].shift();
        return typeof next === 'string' ? next : JSON.stringify(next);
      }
      return reply ?? `done ${agent}`;
    },
    maybeResetForNewTask() { return false; },
  };
}
const route = (target) => ({ decision: 'route', target, task: 'do it' });
const answer = (response) => ({ decision: 'answer', response });
function run(manager, taskId, extra = {}) {
  const events = [];
  const notes = [];
  const opts = { manager, sessionId: 'S', prompt: 'hi', emit: (e) => events.push(e), notify: (c, p) => notes.push([c, p]), control: new TaskControl(), projectPath: process.cwd(), ...extra };
  if (taskId) opts.taskId = taskId;
  return { events, notes, done: runPrompt(opts) };
}

const chatSkill = { kind: 'skill', name: 'read-docs', agents: ['blog'] };

test('an explicit chat skill request opens a confirmation without routing a worker', async () => {
  const requested = { ...chatSkill, intent: 'request' };
  const manager = fakeManager({ legacy: [{ ...answer('Review the install'), installs: [requested] }] });
  const approvals = [];
  const result = await run(manager, null, {
    normalizeInstallProposal: (p) => p,
    proposeInstalls: async (agent, items) => { approvals.push({ agent, items }); return ['Install declined']; },
  }).done;
  assert.deepEqual(manager.calls.map((call) => call.agent), ['aminDamon']);
  assert.deepEqual(approvals[0].items[0].raw, requested);
  assert.match(result.response, /Install declined/);
});

test('an actual blocker is offered before retrying the reporting employee', async () => {
  const report = 'SKILL_GAP: {"name":"read-docs","impact":"blocked","reason":"Verify the official API"}';
  const order = [];
  const proposals = [];
  const manager = fakeManager({ legacy: [route('blog'), { ...route('blog'), installs: [chatSkill] }, answer('Finished')] }, (agent) => {
    order.push(agent);
    if (agent === 'blog') return report;
  });
  await run(manager, null, {
    confirm: async () => true,
    normalizeInstallProposal: (p) => p,
    proposeInstalls: async (_, items) => { order.push('approval'); proposals.push(...items); return []; },
  }).done;
  assert.deepEqual(order, ['aminDamon', 'blog', 'aminDamon', 'approval', 'blog', 'aminDamon']);
  assert.equal(proposals[0].gap.agent, 'blog');
});

test('a blocked final answer waits for skill approval before completing', async () => {
  const report = 'SKILL_GAP: {"name":"read-docs","impact":"blocked","reason":"Verify the official API"}';
  const manager = fakeManager({ legacy: [route('blog'), { ...answer('Blocked on the API'), installs: [chatSkill] }] },
    (agent) => agent === 'blog' ? report : undefined);
  let open;
  let approve;
  const opened = new Promise((resolve) => { open = resolve; });
  const approval = new Promise((resolve) => { approve = resolve; });
  const { done } = run(manager, null, {
    normalizeInstallProposal: (p) => p,
    proposeInstalls: (_, items) => { open(items); return approval; },
  });
  const items = await Promise.race([opened, done.then(() => assert.fail('The final answer completed before showing approval'))]);
  assert.equal(items[0].gap.agent, 'blog');
  approve(['Install declined']);
  const result = await done;
  assert.match(result.response, /Blocked on the API[\s\S]*Install declined/);
  assert.equal(result.summaryInstalls, undefined);
});

test('a blocker pauses a parallel route before retrying the reporting employee', async () => {
  const report = 'SKILL_GAP: {"name":"read-docs","impact":"blocked","reason":"Verify the official API"}';
  const tasks = [{ target: 'blog', task: 'Retry the article' }, { target: 'docs', task: 'Summarize release notes' }];
  const order = [];
  const manager = fakeManager({ legacy: [
    route('blog'), { decision: 'route_parallel', tasks, installs: [chatSkill] }, answer('Finished'),
  ] }, (agent) => {
    order.push(agent);
    if (agent === 'blog') return report;
  });
  const result = await run(manager, null, {
    confirm: async () => true,
    normalizeInstallProposal: (p) => p,
    proposeInstalls: async () => { order.push('approval'); return []; },
  }).done;
  assert.deepEqual(order.slice(0, 4), ['aminDamon', 'blog', 'aminDamon', 'approval']);
  assert.deepEqual(order.slice(4, 6).sort(), ['blog', 'docs']);
  assert.equal(result.summaryInstalls, undefined);
});

test('manual skill gaps accompany the final summary after other work can finish', async () => {
  const report = 'SKILL_GAP: {"name":"read-docs","impact":"manual","reason":"Verify the official API","manualWork":"Compared release notes by hand"}';
  const manager = fakeManager({ legacy: [route('blog'), { ...route('docs'), installs: [chatSkill] }, answer('Finished')] }, (agent) => {
    if (agent === 'blog') return report;
  });
  let interactive = 0;
  const result = await run(manager, null, {
    confirm: async () => true,
    normalizeInstallProposal: (p) => p,
    proposeInstalls: async () => { interactive++; return []; },
  }).done;
  assert.deepEqual(manager.calls.map((call) => call.agent), ['aminDamon', 'blog', 'aminDamon', 'docs', 'aminDamon']);
  assert.equal(interactive, 0);
  assert.equal(result.response, 'Finished');
  assert.equal(result.summaryInstalls[0].gap.manualWork, 'Compared release notes by hand');
});

test('router suggestions without a matching employee report do not open a card', async () => {
  const manager = fakeManager({ legacy: [route('blog'), { ...answer('Finished'), installs: [chatSkill, { ...chatSkill, intent: 'request' }] }] });
  let interactive = 0;
  const result = await run(manager, null, {
    normalizeInstallProposal: (p) => p,
    proposeInstalls: async () => { interactive++; return []; },
  }).done;
  assert.equal(result.summaryInstalls, undefined);
  assert.equal(interactive, 0);
});

test('a named model overrides the video agent for the requested task only', async () => {
  const m = fakeManager({
    A: [{ ...route('video'), requested_model: 'Astra' }, route('video'), answer('finished')],
    B: [route('video'), answer('finished')],
  });
  m.resolveRequestedModel = async (name) => name === 'Astra' ? 'vendor/astra' : null;
  await Promise.all([
    run(m, 'A', { prompt: 'ویدیو رو با Astra درست کن', confirm: async () => true, videoQualityGate: async () => null }).done,
    run(m, 'B', { videoQualityGate: async () => null }).done,
  ]);
  assert.deepEqual(m.calls.filter((call) => call.taskId === 'A').map((call) => call.modelOverride),
    [undefined, 'vendor/astra', undefined, 'vendor/astra', undefined]);
  assert.ok(m.calls.filter((call) => call.taskId === 'B').every((call) => call.modelOverride === undefined));
});

test('an ambiguous Astra alias runs analysis on Codex while other tasks use the active provider', async () => {
  const manager = new AgentManager({
    getProvider: () => 'openai-compatible',
    getEnabledModels: () => ['vendor/default', 'vendor/astra-preview', 'vendor/astra-latest'],
  });
  manager._newSession('S', process.cwd());
  manager.getApiKeyConfig = () => ({ key: 'test' });
  const turns = [];
  manager._turn = async (state) => {
    turns.push([state.name, state.providerId, state.spec?.model || state.profile.modelOverride]);
    return 'done analyze';
  };
  const router = fakeManager({
    A: [{ ...route('analyze'), requested_model: 'astra' }, route('analyze'), answer('finished')],
    B: [route('analyze'), answer('finished')],
  });
  const dispatch = manager.sendToAgent.bind(manager);
  manager.sendToAgent = (...args) => args[1] === 'aminDamon' ? router.sendToAgent(...args) : dispatch(...args);

  const confirm = async () => true;
  await run(manager, 'A', { prompt: 'Analyze with ASTRA', confirm }).done;
  await manager.releaseTask('S', 'A');
  await run(manager, 'B', { prompt: 'Analyze again', confirm }).done;
  assert.deepEqual(turns, [
    ['analyze', 'codex', 'gpt-6.2-astra'],
    ['analyze', 'codex', 'gpt-6.2-astra'],
    ['analyze', 'openai-compatible', 'vendor/default'],
  ]);
  assert.equal(manager.getProvider(), 'openai-compatible');
});

test('an unavailable requested model is reported before the specialist runs', async () => {
  const m = fakeManager({ A: [{ ...route('video'), requested_model: 'Astra' }] });
  m.resolveRequestedModel = async () => null;
  await assert.rejects(run(m, 'A', { prompt: 'make the video with Astra' }).done, { code: 'REQUESTED_MODEL_UNAVAILABLE' });
  assert.deepEqual(m.calls.map((call) => call.agent), ['aminDamon']);
});

test('the asking shortcut preserves the title proposed during routing', async () => {
  const m = fakeManager({ legacy: [{ ...route('asking'), chat_title: 'جهت سوایپ تقویم' }] });
  const out = await run(m, null).done;
  assert.equal(out.chatTitle, 'جهت سوایپ تقویم');
  assert.deepEqual(m.calls.map((call) => call.agent), ['aminDamon', 'asking']);
});

test('without a taskId nothing changes: no taskId on events, none passed to the manager', async () => {
  const m = fakeManager({ legacy: [route('docs'), answer('final')] });
  const r = run(m, null);
  const out = await r.done;
  assert.equal(out.response, 'final');
  assert.ok(r.events.length > 0);
  assert.ok(r.events.every((e) => !('taskId' in e)));
  assert.ok(m.calls.every((c) => !c.taskId));
});

test('two concurrent tasks: every emit and every sendToAgent carries its own taskId', async () => {
  const m = fakeManager({ A: [route('docs'), answer('answer A')], B: [route('coding'), answer('answer B')] });
  const a = run(m, 'A');
  const b = run(m, 'B');
  const [ra, rb] = await Promise.all([a.done, b.done]);
  assert.equal(ra.response, 'answer A');
  assert.equal(rb.response, 'answer B');
  assert.ok(a.events.length && a.events.every((e) => e.taskId === 'A'));
  assert.ok(b.events.length && b.events.every((e) => e.taskId === 'B'));
  assert.ok(m.calls.filter((c) => c.taskId === 'A').every((c) => ['aminDamon', 'docs'].includes(c.agent)));
  assert.ok(m.calls.filter((c) => c.taskId === 'B').every((c) => ['aminDamon', 'coding'].includes(c.agent)));
  assert.equal(m.calls.length, 6);
});

test('notify payloads (pause/cancel notifications) carry the taskId', async () => {
  const control = new TaskControl();
  let first = true;
  // runPrompt resets the control at start, so pause once the task is underway (during aminDamon's routing turn).
  const m = fakeManager({ A: [route('docs'), answer('x')] }, async (agent) => {
    if (agent === 'aminDamon' && first) { first = false; control.pauseAgent('docs'); setTimeout(() => control.resumeAgent('docs'), 20); }
  });
  const r = run(m, 'A', { control });
  await r.done;
  const paused = r.notes.find(([c]) => c === 'agent:paused');
  assert.ok(paused, 'agent:paused was sent');
  assert.equal(paused[1].taskId, 'A');
  assert.ok(r.notes.every(([, p]) => p.taskId === 'A'));
});

test('file locks are per task: a parallel writer in task A blocks the same path in task B, and is released at the end', async () => {
  fileLock.release('S');
  let probe = null;
  const manager = fakeManager(
    { A: [{ decision: 'route_parallel', tasks: [{ target: 'coding', task: 't', files: ['lock-probe.txt'] }, { target: 'analyze', task: 't2' }] }, answer('A done')] },
    async (agent, taskId) => {
      if (agent === 'coding' && taskId === 'A') probe = fileLock.acquire('S', ['lock-probe.txt'], 'coding', process.cwd(), 'B');
    }
  );
  const out = await run(manager, 'A').done;
  assert.equal(out.response, 'A done');
  assert.equal(probe.ok, false, 'task B could not take the path while task A\'s coding agent held it');
  assert.equal(probe.conflicts[0].taskId, 'A');
  assert.ok(fileLock.acquire('S', ['lock-probe.txt'], 'coding', process.cwd(), 'B').ok, 'free again after task A ended');
  fileLock.release('S');
});

test('finishing task A releases only A\'s locks', async () => {
  fileLock.release('S');
  fileLock.acquire('S', ['other.txt'], 'coding', process.cwd(), 'B');
  const m = fakeManager({ A: [{ decision: 'route_parallel', tasks: [{ target: 'coding', task: 't', files: ['mine.txt'] }, { target: 'analyze', task: 't2' }] }, answer('ok')] });
  await run(m, 'A').done;
  assert.equal(fileLock.acquire('S', ['other.txt'], 'docs', process.cwd(), 'A').ok, false, 'task B\'s lock survived');
  assert.ok(fileLock.acquire('S', ['mine.txt'], 'docs', process.cwd(), 'B').ok, 'task A\'s lock is gone');
  fileLock.release('S');
});

test('marketing is not a browser agent: it runs in parallel with another writer holding different files', async () => {
  fileLock.release('S');
  let started = 0;
  let overlap = false;
  let release;
  const both = new Promise((r) => { release = r; });
  const m = fakeManager(
    { A: [{ decision: 'route_parallel', tasks: [{ target: 'coding', task: 't', files: ['a.js'] }, { target: 'marketing', task: 't2', files: ['marketing/post.txt'] }] }, answer('ok')] },
    async (agent) => {
      if (agent !== 'coding' && agent !== 'marketing') return;
      started++;
      if (started === 2) { overlap = true; release(); }
      await Promise.race([both, new Promise((r) => setTimeout(r, 300))]);
    }
  );
  const out = await run(m, 'A').done;
  assert.equal(out.response, 'ok');
  assert.ok(overlap, 'both writers were in flight at the same time');
  fileLock.release('S');
});

// ---- mandatory coding -> reviewer pass ----
function reviewManager(scripts, codingReply, reviewerFails = false) {
  const m = fakeManager(scripts);
  const base = m.sendToAgent;
  m.sendToAgent = async (s, agent, msg, t, taskId, modelOverride) => {
    if (agent === 'coding') { m.calls.push({ sessionId: s, agent, taskId, msg, modelOverride }); return codingReply; }
    if (agent === 'reviewer') {
      m.calls.push({ sessionId: s, agent, taskId, msg, modelOverride });
      if (reviewerFails) throw new Error('timeout');
      return 'VERDICT: APPROVE\nNo findings.';
    }
    if (agent === 'aminDamon') m.aminMsgs = (m.aminMsgs || []).concat(msg);
    return base(s, agent, msg, t, taskId, modelOverride);
  };
  return m;
}
const CODED = 'ok\nCHANGES:\n- src/a.js — fix';

test('coding with CHANGES triggers reviewer once, without confirmation, before auto_doc; verdict reaches aminDamon', async () => {
  const doc = { decision: 'route', target: 'docs', auto_doc: true, task: 'doc', context: 'c' };
  const m = reviewManager({ legacy: [route('coding'), doc, answer('final')] }, CODED);
  const out = await run(m, null).done;
  assert.equal(out.response, 'final');
  const order = m.calls.map((c) => c.agent);
  assert.deepEqual(order, ['aminDamon', 'coding', 'reviewer', 'aminDamon', 'docs', 'aminDamon']);
  assert.match(m.aminMsgs[1], /VERDICT: APPROVE/);
});

test('Codex applies separate router picks for coding, automatic review and documentation', async () => {
  const sol = 'gpt-6.2-sol';
  const astra = 'gpt-6.2-astra';
  const code = { ...route('coding'), model: astra, reviewer_model: sol };
  const doc = { ...route('docs'), auto_doc: true, model: sol };
  const m = reviewManager({ legacy: [code, doc, answer('final')] }, CODED);
  m.getProvider = () => 'codex';
  m.listCodexModels = async () => [{ id: sol }, { id: astra }];
  await run(m, null, { reviewDiff: async () => '' }).done;
  assert.deepEqual(m.calls.filter(({ agent }) => agent !== 'aminDamon').map(({ agent, modelOverride }) => [agent, modelOverride]),
    [['coding', astra], ['reviewer', sol], ['docs', sol]]);
});

test('auto_doc without task/context: the orchestrator fills the standard task and coding\'s full CHANGES section', async () => {
  const { AUTO_DOC_TASK } = require('../src/main/orchestrator');
  const doc = { decision: 'route', target: 'docs', auto_doc: true, context: 'User asked for ADR 0009' };
  const m = reviewManager({ legacy: [route('coding'), doc, answer('final')] }, CODED);
  const base = m.sendToAgent;
  let docsMsg = '';
  m.sendToAgent = async (s, agent, msg, t, taskId) => { if (agent === 'docs') docsMsg = msg; return base(s, agent, msg, t, taskId); };
  const out = await run(m, null).done;
  assert.equal(out.response, 'final');
  assert.ok(docsMsg.startsWith(AUTO_DOC_TASK));
  assert.match(docsMsg, /Context:\nUser asked for ADR 0009\n\nChange made by coding\. CHANGES:\n- src\/a\.js — fix/);
});

test('auto_doc with an explicit task/context from aminDamon still works; CHANGES are not duplicated', async () => {
  const doc = { decision: 'route', target: 'docs', auto_doc: true, task: 'doc', context: 'coding changed:\n- src/a.js — fix' };
  const m = reviewManager({ legacy: [route('coding'), doc, answer('final')] }, CODED);
  const base = m.sendToAgent;
  let docsMsg = '';
  m.sendToAgent = async (s, agent, msg, t, taskId) => { if (agent === 'docs') docsMsg = msg; return base(s, agent, msg, t, taskId); };
  await run(m, null).done;
  assert.equal(docsMsg, 'doc\n\nContext:\ncoding changed:\n- src/a.js — fix');
});

test('a route with an empty task hands the agent the user\'s prompt verbatim', async () => {
  const m = reviewManager({ legacy: [{ decision: 'route', target: 'coding', task: '', context: 'ctx' }, answer('f')] }, 'done, nothing changed');
  const r = run(m, null, { prompt: 'fix the login button\n[Attached images]\n- C:/a.png' });
  await r.done;
  assert.equal(m.calls.find((c) => c.agent === 'coding').msg, 'fix the login button\n[Attached images]\n- C:/a.png\n\nContext:\nctx');
  assert.equal(r.events.find((e) => e.type === 'working' && e.agent === 'coding').data.task, 'fix the login button\n[Attached images]\n- C:/a.png');
});

test('no CHANGES (or empty) -> no review', async () => {
  for (const reply of ['done, nothing changed', 'x\nCHANGES:\n']) {
    const m = reviewManager({ legacy: [route('coding'), answer('f')] }, reply);
    await run(m, null).done;
    assert.ok(!m.calls.some((c) => c.agent === 'reviewer'), reply);
  }
});

test('review runs only once per prompt', async () => {
  const m = reviewManager({ legacy: [route('coding'), route('coding'), answer('f')] }, CODED);
  const r = run(m, null, {});
  // second coding pass needs user confirmation; approve it
  const out = await r.done.catch((e) => e);
  assert.equal(m.calls.filter((c) => c.agent === 'reviewer').length, 1);
  assert.ok(out);
});

test('reviewer failure is skipped and reported as "review انجام نشد"', async () => {
  const m = reviewManager({ legacy: [route('coding'), answer('f')] }, CODED, true);
  const out = await run(m, null).done;
  assert.equal(out.response, 'f');
  assert.match(m.aminMsgs[1], /review انجام نشد/);
});

test('formatAnswers: no __extra leaves output unchanged', () => {
  const payload = { questions: [{ id: 'q1', question: 'DB?' }, { id: 'q2', question: 'Compat?' }] };
  assert.strictEqual(formatAnswers(payload, { q1: 'SQLite', q2: true }), '- DB? -> SQLite\n- Compat? -> Yes');
});

test('formatAnswers: non-empty __extra is appended as a note', () => {
  const payload = { questions: [{ id: 'q1', question: 'DB?' }] };
  const out = formatAnswers(payload, { q1: 'SQLite', __extra: '  keep it simple  ' });
  assert.strictEqual(out, '- DB? -> SQLite\n- Additional note from the user -> keep it simple');
});

test('formatAnswers: __extra with empty answers still reports unanswered questions and the note', () => {
  const payload = { questions: [{ id: 'q1', question: 'DB?' }] };
  const out = formatAnswers(payload, { __extra: 'just do X' });
  assert.strictEqual(out, '- DB? -> (no answer)\n- Additional note from the user -> just do X');
});

test('formatAnswers: blank __extra is ignored and a question with id __extra is skipped', () => {
  const payload = { questions: [{ id: '__extra', question: 'Clash?' }, { id: 'q1', question: 'DB?' }] };
  assert.strictEqual(formatAnswers(payload, { q1: 'A', __extra: '   ' }), '- DB? -> A');
  assert.strictEqual(formatAnswers({ questions: [{ id: '__extra', question: 'Clash?' }] }, { __extra: 'note' }), '- Additional note from the user -> note');
});

/** Manager that records every message so tests can inspect what each agent received. */
function recordingManager(aminReplies) {
  const calls = [];
  return {
    calls,
    async sendToAgent(sessionId, agent, msg) {
      calls.push({ agent, msg });
      if (agent === 'aminDamon') {
        const next = aminReplies.shift();
        return typeof next === 'string' ? next : JSON.stringify(next);
      }
      return `done ${agent}`;
    },
  };
}

test('disabledAgents: send to a disabled agent is refused, the agent never runs, aminDamon is told', async () => {
  const m = recordingManager([route('docs'), answer('final')]);
  const r = run(m, null, { disabledAgents: () => ['docs'] });
  const out = await r.done;
  assert.equal(out.response, 'final');
  assert.ok(!m.calls.some((c) => c.agent === 'docs'));
  const second = m.calls.filter((c) => c.agent === 'aminDamon')[1];
  assert.match(second.msg, /docs is disabled by the user and did not run/);
});

test('disabledAgents: the list is read live, so enabling again lets the agent run', async () => {
  let off = ['docs'];
  const m = recordingManager([route('docs'), answer('ok')]);
  const hookOn = () => { off = []; };
  const origSend = m.sendToAgent.bind(m);
  m.sendToAgent = async (...args) => { if (m.calls.filter((c) => c.agent === 'aminDamon').length === 0) hookOn(); return origSend(...args); };
  const r = run(m, null, { disabledAgents: () => off });
  await r.done;
  assert.ok(m.calls.some((c) => c.agent === 'docs'));
});

test('disabledAgents: a disabled aminDamon makes the task throw before anything is sent', async () => {
  const m = recordingManager([answer('x')]);
  const r = run(m, null, { disabledAgents: () => ['aminDamon'] });
  await assert.rejects(r.done, (err) => err.agent === 'aminDamon' && /disabled/.test(err.message));
  assert.equal(m.calls.length, 0);
});

test('disabledAgents: contextNote for aminDamon lists the disabled agents (and only valid ones)', async () => {
  const m = recordingManager([answer('x')]);
  await run(m, null, { disabledAgents: () => ['docs', 'github', 'bogus'], contextNote: 'base note' }).done;
  const msg = m.calls[0].msg;
  assert.match(msg, /base note/);
  assert.match(msg, /Disabled by the user \(never route to these[^)]*\)[^\n]*: docs, github/);
  assert.doesNotMatch(msg, /bogus/);
});

test('disabledAgents: nothing disabled adds no note', async () => {
  const m = recordingManager([answer('x')]);
  await run(m, null, { disabledAgents: () => [] }).done;
  assert.doesNotMatch(m.calls[0].msg, /Disabled by the user/);
});

test('disabledAgents: blog disabled adds the activation-JSON note; aminDamon cannot route to blog or marketing for it', async () => {
  const m = recordingManager([answer('x')]);
  await run(m, null, { disabledAgents: () => ['blog'] }).done;
  const msg = m.calls[0].msg;
  assert.match(msg, /Disabled by the user[^\n]*: blog/);
  assert.match(msg, /blog is NOT enabled for this project/);
  assert.match(msg, /\{"enabled": true\}/);
  assert.match(msg, /not to marketing either/);
});

test('disabledAgents: blog enabled (not in the list) adds no activation note', async () => {
  const m = recordingManager([answer('x')]);
  await run(m, null, { disabledAgents: () => [] }).done;
  assert.doesNotMatch(m.calls[0].msg, /blog is NOT enabled/);
});

test('digestForRouter: short replies untouched, long ones keep head, CHANGES and markers', () => {
  const { digestForRouter } = require('../src/main/orchestrator');
  assert.equal(digestForRouter('short'), 'short');
  const long = `HEAD\n${'x'.repeat(9000)}\nREROUTE: coding\n${'y'.repeat(9000)}\nCHANGES:\n- a.js — fix`;
  const d = digestForRouter(long);
  assert.ok(d.length < long.length / 2);
  assert.ok(d.startsWith('HEAD'));
  assert.ok(/REROUTE: coding/.test(d));
  assert.ok(/CHANGES:\n- a\.js — fix$/.test(d));
  assert.ok(/omitted/.test(d));
});

test('digestForRouter: no CHANGES section falls back to the 2500-char tail', () => {
  const { digestForRouter, extractChanges } = require('../src/main/orchestrator');
  const long = `HEAD\n${'x'.repeat(10000)}\nTAILMARK ${'z'.repeat(2400)}`;
  assert.equal(extractChanges(long), '');
  const d = digestForRouter(long);
  assert.ok(d.startsWith('HEAD'));
  assert.ok(d.includes('TAILMARK'));
  assert.ok(d.endsWith('z'.repeat(100)));
  assert.ok(d.length < 2500 + 2500 + 600);
  assert.ok(/omitted/.test(d));
});

// ---- aminDamon picks model + effort per task ----
function pickManager(scripts, provider = 'claude') {
  const m = fakeManager(scripts);
  m.getProvider = () => provider;
  m.models = []; m.efforts = [];
  m.setModelChoice = (s, a, id) => { m.models.push([a, id]); return true; };
  m.setEffortChoice = (s, a, id) => { m.efforts.push([a, id]); return true; };
  return m;
}
const routeWith = (target, model, effort) => ({ decision: 'route', target, task: 't', context: '', model, effort });

test('auto pick: model and effort from the routing decision are applied to the target agent, no dialog', async () => {
  const m = pickManager({ legacy: [routeWith('docs', 'claude-haiku-5-5', 'low'), answer('ok')] });
  let asked = 0;
  await run(m, null, { askUser: async () => { asked++; return {}; } }).done;
  assert.equal(asked, 0);
  assert.deepEqual(m.models, [['docs', 'claude-haiku-5-5']]);
  assert.deepEqual(m.efforts, [['docs', 'low']]);
});

test('auto pick: ids outside the allowed list (opus, xhigh, wrong provider) are ignored', async () => {
  const m = pickManager({ legacy: [routeWith('coding', 'claude-opus-5-5', 'max'), routeWith('docs', 'gpt-5', 'xhigh'), answer('ok')] });
  await run(m, null, { confirm: async () => true }).done;
  assert.deepEqual(m.models, []);
  assert.deepEqual(m.efforts, []);
});

test('auto pick: opus is honored only with "heavy": true (and never on Codex)', async () => {
  const heavy = pickManager({ legacy: [{ ...routeWith('coding', 'claude-opus-5-5', 'high'), heavy: true }, answer('ok')] });
  await run(heavy, null, {}).done;
  assert.deepEqual(heavy.models, [['coding', 'claude-opus-5-5']]);
  assert.deepEqual(heavy.efforts, [['coding', 'high']]);
  const codex = pickManager({ legacy: [{ ...routeWith('coding', 'claude-opus-5-5', 'high'), heavy: true }, answer('ok')] }, 'codex');
  await run(codex, null, {}).done;
  assert.deepEqual(codex.models, []);
});

test('auto pick: video has a model floor (Opus/Fable): cheaper picks are ignored, Opus/Fable need no "heavy" flag', async () => {
  const cheap = pickManager({ legacy: [routeWith('video', 'claude-sonnet-5', 'high'), answer('ok')] });
  await run(cheap, null, {}).done;
  assert.deepEqual(cheap.models, [], 'router cannot move video down to sonnet');
  assert.deepEqual(cheap.efforts, [['video', 'high']]);
  const haiku = pickManager({ legacy: [{ ...routeWith('video', 'claude-haiku-5-5', 'low'), heavy: true }, answer('ok')] });
  await run(haiku, null, {}).done;
  assert.deepEqual(haiku.models, [], 'not even with "heavy": true');
  const fable = pickManager({ legacy: [routeWith('video', 'claude-fable-5-2', 'high'), answer('ok')] });
  await run(fable, null, {}).done;
  assert.deepEqual(fable.models, [['video', 'claude-fable-5-2']]);
  const opus = pickManager({ legacy: [{ ...routeWith('video', 'claude-opus-5-5', 'high'), heavy: true }, answer('ok')] });
  await run(opus, null, {}).done;
  assert.deepEqual(opus.models, [['video', 'claude-opus-5-5']]);
  // other agents are unaffected by the video floor
  const docs = pickManager({ legacy: [routeWith('docs', 'claude-sonnet-5', 'low'), answer('ok')] });
  await run(docs, null, {}).done;
  assert.deepEqual(docs.models, [['docs', 'claude-sonnet-5']]);
});

test('auto pick: the video floor respects a user-curated enabled-model list (only enabled floor models)', async () => {
  const m = pickManager({ legacy: [routeWith('video', 'claude-sonnet-5', 'high'), routeWith('video', 'claude-opus-5-5', 'high'), answer('ok')] });
  m.getEnabledModels = () => ['claude-sonnet-5', 'claude-opus-5-5'];
  await run(m, null, { confirm: async () => true }).done;
  assert.deepEqual(m.models, [['video', 'claude-opus-5-5']]);
});

test('auto pick: Codex uses catalog models for its workers and keeps picks scoped to each task', async () => {
  const sol = 'gpt-6.2-sol';
  const astra = 'gpt-6.2-astra';
  const m = pickManager({
    A: [routeWith('docs', sol, 'low'), answer('ok')],
    B: [{ ...routeWith('docs', sol, 'high'), requested_model: 'Astra' }, answer('ok')],
    C: [routeWith('docs', 'unknown-model', 'low'), answer('ok')],
  }, 'codex');
  m.listCodexModels = async () => [{ id: sol, label: 'Sol' }, { id: astra, label: 'Astra' }];
  m.resolveRequestedModel = async (name) => name === 'Astra' ? astra : null;
  await Promise.all([run(m, 'A').done, run(m, 'B', { prompt: 'Write the docs with Astra' }).done, run(m, 'C').done]);
  const docs = m.calls.filter(({ agent }) => agent === 'docs');
  assert.deepEqual(docs.map(({ taskId, modelOverride }) => [taskId, modelOverride]).sort(),
    [['A', sol], ['B', astra], ['C', undefined]]);
  const router = m.calls.find(({ agent }) => agent === 'aminDamon');
  assert.match(router.msg, /Active provider: Codex[\s\S]*gpt-6\.2-sol[\s\S]*gpt-6\.2-astra/);
  assert.equal(router.modelOverride, undefined);
  assert.deepEqual(m.models, []);
});

test('auto pick: omitted settings leave the agent untouched; Codex ignores legacy model IDs', async () => {
  const m = pickManager({ legacy: [route('docs'), answer('ok')] });
  await run(m, null, {}).done;
  assert.deepEqual(m.models.concat(m.efforts), []);
  const c = pickManager({ legacy: [routeWith('coding', 'gpt-5-mini', 'low'), answer('ok')] }, 'codex');
  await run(c, null, {}).done;
  assert.deepEqual(c.models, []);
  assert.deepEqual(c.efforts, [['coding', 'low']]);
});

test('browser on demand: only a route flagged "browser" (or whose task asks for the browser) turns Chrome on', async () => {
  const mk = (decision) => { const m = pickManager({ legacy: [decision, answer('ok')] }); m.browser = []; m.setBrowserChoice = (s, a, on) => { m.browser.push([a, on]); return true; }; return m; };
  const plain = mk({ decision: 'route', target: 'analyze', task: 'check the test database', context: '' });
  await run(plain, null, {}).done;
  assert.deepEqual(plain.browser, []);
  const flagged = mk({ decision: 'route', target: 'analyze', task: 'read the Zibal panel settings', context: '', browser: true });
  await run(flagged, null, {}).done;
  assert.deepEqual(flagged.browser, [['analyze', true]]);
  const byText = mk({ decision: 'route', target: 'analyze', task: 'open the site, use the Claude in Chrome tools', context: '' });
  await run(byText, null, {}).done;
  assert.deepEqual(byText.browser, [['analyze', true]]);
});

test('browser grant: the explicit flag reaches the manager; a granted Founder employee gets the browser rules', async () => {
  const mk = (decision) => {
    const m = pickManager({ legacy: [decision, answer('ok')] });
    m.browser = [];
    m.setBrowserChoice = (s, a, on, explicit) => { m.browser.push([a, explicit]); return true; };
    m.founderChrome = () => true;
    return m;
  };
  const flagged = mk({ decision: 'route', target: 'coding', task: 'check the payment panel', context: '', browser: true });
  await run(flagged, null, {}).done;
  assert.deepEqual(flagged.browser, [['coding', true]]);
  assert.ok(flagged.calls.find((c) => c.agent === 'coding').msg.startsWith('Claude in Chrome tools'));
  const byText = mk({ decision: 'route', target: 'coding', task: 'fix the dashboard page', context: '' });
  await run(byText, null, {}).done;
  assert.deepEqual(byText.browser, [['coding', false]]);
});

test('figma on demand: a route flagged "figma" (or whose task names Figma) attaches the Figma MCP and hints the agent', async () => {
  const mk = (decision) => { const m = pickManager({ legacy: [decision, answer('ok')] }); m.figma = []; m.setFigmaChoice = (s, a, on) => { m.figma.push([a, on]); return true; }; return m; };
  const plain = mk({ decision: 'route', target: 'coding', task: 'fix the login bug', context: '' });
  await run(plain, null, {}).done;
  assert.deepEqual(plain.figma, []);
  const flagged = mk({ decision: 'route', target: 'coding', task: 'implement the new header', context: '', figma: true });
  await run(flagged, null, {}).done;
  assert.deepEqual(flagged.figma, [['coding', true]]);
  const byText = mk({ decision: 'route', target: 'coding', task: 'build this from the Figma file', context: '' });
  await run(byText, null, {}).done;
  assert.deepEqual(byText.figma, [['coding', true]]);
});

test('artifacts on demand: a route flagged "design" (or naming Claude Design) grants it; a granted agent gets the hint', async () => {
  const mk = (decision, granted = false) => {
    const m = pickManager({ legacy: [decision, answer('ok')] });
    m.art = []; m.setArtifactsChoice = (s, a, on) => { m.art.push([a, on]); return true; };
    m.effectiveArtifacts = () => granted;
    return m;
  };
  const plain = mk({ decision: 'route', target: 'coding', task: 'fix the login bug', context: '' });
  await run(plain, null, {}).done;
  assert.deepEqual(plain.art, []);
  assert.ok(!plain.calls.find((c) => c.agent === 'coding').msg.includes('mcp__claude-artifacts'));
  const flagged = mk({ decision: 'route', target: 'coding', task: 'make a landing page mockup', context: '', design: true }, true);
  await run(flagged, null, {}).done;
  assert.deepEqual(flagged.art, [['coding', true]]);
  assert.ok(flagged.calls.find((c) => c.agent === 'coding').msg.startsWith('Claude artifacts tools'));
  const byText = mk({ decision: 'route', target: 'coding', task: 'یک طرح در کلاد دیزاین بساز', context: '' });
  await run(byText, null, {}).done;
  assert.deepEqual(byText.art, [['coding', true]]);
});

test('auto pick: each task in a parallel batch gets its own model/effort', async () => {
  fileLock.release('S');
  const m = pickManager({ A: [{ decision: 'route_parallel', tasks: [{ target: 'analyze', task: 't', model: 'claude-sonnet-5', effort: 'medium' }, { target: 'idea', task: 't2', model: 'claude-haiku-5-5', effort: 'low' }] }, answer('ok')] });
  await run(m, 'A', {}).done;
  assert.deepEqual(m.models.sort(), [['analyze', 'claude-sonnet-5'], ['idea', 'claude-haiku-5-5']]);
  assert.deepEqual(m.efforts.sort(), [['analyze', 'medium'], ['idea', 'low']]);
  fileLock.release('S');
});

// ---- trivial changes: no reviewer, no auto-doc ----
const { isTrivialChange } = require('../src/main/orchestrator');

test('isTrivialChange: TRIVIAL marker, deletion-only lists; not ordinary edits', () => {
  assert.equal(isTrivialChange('done\nTRIVIAL: yes\nCHANGES:\n- a.js — rename prop'), true);
  assert.equal(isTrivialChange('x\nCHANGES:\n- app/pricing/ — deleted directory\n- llms.txt — removed broken link'), true);
  assert.equal(isTrivialChange('x\nCHANGES:\n- a.js — removed import and updated handler'), false);
  assert.equal(isTrivialChange(CODED), false);
  assert.equal(isTrivialChange('nothing changed'), false);
});

test('trivial coding change skips reviewer and tells aminDamon not to route to reviewer/docs', async () => {
  const m = reviewManager({ legacy: [route('coding'), answer('final')] }, 'ok\nTRIVIAL: yes\nCHANGES:\n- src/a.js — clip-path -> clipPath');
  const out = await run(m, null).done;
  assert.equal(out.response, 'final');
  assert.deepEqual(m.calls.map((c) => c.agent), ['aminDamon', 'coding', 'aminDamon']);
  assert.match(m.aminMsgs[1], /trivial/i);
});

test('trivial change: an auto_doc route from aminDamon is turned into a final answer', async () => {
  const doc = { decision: 'route', target: 'docs', auto_doc: true, task: 'doc', context: 'c' };
  const m = reviewManager({ legacy: [route('coding'), doc, answer('final')] }, 'ok\nTRIVIAL: yes\nCHANGES:\n- src/a.js — typo');
  const out = await run(m, null).done;
  assert.equal(out.response, 'final');
  assert.ok(!m.calls.some((c) => c.agent === 'docs' || c.agent === 'reviewer'));
});

test('mandatory review: reviewer is reset to a fresh context first and receives the diff of the CHANGES files', async () => {
  const m = reviewManager({ legacy: [route('coding'), answer('final')] }, CODED);
  const resets = [];
  m.resetAgent = (s, agent, taskId) => { resets.push({ s, agent, taskId, callsBefore: m.calls.filter((c) => c.agent === 'reviewer').length }); return true; };
  let asked;
  const reviewDiff = async (projectPath, changes) => { asked = { projectPath, changes }; return 'DIFF of the listed files:\n+new line'; };
  await run(m, null, { reviewDiff }).done;
  assert.deepEqual(resets, [{ s: 'S', agent: 'reviewer', taskId: null, callsBefore: 0 }]);
  assert.equal(asked.projectPath, process.cwd());
  assert.match(asked.changes, /src\/a\.js/);
  const msg = m.calls.find((c) => c.agent === 'reviewer').msg;
  assert.match(msg, /CHANGES reported by coding:/);
  assert.match(msg, /DIFF of the listed files:\n\+new line$/);
});

test('mandatory review still runs when the diff cannot be built', async () => {
  const m = reviewManager({ legacy: [route('coding'), answer('final')] }, CODED);
  await run(m, null, { reviewDiff: async () => { throw new Error('no git'); } }).done;
  const msg = m.calls.find((c) => c.agent === 'reviewer').msg;
  assert.ok(!/DIFF of/.test(msg));
  assert.match(m.aminMsgs[1], /VERDICT: APPROVE/);
});

// ---- blog agent: BLOG_BRIEF / BLOG_ARTICLE / BLOG_BODY handling + quality gate ----
function blogManager(blogReplies) {
  const m = fakeManager({ legacy: [route('blog'), answer('final')] });
  const base = m.sendToAgent;
  m.blogMsgs = [];
  m.sendToAgent = async (s, agent, msg, t, id) => {
    if (agent !== 'blog') return base(s, agent, msg, t, id);
    m.calls.push({ sessionId: s, agent, taskId: id });
    m.blogMsgs.push(msg);
    return blogReplies.shift();
  };
  return m;
}
const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const blogReply = (body, brief = '{"mode":"write","topic":"t","language":"en","targetWords":100,"keywords":["word1"]}') =>
  `BLOG_BRIEF: ${brief}\nBLOG_ARTICLE: {"mode":"write","title":"A good title here","slug":"good-title","metaDescription":"${'m'.repeat(90)} word1","keywords":["word1"]}\nBLOG_BODY:\n${body}\nBLOG_BODY_END`;

test('blog: body outside the JSON is validated and filed in the cabinet without a retry', async () => {
  const good = `## Intro\n\nHe said "hi" {x} ${words(50)} [s](https://e.com)\n\n## More\n\n${words(50)}`;
  const m = blogManager([blogReply(good)]);
  const props = [];
  await run(m, null, { proposeCabinet: async (a, p) => { props.push(...p); return []; } }).done;
  assert.equal(m.blogMsgs.length, 1); // only the routed message, no retry
  assert.equal(props.length, 1);
  assert.equal(props[0].doc.kind, 'article');
  assert.equal(JSON.parse(props[0].doc.body).body, good);
});

test('blog: a blocking quality issue triggers exactly one retry with the issues listed; the fixed article is filed', async () => {
  const bad = `## Intro\n\n${words(20)} TODO`;
  const good = `## Intro\n\n${words(50)} [s](https://e.com)\n\n## More\n\n${words(50)}`;
  const m = blogManager([blogReply(bad), blogReply(good)]);
  const props = [];
  await run(m, null, { proposeCabinet: async (a, p) => { props.push(...p); return []; } }).done;
  assert.equal(m.blogMsgs.length, 2);
  assert.match(m.blogMsgs[1], /quality:.*TOO_SHORT/);
  assert.match(m.blogMsgs[1], /PLACEHOLDER_TEXT/);
  assert.match(m.blogMsgs[1], /BLOG_BODY/);
  assert.equal(props.length, 1);
  assert.equal(JSON.parse(props[0].doc.body).body, good);
});

test('blog: still-blocking quality after the retry does not drop a schema-valid article, it adds notes', async () => {
  const bad = `## Intro\n\n${words(20)}`;
  const m = blogManager([blogReply(bad), blogReply(bad)]);
  const props = [];
  const out = await run(m, null, { proposeCabinet: async (a, p) => { props.push(...p); return []; } }).done;
  assert.equal(m.blogMsgs.length, 2);
  assert.equal(props.length, 1);
  assert.ok(out);
});

test('blog: BLOG_FORMAT is validated through the schema before it is saved', async () => {
  const saved = [];
  const blogFormat = { get: () => null, set: (o) => { saved.push(o); return { ok: true }; } };
  const m = blogManager(['ok\nBLOG_FORMAT: {"language":"fa","sections":["intro"]}']);
  await run(m, null, { blogFormat }).done;
  assert.deepEqual(saved, [{ language: 'fa', sections: ['intro'] }]);
  const m2 = blogManager(['BLOG_FORMAT: {}']);
  const saved2 = [];
  await run(m2, null, { blogFormat: { get: () => null, set: (o) => { saved2.push(o); return { ok: true }; } } }).done;
  assert.equal(saved2.length, 0);
});

// ---- campaign brief: marketing -> blog / video ----
const BRIEF = { version: 1, campaign: 'Spring Sale', goal: 'Sell 100 plans', cta: 'Start free', blog: { topic: 'Why spring sale' }, video: { concept: '15s promo', aspect: '9:16' } };
function briefManager(aminReplies, marketingReply) {
  const m = recordingManager(aminReplies);
  const base = m.sendToAgent.bind(m);
  m.sendToAgent = async (s, agent, msg, ...rest) => {
    if (agent === 'marketing') { m.calls.push({ agent, msg }); return marketingReply; }
    return base(s, agent, msg, ...rest);
  };
  return m;
}

test('campaign brief: marketing\'s CAMPAIGN_BRIEF is validated, stripped from the reply, noted for aminDamon and forwarded to blog and video', async () => {
  const m = briefManager([route('marketing'),
    { decision: 'route_parallel', tasks: [{ target: 'blog', task: 'article', files: ['a.md'] }, { target: 'video', task: 'clip', files: ['b.md'] }] },
    answer('ok')], `Plan text\nCAMPAIGN_BRIEF: ${JSON.stringify(BRIEF)}`);
  const out = await run(m, null, { confirm: async () => true }).done;
  assert.equal(out.response, 'ok');
  const amin = m.calls.filter((c) => c.agent === 'aminDamon');
  assert.match(amin[1].msg, /valid CAMPAIGN BRIEF "Spring Sale"[\s\S]*blog and video/);
  assert.match(amin[1].msg, /Campaign brief captured/);
  assert.doesNotMatch(amin[1].msg, /CAMPAIGN_BRIEF:/);
  const blog = m.calls.find((c) => c.agent === 'blog').msg;
  const video = m.calls.find((c) => c.agent === 'video').msg;
  assert.match(blog, /^\[CAMPAIGN BRIEF from marketing/);
  assert.ok(blog.includes('Why spring sale') && !blog.includes('15s promo'));
  assert.ok(video.includes('15s promo') && video.includes('Start free'));
});

test('campaign brief: an invalid brief is rejected, reported to aminDamon and never forwarded', async () => {
  const m = briefManager([route('marketing'), route('blog'), answer('ok')], `Plan\nCAMPAIGN_BRIEF: ${JSON.stringify({ campaign: 'X' })}`);
  await run(m, null, { confirm: async () => true }).done;
  assert.match(m.calls.filter((c) => c.agent === 'aminDamon')[1].msg, /CAMPAIGN_BRIEF that was rejected \(goal: is required\)/);
  assert.doesNotMatch(m.calls.find((c) => c.agent === 'blog').msg, /CAMPAIGN BRIEF from marketing/);
});

test('campaign brief: the brief is sent to an agent once per task and not to a disabled agent\'s note', async () => {
  const m = briefManager([route('marketing'), route('blog'), route('blog'), answer('ok')], `CAMPAIGN_BRIEF: ${JSON.stringify(BRIEF)}`);
  await run(m, null, { confirm: async () => true, disabledAgents: () => ['video'] }).done;
  const blogs = m.calls.filter((c) => c.agent === 'blog');
  assert.match(blogs[0].msg, /CAMPAIGN BRIEF from marketing/);
  assert.doesNotMatch(blogs[1].msg, /CAMPAIGN BRIEF from marketing/);
  assert.match(m.calls.filter((c) => c.agent === 'aminDamon')[1].msg, /deliverables to blog,/);
});

test('routerMax: flow plans reach aminDamon whole, other agents keep the small digest cap', () => {
  const { digestForRouter, routerMax } = require('../src/main/orchestrator');
  const plan = 'step '.repeat(4000); // ~20k chars
  assert.equal(digestForRouter(plan, routerMax('flow')), plan);
  assert.notEqual(digestForRouter(plan, routerMax('coding')), plan);
});

test('a broken decision JSON is re-asked once instead of being shown raw', async () => {
  const manager = fakeManager({ legacy: ['{"decision":"answer","response":"say "hi""}', answer('Fixed reply')] });
  const result = await run(manager, null).done;
  assert.deepEqual(manager.calls.map((call) => call.agent), ['aminDamon', 'aminDamon']);
  assert.match(manager.calls[1].msg, /not valid JSON/);
  assert.strictEqual(result.response, 'Fixed reply');
});
