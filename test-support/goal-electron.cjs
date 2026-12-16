'use strict';

// Launch the application entry point, with its production preload, auth, handlers and disk stores.
// Provider discovery, credentials and provider responses are synthetic.
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const [profile, phase] = process.argv.slice(-2);
const userData = path.join(profile, 'user-data');
fs.mkdirSync(userData, { recursive: true });
app.setPath('appData', profile);
app.setPath('userData', userData);
app.setPath('sessionData', userData);
app.disableHardwareAcceleration();
const provider = phase === 'models' ? 'codex' : 'google-genai';
const installedProvider = { installed: true, loggedIn: true, version: '0.0.0-test' };
require('../src/main/providers').detectAll = async () => ({ [provider]: installedProvider });
const observedCodexModel = { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', isDefault: true };
if (provider === 'codex') {
  require('../src/main/providers/codex').detect = async () => installedProvider;
  require('../src/main/providers/codex-runtime').listModels = async () => [observedCodexModel];
  delete process.env.DAMON_CODEX_MODEL;
  delete process.env.DAMON_CODEX_MODEL_AMINDAMON;
  process.env.CODEX_HOME = path.join(profile, 'codex');
}
require('../src/main/api-key-secrets').createApiKeyStore = () => ({
  getConfig: () => ({ key: 'test-only' }), status: () => ({ hasKey: true }),
});

const calls = [];
const replies = new Map();
function queue(agent, ...turns) {
  replies.set(agent, [...(replies.get(agent) || []), ...turns]);
}
require('../src/main/providers/google-genai-runtime').startTurn = async ({ agent, text, profile, onEvent }) => {
  const turn = replies.get(agent)?.shift();
  calls.push({ agent, text, profile, unexpected: !turn });
  if (!turn) throw new Error(`Unexpected provider turn for ${agent}`);
  const { reply, cost = 0, isError = false, usage, wait } = turn;
  if (wait) await wait;
  onEvent({ kind: 'result', text: typeof reply === 'string' ? reply : JSON.stringify(reply), isError,
    usage: { input: 1, output: 1, turns: 1, costUsd: cost, costKind: 'actual', ...usage } });
};
const team = ['writer', 'checker'].map((id) => ({
  id, role: id, tools: ['Edit'], model: 'gemini-3-flash', effort: 'low',
}));
const setup = { decision: 'answer', response: 'Ready', agents: team };
const done = { decision: 'answer', response: 'Verified deliverable', goal_status: 'done' };
const route = (target) => ({ decision: 'route', target, task: 'Check the result' });

async function exercise(win) {
  const js = (source) => win.webContents.executeJavaScript(source);
  const invoke = (method, ...args) => js(`window.damon.${method}(...${JSON.stringify(args)})`);
  const ok = async (method, ...args) => {
    const r = await invoke(method, ...args);
    assert.equal(r?.ok, true, `${method}: ${JSON.stringify(r)}`);
    return r;
  };
  await js(`window.events = [];
    for (const [kind, subscribe] of Object.entries({
      update: damon.goal.onUpdate, budget: damon.goal.onBudgetReached,
      approval: damon.cabinet.onProposals, close: damon.task.onDialogsClosed,
      started: damon.task.onStarted, finished: damon.task.onFinished
    })) subscribe(data => events.push({kind, ...data})); void 0;`);
  const wait = async (predicate) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const event = await js(`events.findLast(e => ${predicate})`);
      if (event) return event;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const recent = await js('events.slice(-2).map(e => [e.kind, e.goal?.status, e.goal?.steps?.at(-1)?.summary])');
    assert.fail(`Timed out waiting for ${predicate}: ${JSON.stringify(recent)}`);
  };
  const manifest = path.join(profile, 'expected.json');
  const password = 'Integration-Only-753';
  if (phase === 'models') {
    await ok('auth.register', 'alpha', 'alpha@example.test', password);
    await ok('provider.set', provider);
    const { session } = await ok('createSession', profile);
    const fresh = await ok('models.get', session.id);
    assert.equal(fresh.amin.label, `${observedCodexModel.label} (account default)`);
    // The app writes its store a moment after a change (cached-store.js); let that happen before editing the file.
    await new Promise((resolve) => setTimeout(resolve, 600));
    seedCodexRollout('alpha', session.id);
    const resumed = await ok('models.get', session.id);
    assert.equal(resumed.amin.actualModel, observedCodexModel.id);
    await js(`window.openTestChat(${JSON.stringify(session)}, 'codex')`);
    await checkModelPicker(js, session.id);
    return;
  }
  if (phase === 'restart') {
    const expected = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    for (const [name, own, other] of [['alpha', expected.a, expected.b], ['beta', expected.b, expected.a]]) {
      await ok('auth.login', name, password);
      const state = await ok('goal.get', own.sid);
      assert.equal(state.goal.id, own.id);
      assert.equal(state.goal.spentUsd, own.spent);
      assert.deepEqual(state.goal.agents.map(a => a.id), team.map(a => a.id));
      assert.equal((await invoke('goal.get', other.sid)).code, 'NO_SESSION');
      const { userFileName } = require('../src/main/user-store');
      const disk = JSON.parse(fs.readFileSync(path.join(userData, 'users', userFileName(name) + '.json'), 'utf8'));
      assert.deepEqual(Object.keys(disk.goals), [own.sid]);
      assert.deepEqual(Object.keys(disk.goalArchive || {}), name === 'alpha' ? [own.sid] : []);
      if (name === 'alpha') {
        assert.equal(state.history[0].id, expected.finished);
        const log = await ok('chatLog.load', own.sid);
        assert.ok(log.messages.some(m => m.id === `goal-${expected.finished}-done` && m.text === done.response));
      }
      await ok('auth.logout');
    }
    assert.equal(calls.length, 0);
    await ok('auth.login', 'beta', password);
    const sidebarChat = (await ok('createSession', profile, { newChat: true })).session;
    const longTitle = 'بررسی وضعیت هدف و پیشرفت پروژه '.repeat(10);
    const agents = Array.from({ length: 8 }, (_, i) => ({ id: `member_${i}`, tools: ['Read'] }));
    queue('aminDamon', { reply: { ...setup, agents } }, { reply: { decision: 'answer', goal_question: 'چه چیزی را بررسی کنیم؟' } });
    const started = await ok('goal.start', { sessionId: sidebarChat.id, text: longTitle, budgetUsd: 2 });
    await wait(`e.goal?.id === ${JSON.stringify(started.goal.id)} && e.goal.status === 'paused_question' && !e.draining`);
    await checkSidebar(win, sidebarChat, expected.b.sid);
    return;
  }

  async function account(name) {
    await ok('auth.register', name, `${name}@example.test`, password);
    await ok('provider.set', provider);
    await ok('modelCatalog.setEnabled', provider, 'gemini-3-flash', true);
    return (await ok('createSession', profile)).session.id;
  }
  const a = await account('alpha');
  const start = (sid, text, budgetUsd) => ok('goal.start', { sessionId: sid, text, budgetUsd });
  const settled = (id, status) => wait(`e.kind === 'update' && e.goal?.id === ${JSON.stringify(id)} && e.goal.status === ${JSON.stringify(status)} && !e.draining`);
  assert.equal((await invoke('goal.start', { sessionId: a, text: 'Missing cap' })).code, 'BUDGET_REQUIRED');
  queue('aminDamon', { reply: setup, cost: 1 });
  const { goal: first } = await start(a, 'Team and review', 1);
  await settled(first.id, 'paused');
  const budget = await wait("e.kind === 'budget'");
  assert.equal(budget.goalId, first.id);
  assert.equal(budget.spentUsd, 1);
  assert.equal((await invoke('goal.resume', a, first.id)).ok, false);
  assert.equal((await ok('goal.raiseBudget', a, first.id, 1)).goal.status, 'paused');
  const parallel = { decision: 'route_parallel', tasks: team.map(({ id }) => ({
    target: id, files: [`${id}.js`], task: `Update ${id}`,
  })) };
  queue('aminDamon', { reply: setup }, { reply: parallel }, { reply: done }, { reply: route('writer') }, { reply: done });
  queue('writer', { reply: 'Changed writer\nCHANGES:\n- writer.js - validate input', cost: 0.25 },
    { reply: 'Fixed finding\nCHANGES:\n- writer.js - handle empty input' });
  queue('checker', { reply: 'Changed checker\nCHANGES:\n- checker.js - validate results' });
  queue('reviewer', { reply: 'MAJOR empty input fails\nVERDICT: CHANGES_REQUESTED' }, { reply: 'VERDICT: APPROVE' });
  await ok('goal.raiseBudget', a, first.id, 5);
  const finished = (await settled(first.id, 'done')).goal;
  assert.equal(finished.spentUsd, 1.25);
  assert.equal(finished.finalResponse, done.response);
  const reviews = calls.filter(c => c.agent === 'reviewer');
  assert.equal(reviews.length, 2);
  assert.match(reviews[0].text, /writer\.js/);
  assert.match(reviews[0].text, /checker\.js/);
  assert.match(reviews[1].text, /empty input fails/);
  for (const call of calls.filter(c => team.some(a => a.id === c.agent))) {
    assert.equal(call.profile.modelOverride, 'gemini-3-flash');
    assert.equal(call.profile.effort, 'low');
  }

  queue('aminDamon', { reply: setup }, { reply: route('writer') });
  queue('writer', { reply: 'CABINET_PROPOSE: {"op":"add","doc":{"kind":"note","title":"Draft","body":"Review me"}}', cost: 0.5 });
  const { goal: second } = await start(a, 'Wait for approval', 2);
  const approval = await wait("e.kind === 'approval'");
  const callCount = calls.length;
  await ok('goal.pause', a, second.id);
  await wait(`e.kind === 'close' && e.taskId === ${JSON.stringify(approval.taskId)}`);
  const paused = (await settled(second.id, 'paused')).goal;
  assert.equal(paused.pauseReason, 'user');
  assert.equal(paused.spentUsd, 0.5);
  await invoke('cabinet.answer', ['p0'], a, approval.taskId);
  assert.equal(calls.length, callCount);

  const sibling = (await ok('createSession', profile, { newChat: true })).session.id;
  const emptyTeam = { ...setup, agents: [{ id: 'observer', tools: ['Read'] }] };
  queue('aminDamon', { reply: emptyTeam }, { reply: route('writer') }, { reply: done });
  const { goal: isolated } = await start(sibling, 'Separate team', 2);
  await settled(isolated.id, 'done');
  assert.deepEqual(calls.slice(callCount).map(c => c.agent), ['aminDamon', 'aminDamon', 'aminDamon']);
  assert.match(calls.at(-1).text, /not a valid agent/);

  // A failed work turn can still be billable. Retrying after a cap increase charges it exactly once.
  queue('aminDamon', { reply: emptyTeam, cost: 0.25 },
    { reply: 'Provider failure', cost: 0.75, isError: true, usage: { costKind: 'estimated', estimatedCostUsd: 0.75 } });
  const { goal: metered } = await start(sibling, 'Work budget', 1);
  const capped = (await settled(metered.id, 'paused')).goal;
  assert.equal(capped.pauseReason, 'budget');
  assert.equal(capped.actualUsd, 0.25);
  assert.equal(capped.estimatedUsd, 0.75);
  assert.equal(capped.spentUsd, 1);
  queue('aminDamon', { reply: done, usage: { costKind: 'unknown', unknownTurns: 1 } });
  await js('window.events = []');
  await ok('goal.raiseBudget', sibling, metered.id, 3);
  const unpriced = (await settled(metered.id, 'paused')).goal;
  assert.equal(unpriced.unknownTurns, 1);
  assert.equal(unpriced.budgetFloor, 3);
  assert.equal(unpriced.spentUsd, 1);
  assert.equal((await ok('goal.raiseBudget', sibling, metered.id, 2)).goal.status, 'paused');
  await ok('goal.cancel', sibling, metered.id);

  let release;
  queue('aminDamon', { reply: emptyTeam }, { reply: route('observer') });
  queue('observer', { reply: 'Late result', wait: new Promise(resolve => { release = resolve; }) });
  await start(sibling, 'Delete during a hand-off', 4);
  const deadline = Date.now() + 4000;
  while (calls.at(-1).agent !== 'observer' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls.at(-1).agent, 'observer');
  await ok('deleteSession', sibling, { force: true });
  release();
  await wait(`e.kind === 'update' && e.sessionId === ${JSON.stringify(sibling)} && e.goal === null`);
  assert.equal((await invoke('goal.get', sibling)).code, 'NO_SESSION');
  await wait(`e.kind === 'finished' && e.sessionId === ${JSON.stringify(sibling)} && e.taskId === events.findLast(x => x.kind === 'started' && x.sessionId === e.sessionId)?.taskId`);
  await ok('auth.logout');
  const b = await account('beta');
  assert.equal((await invoke('goal.get', a)).code, 'NO_SESSION');
  assert.equal((await ok('goal.get', b)).goal, null);
  queue('aminDamon', { reply: setup }, { reply: done, cost: 0.75 });
  const { goal: beta } = await start(b, 'Account B', 2);
  assert.equal((await settled(beta.id, 'done')).goal.spentUsd, 0.75);
  assert.ok(calls.every(c => !c.unexpected));
  for (const turns of replies.values()) assert.equal(turns.length, 0);
  fs.writeFileSync(manifest, JSON.stringify({ finished: first.id,
    a: { sid: a, id: second.id, spent: 0.5 }, b: { sid: b, id: beta.id, spent: 0.75 } }));
}

async function checkSidebar(win, session, previousSid) {
  win.setContentSize(320, 600);
  const js = source => win.webContents.executeJavaScript(source).catch(err => {
    throw new Error(`Sidebar assertion failed while evaluating ${source.slice(0, 100)}`, { cause: err });
  });
  // Flush the renderer's pending React layout and effects after switching chats or clicking.
  const paint = () => js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  await js(`openTestChat(${JSON.stringify({ ...session, id: previousSid })})`);
  await paint();
  await js(`openTestChat(${JSON.stringify(session)})`);
  const deadline = Date.now() + 4000;
  while (!await js("document.querySelector('[data-testid=goal-status]')?.textContent.includes('Waiting for answer')")) {
    if (Date.now() > deadline) assert.fail('Goal status did not render');
    await paint();
  }
  const state = await js(`damon.goal.get(${JSON.stringify(session.id)})`);
  const previous = await js(`damon.goal.get(${JSON.stringify(previousSid)})`);
  await js(`replaySnapshot(${JSON.stringify(previous)}); replaySnapshot(${JSON.stringify({ ...state, revision: state.revision - 1, goal: previous.goal })});`);
  await paint();
  const dims = await js(`(() => {
    const row = document.querySelector('[data-testid=goal-status]');
    const composer = document.querySelector('aside textarea').getBoundingClientRect();
    const messages = document.querySelector('aside .overflow-y-auto').getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, row: row.offsetHeight, label: row.textContent,
      messages: messages.height, composer: composer.bottom, scrollWidth: document.body.scrollWidth };
  })()`);
  assert.equal(dims.width, 320);
  assert.equal(dims.height, 600);
  assert.ok(dims.row > 0 && dims.row <= 48 && dims.messages > 0 && dims.composer <= 600 && dims.scrollWidth <= 320, JSON.stringify(dims));
  assert.match(dims.label, /Waiting for answer/);
  const click = async selector => { await js(`document.querySelector(${JSON.stringify(selector)}).click()`); await paint(); };
  await click('[aria-label="Goal details"]');
  assert.equal(await js("document.querySelector('#goal-details').innerText.includes('member_7')"), true);
  assert.equal(await js("!!document.querySelector('#goal-details textarea')"), true);
  assert.equal(await js("((e) => e.scrollHeight > e.clientHeight)(document.querySelector('#goal-details .overflow-y-auto'))"), true);
  await click('[aria-label="Close Goal details"]');
  await click('[title="Close sidebar"]');
  const debuggerClient = win.webContents.debugger;
  debuggerClient.attach();
  await debuggerClient.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await js("document.querySelector('[aria-label=\"Goal details\"]').focus()");
  const key = async (key, windowsVirtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) await debuggerClient.sendCommand('Input.dispatchKeyEvent', {
      type, key, code: key, windowsVirtualKeyCode, ...(type === 'keyDown' && key === 'Enter' ? { text: '\r' } : {}),
    });
    await paint();
  };
  await key('Enter', 13);
  assert.equal(await js("document.activeElement.getAttribute('aria-label')"), 'Close Goal details');
  await key('Escape', 27);
  assert.equal(await js("document.activeElement.getAttribute('aria-label')"), 'Goal details');
  await key('Enter', 13);
  await js("document.querySelector('#goal-details textarea').focus()");
  await debuggerClient.sendCommand('Input.insertText', { text: 'Check the invoices' });
  await paint();
  queue('aminDamon', { reply: done });
  await click('#goal-details form button');
  const until = Date.now() + 4000;
  while (Date.now() < until && !(await js(`damon.goal.get(${JSON.stringify(session.id)}).then(s => s.goal.status === 'done')`))) await paint();
  const answered = await js(`damon.goal.get(${JSON.stringify(session.id)})`);
  assert.equal(answered.goal.id, state.goal.id);
  assert.equal(answered.goal.status, 'done');
  assert.equal(answered.goal.pendingAnswer, '');
  assert.match(calls.at(-1).text, /Check the invoices/);
  assert.deepEqual((await js(`damon.goal.get(${JSON.stringify(previousSid)})`)).goal, previous.goal);
  debuggerClient.detach();
}

function seedCodexRollout(username, sessionId) {
  const Store = require('electron-store');
  const { userFileName } = require('../src/main/user-store');
  const now = new Date();
  const stamp = now.getTime().toString(16).padStart(12, '0');
  const threadId = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-000000000000`;
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0'));
  const dir = path.join(process.env.CODEX_HOME, 'sessions', ...date);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `rollout-test-${threadId}.jsonl`), JSON.stringify({
    type: 'turn_context', payload: { model: observedCodexModel.id },
  }));
  const store = new Store({ name: userFileName(username), cwd: path.join(userData, 'users') });
  store.set('agentResumeIds', { [`${sessionId}::aminDamon::codex`]: threadId });
}

async function checkModelPicker(js, sessionId) {
  const chip = `document.querySelector('[data-testid="amin-model-chip"]')`;
  const option = (label) => `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (await js(predicate)) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(`Timed out waiting for ${predicate}`);
  };

  await waitFor(`${chip}?.textContent.includes(${JSON.stringify(observedCodexModel.label)})`);
  assert.equal(await js(`Boolean(${option('GPT-6.2 Astra')})`), false);
  for (const [id, label] of [['gpt-6.2-astra', 'GPT-6.2 Astra'], ['gpt-6-astra', 'GPT-6 Astra']]) {
    await js(`${chip}.click()`);
    await waitFor(`Boolean(${option(label)})`);
    assert.equal(await js(`Boolean(${option(observedCodexModel.label)})`), true);
    await js(`${option(label)}.click()`);
    await waitFor(`!(${option(label)}) && ${chip}.textContent.includes(${JSON.stringify(label)})`);
    const models = await js(`damon.models.get(${JSON.stringify(sessionId)})`);
    assert.equal(models.amin.id, id);
    assert.equal(models.amin.actualModel, observedCodexModel.id);
    assert.equal(models.agents.aminDamon.label, observedCodexModel.label);
  }
}

app.on('browser-window-created', (_e, win) => {
  win.hide();
  const loadFile = win.loadFile.bind(win);
  win.loadFile = () => loadFile(path.join(profile, 'renderer', 'index.html'));
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') console.error('Renderer:', event.message);
  });
  win.webContents.once('did-finish-load', () => exercise(win).then(() => {
    console.log(phase === 'models' ? 'CODEX_MODEL_PICKER_PASSED' : 'GOAL_IPC_PASSED');
    app.exit(0);
  }, err => { console.error(err); app.exit(1); }));
});
require('../src/main/index');
