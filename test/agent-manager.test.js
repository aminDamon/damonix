const test = require('node:test');
const assert = require('node:assert');
const { AgentManager } = require('../src/main/agent-manager');
const codexRuntime = require('../src/main/providers/codex-runtime');

/** A manager whose processes are fakes: no Claude CLI is started. */
function makeManager() {
  const m = new AgentManager();
  const spawned = []; // { name, slot, state }
  const turns = []; // { state, msg, resolve }
  m._spawn = (name, cwd, sessionId, slot) => {
    const state = { name, alive: true, killed: false, pending: null, proc: { killed: false, kill() { this.killed = true; } } };
    spawned.push({ name, slot, state });
    return state;
  };
  m._waitForMcp = async () => [];
  m._turn = (a, agentName, msg) => new Promise((resolve, reject) => {
    const t = { state: a, msg, resolve, reject };
    a.pending = t;
    turns.push(t);
  });
  m._newSession('s', 'C:/proj');
  return { m, spawned, turns };
}
const tick = () => new Promise((r) => setImmediate(r));

test('Codex accepts both Astra IDs for aminDamon when model/list omits them', async (t) => {
  const m = new AgentManager({ getProvider: () => 'codex' });
  const astra = { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' };
  const gpt6Astra = { id: 'gpt-6-astra', label: 'GPT-6 Astra' };
  const accountDefault = { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', isDefault: true };
  t.mock.method(codexRuntime, 'listModels', async () => [accountDefault]);
  assert.deepEqual(await m.listCodexModels(), [accountDefault, astra, gpt6Astra]);
  for (const { id } of [astra, gpt6Astra]) {
    assert.equal(m.setModelChoice('s', 'aminDamon', id), true);
    assert.equal(m.getModelChoice('s', 'aminDamon'), id);
    assert.equal(m.effectiveModel('s', 'aminDamon'), id);
    assert.equal(await m.resolveRequestedModel(id), id);
  }
  assert.equal(await m.resolveRequestedModel('Astra'), astra.id);

  const discoveredAstra = { ...astra, isDefault: true };
  const discoveredGpt6Astra = { ...gpt6Astra, label: 'Discovered GPT-6 Astra' };
  codexRuntime.listModels.mock.mockImplementation(async () => [discoveredAstra, discoveredGpt6Astra]);
  m.codexModelCheckedAt = 0;
  assert.deepEqual(await m.listCodexModels(), [discoveredAstra, discoveredGpt6Astra]);
});

test('Claude model names as users write them resolve to catalog ids', async () => {
  const m = new AgentManager({ getProvider: () => 'claude' });
  for (const [name, id] of [
    ['opus 5.5', 'claude-opus-5-5'], ['Opus-5.5', 'claude-opus-5-5'], ['opus5.5', 'claude-opus-5-5'],
    ['Claude Opus 5.5', 'claude-opus-5-5'], ['claude-opus-5-5', 'claude-opus-5-5'], ['opus', 'claude-opus-5-5'],
    ['opus 5', 'claude-opus-5'], ['fable', 'claude-fable-5-2'], ['Fable 5.2', 'claude-fable-5-2'],
    ['sonnet', 'claude-sonnet-5-5'], ['haiku', 'claude-haiku-5-5'],
  ]) assert.equal(await m.resolveRequestedModel(name), id, name);
  for (const name of ['opus 9', '5', 'claude', 'unavailable']) assert.equal(await m.resolveRequestedModel(name), null, name);
});

test('an enabled provider model reaches the video runtime without changing the session model', async () => {
  const m = new AgentManager({ getProvider: () => 'openai-compatible', getEnabledModels: () => ['vendor/default', 'vendor/astra'] });
  m._newSession('s', 'C:/proj');
  m._turn = async (state) => state.profile.modelOverride || state.profile.model;
  const model = await m.resolveRequestedModel('Astra');
  assert.equal(model, 'vendor/astra');
  assert.equal(await m.resolveRequestedModel('unavailable'), null);
  assert.equal(await m.sendToAgent('s', 'video', 'make it', undefined, 'A', model), 'vendor/astra');
  assert.equal(m.effectiveModel('s', 'video'), 'vendor/default');
  await m.releaseTask('s', 'A');
  assert.equal(await m.sendToAgent('s', 'video', 'next video', undefined, 'B'), 'vendor/default');
});

test('no taskId: everything runs in the default slot and reuses one process per agent', async () => {
  const { m, spawned, turns } = makeManager();
  const p1 = m.sendToAgent('s', 'coding', 'one');
  await tick();
  turns[0].resolve('r1');
  assert.equal(await p1, 'r1');
  const p2 = m.sendToAgent('s', 'coding', 'two');
  await tick();
  turns[1].resolve('r2');
  await p2;
  assert.equal(spawned.length, 1);
  assert.equal(m.sessions.get('s').main.owner, null);
});

test('first task takes the default slot, a second concurrent task gets its own lazily created slot', async () => {
  const { m, spawned, turns } = makeManager();
  const a = m.sendToAgent('s', 'coding', 'task A', undefined, 'A');
  const b = m.sendToAgent('s', 'coding', 'task B', undefined, 'B');
  await tick();
  // Same agent name, two tasks: two separate processes, both turns in flight at the same time.
  assert.equal(spawned.length, 2);
  assert.notEqual(spawned[0].state, spawned[1].state);
  assert.equal(turns.length, 2);
  const s = m.sessions.get('s');
  assert.equal(s.main.owner, 'A');
  assert.ok(s.extra.has('B'));
  assert.strictEqual(spawned[0].slot, s.main);
  assert.strictEqual(spawned[1].slot, s.extra.get('B'));
  turns[1].resolve('from B');
  turns[0].resolve('from A');
  assert.equal(await a, 'from A');
  assert.equal(await b, 'from B');
});

test('messages to the same agent within one task are still serialised', async () => {
  const { m, turns } = makeManager();
  const p1 = m.sendToAgent('s', 'docs', 'first', undefined, 'A');
  const p2 = m.sendToAgent('s', 'docs', 'second', undefined, 'A');
  await tick();
  assert.equal(turns.length, 1);
  turns[0].resolve('x');
  await p1;
  await tick();
  assert.equal(turns.length, 2);
  turns[1].resolve('y');
  await p2;
});

test('releaseTask on an extra slot kills its processes and forgets the slot', async () => {
  const { m, spawned, turns } = makeManager();
  m.sendToAgent('s', 'coding', 'A', undefined, 'A');
  const b = m.sendToAgent('s', 'coding', 'B', undefined, 'B');
  await tick();
  turns[1].resolve('ok');
  await b;
  const extraProc = spawned[1].state.proc;
  m.releaseTask('s', 'B');
  assert.equal(extraProc.killed, true);
  assert.equal(m.sessions.get('s').extra.size, 0);
  assert.equal(spawned[0].state.proc.killed, false, 'task A\'s process is untouched');
});

test('releaseTask on the default slot keeps the agents (context) and frees the slot for the next task', async () => {
  const { m, spawned, turns } = makeManager();
  const a = m.sendToAgent('s', 'coding', 'A', undefined, 'A');
  await tick();
  turns[0].resolve('ok');
  await a;
  m.releaseTask('s', 'A');
  assert.equal(m.sessions.get('s').main.owner, null);
  assert.equal(spawned[0].state.proc.killed, false);
  const c = m.sendToAgent('s', 'coding', 'C', undefined, 'C');
  await tick();
  turns[1].resolve('ok');
  await c;
  assert.equal(spawned.length, 1, 'task C reused the default slot\'s warm process');
  assert.equal(m.sessions.get('s').main.owner, 'C');
});

test('abortAgent targets only the given task\'s agent', async () => {
  const { m, spawned, turns } = makeManager();
  const a = m.sendToAgent('s', 'coding', 'A', undefined, 'A');
  const b = m.sendToAgent('s', 'coding', 'B', undefined, 'B');
  await tick();
  assert.equal(m.abortAgent('s', 'coding', 'B'), true);
  assert.equal(spawned[1].state.alive, false);
  assert.equal(spawned[0].state.alive, true);
  assert.equal(m.abortAgent('s', 'coding', 'unknown-task'), false);
  turns[1].reject(Object.assign(new Error('cancelled'), { code: 'AGENT_CANCELLED' }));
  await assert.rejects(b, (e) => e.code === 'AGENT_CANCELLED');
  turns[0].resolve('fine');
  assert.equal(await a, 'fine');
});

test('clearContext and killSession tear down every slot', async () => {
  const { m, spawned, turns } = makeManager();
  m.sendToAgent('s', 'coding', 'A', undefined, 'A');
  m.sendToAgent('s', 'coding', 'B', undefined, 'B');
  await tick();
  m.clearContext('s');
  assert.ok(spawned.every((x) => x.state.proc.killed));
  assert.deepEqual(m.sessions.get('s').main.agents, {});
  assert.deepEqual([...m.sessions.get('s').extra.values()].map((x) => x.agents), [{}]);
  m.killSession('s');
  assert.equal(m.hasSession('s'), false);
  turns.forEach((t) => t.resolve(''));
});

// ── compressContext ──────────────────────────────────────────────────────────
const BIG = 'x'.repeat(20000);
const SUMMARY = '## Goal\n' + 'summary line\n'.repeat(30);

/** Warm up a 'coding' process in the default slot and mark it as having a large context. */
async function warm(m, turns) {
  const p = m.sendToAgent('s', 'coding', 'work');
  await tick();
  turns[0].resolve('ok');
  await p;
  m.sessions.get('s').main.agents.coding.chars = BIG.length;
}

test('compressContext replaces the process and seeds the next message with the summary', async () => {
  const { m, spawned, turns } = makeManager();
  await warm(m, turns);
  const c = m.compressContext('s');
  await tick();
  assert.equal(turns.length, 2, 'a summary turn was sent to the existing process');
  turns[1].resolve(SUMMARY);
  const res = await c;
  assert.equal(res.length, 1);
  assert.equal(res[0].status, 'compressed');
  assert.ok(res[0].after < res[0].before);
  assert.equal(spawned[0].state.proc.killed, true, 'old process killed');
  const next = m.sendToAgent('s', 'coding', 'continue please');
  await tick();
  assert.equal(spawned.length, 2, 'fresh process');
  assert.ok(turns[2].msg.includes('summary line') && turns[2].msg.endsWith('continue please'));
  turns[2].resolve('ok');
  await next;
  // the seed is used once
  const again = m.sendToAgent('s', 'coding', 'more');
  await tick();
  assert.equal(turns[3].msg, 'more');
  turns[3].resolve('ok');
  await again;
});

test('compressContext waits for the in-flight turn and runs before messages queued later', async () => {
  const { m, turns } = makeManager();
  await warm(m, turns);
  const inflight = m.sendToAgent('s', 'coding', 'long task');
  await tick();
  const c = m.compressContext('s');
  const later = m.sendToAgent('s', 'coding', 'after');
  await tick();
  assert.equal(turns.length, 2, 'only the in-flight turn is running, no summary yet');
  turns[1].resolve('done');
  await inflight;
  await tick();
  assert.equal(turns.length, 3);
  assert.ok(turns[2].msg.includes('CONTEXT COMPRESSION'));
  turns[2].resolve(SUMMARY);
  await c;
  await tick();
  assert.ok(turns[3].msg.includes('summary line') && turns[3].msg.endsWith('after'));
  turns[3].resolve('ok');
  await later;
});

test('compressContext keeps the old process when the summary fails or is tiny; small contexts are skipped', async () => {
  const { m, spawned, turns } = makeManager();
  await warm(m, turns);
  let c = m.compressContext('s');
  await tick();
  turns[1].resolve('too short');
  let res = await c;
  assert.equal(res[0].status, 'failed');
  assert.equal(spawned[0].state.proc.killed, false);
  assert.equal(spawned[0].state.alive, true);
  c = m.compressContext('s');
  await tick();
  turns[2].reject(new Error('boom'));
  res = await c;
  assert.equal(res[0].status, 'failed');
  assert.equal(m.sessions.get('s').main.seeds.coding, undefined);
  m.sessions.get('s').main.agents.coding.chars = 100;
  res = await m.compressContext('s');
  assert.equal(res[0].status, 'skipped');
  assert.equal(turns.length, 3, 'no summary turn for a small context');
});

test('clearContext drops pending seeds', async () => {
  const { m, turns } = makeManager();
  await warm(m, turns);
  const c = m.compressContext('s');
  await tick();
  turns[1].resolve(SUMMARY);
  await c;
  assert.ok(m.sessions.get('s').main.seeds.coding);
  m.clearContext('s');
  assert.deepEqual(m.sessions.get('s').main.seeds, {});
});

test('disableAgent kills the agent in every slot of every session and drops its seed', async () => {
  const { m, spawned, turns } = makeManager();
  m._newSession('t', 'C:/proj2');
  const a = m.sendToAgent('s', 'coding', 'A', undefined, 'A');
  const b = m.sendToAgent('s', 'coding', 'B', undefined, 'B');
  const c = m.sendToAgent('t', 'coding', 'C');
  const d = m.sendToAgent('s', 'docs', 'D', undefined, 'A');
  await tick();
  turns.forEach((t) => t.resolve('ok'));
  await Promise.all([a, b, c, d]);
  const s = m.sessions.get('s');
  s.main.seeds.coding = 'old summary';
  s.extra.get('B').seeds.coding = 'old summary';
  m.disableAgent('coding');
  await tick();
  const codings = spawned.filter((x) => x.name === 'coding');
  assert.equal(codings.length, 3);
  assert.ok(codings.every((x) => x.state.killed === true && x.state.alive === false && x.state.proc.killed === true));
  for (const slot of [s.main, s.extra.get('B'), m.sessions.get('t').main]) {
    assert.equal(slot.agents.coding, undefined);
    assert.equal(slot.seeds.coding, undefined);
  }
  const docs = spawned.find((x) => x.name === 'docs');
  assert.equal(docs.state.killed, false); // other agents untouched
  assert.ok(s.main.agents.docs);
});

test('disableAgent waits for the in-flight turn before killing, and queued messages stay behind it', async () => {
  const { m, spawned, turns } = makeManager();
  const p = m.sendToAgent('s', 'coding', 'working', undefined, 'A');
  await tick();
  m.disableAgent('coding');
  await tick();
  const st = spawned[0].state;
  assert.equal(st.killed, false); // turn still running
  assert.ok(m.sessions.get('s').main.agents.coding);
  const queued = m.sendToAgent('s', 'coding', 'later', undefined, 'A');
  await tick();
  assert.equal(turns.length, 1); // the later message did not start yet
  turns[0].resolve('finished');
  assert.equal(await p, 'finished'); // in-flight turn still delivers its result
  await tick();
  assert.equal(st.killed, true);
  assert.notStrictEqual(m.sessions.get('s').main.agents.coding, st); // old process gone (replaced lazily by the queued message)
  // the queued message ran after the kill chain step, on a fresh process
  assert.equal(spawned.filter((x) => x.name === 'coding').length, 2);
  turns[1].resolve('fresh');
  assert.equal(await queued, 'fresh');
});

test('listProcesses: live agent roots across slots, skips killed/dead/pid-less', async () => {
  const { m } = makeManager();
  const s = m.sessions.get('s');
  s.main.owner = 't1';
  s.main.agents.coding = { runtime: 'claude', alive: true, killed: false, proc: { pid: 100, exitCode: null }, spawnedAt: 1 };
  s.main.agents.flow = { alive: true, killed: true, proc: { pid: 101 } };
  s.main.agents.docs = { alive: true, killed: false, proc: { exitCode: 0, pid: 102 } };
  s.main.agents.seo = { alive: true, killed: false, proc: null };
  const extra = m._makeSlot('t2');
  extra.agents.coding = { runtime: 'codex', alive: true, killed: false, proc: { pid: 200, exitCode: null } };
  s.extra.set('t2', extra);
  const list = m.listProcesses();
  assert.deepStrictEqual(list.map((p) => [p.agent, p.pid, p.taskId, p.extra]), [['coding', 100, 't1', false], ['coding', 200, 't2', true]]);
  assert.strictEqual(list[1].runtime, 'codex');
  assert.strictEqual(list[0].sessionId, 's');
});

test('model choice is per chat+agent, provider-scoped and validated', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  let prov = 'claude';
  const m = new AgentManager({ getProvider: () => prov });
  assert.equal(m.getModelChoice('s1', 'coding'), undefined);
  assert.equal(m.setModelChoice('s1', 'coding', 'gpt-5'), false); // not a Claude model
  assert.equal(m.setModelChoice('s1', 'coding', 'claude-opus-5-5'), true);
  assert.equal(m.effectiveModel('s1', 'coding'), 'claude-opus-5-5');
  assert.equal(m.getModelChoice('s2', 'coding'), undefined);
  m.setModelChoice('s1', 'docs', null); // skipped -> profile default
  assert.equal(m.getModelChoice('s1', 'docs'), null);
  assert.equal(m.effectiveModel('s1', 'docs'), 'claude-haiku-5-5');
  prov = 'codex'; // choice made for Claude is ignored under Codex
  assert.equal(m.getModelChoice('s1', 'coding'), undefined);
  assert.equal(m.setModelChoice('s1', 'coding', 'gpt-5-codex'), false);
  assert.equal(m.effectiveModel('s1', 'coding'), null);
});

test('effectiveModel on an API-key provider falls back to the first ENABLED catalog model, not the hardcoded Claude profile id', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  let enabled = [];
  const m = new AgentManager({ getProvider: () => 'openai-compatible', getEnabledModels: () => enabled });
  // Nothing enabled yet: falls back to the profile's Claude id (pre-existing behavior for an unconfigured provider).
  assert.equal(m.effectiveModel('s1', 'coding'), 'claude-sonnet-5-5');
  // Once the user enables OpenRouter models in Settings, those are used instead - never the Claude id, which
  // OpenRouter would otherwise receive literally as the model id (the bug this test guards against).
  enabled = ['openai/gpt-5', 'anthropic/claude-sonnet-5-5'];
  assert.equal(m.effectiveModel('s1', 'coding'), 'openai/gpt-5');
  assert.equal(m.effectiveModel('s1', 'aminDamon'), 'openai/gpt-5');
  // An explicit per-chat choice still wins over the enabled-catalog fallback.
  assert.equal(m.setModelChoice('s1', 'coding', 'deepseek/deepseek-v3.2'), true);
  assert.equal(m.effectiveModel('s1', 'coding'), 'deepseek/deepseek-v3.2');
});

test('effort choice is per chat+agent, provider-scoped and validated', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  let prov = 'claude';
  const m = new AgentManager({ getProvider: () => prov });
  assert.equal(m.getEffortChoice('s1', 'coding'), undefined);
  assert.equal(m.setEffortChoice('s1', 'coding', 'ultra'), false); // not a valid level
  assert.equal(m.setEffortChoice('s1', 'coding', 'xhigh'), true); // claude allows xhigh
  assert.equal(m.effectiveEffort('s1', 'coding'), 'xhigh');
  assert.equal(m.getEffortChoice('s2', 'coding'), undefined);
  m.setEffortChoice('s1', 'docs', null); // skipped -> profile default (docs has none)
  assert.equal(m.getEffortChoice('s1', 'docs'), null);
  assert.equal(m.effectiveEffort('s1', 'docs'), null);
  assert.equal(m.effectiveEffort('s1', 'flow'), 'medium'); // flow's own profile default, no choice made
  prov = 'codex'; // choice made for Claude is ignored under Codex
  assert.equal(m.getEffortChoice('s1', 'coding'), undefined);
  assert.equal(m.setEffortChoice('s1', 'coding', 'xhigh'), false); // codex only has low/medium/high
  assert.equal(m.setEffortChoice('s1', 'coding', 'high'), true);
  assert.equal(m.effectiveEffort('s1', 'coding'), 'high');
});

test('browser choice: Chrome is attached to an on-demand agent only after a task of that chat needed it', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  const m = new AgentManager({ getProvider: () => 'claude' });
  assert.equal(m.effectiveChrome('s1', 'analyze'), false);
  assert.equal(m.effectiveChrome('s1', 'testing'), false); // Playwright MCP instead of Chrome
  assert.equal(m.effectiveChrome('s1', 'coding'), false);
  assert.equal(m.setBrowserChoice('s1', 'coding', true), false); // not an on-demand agent
  assert.equal(m.effectiveChrome('s1', 'coding'), false);
  assert.equal(m.setBrowserChoice('s1', 'analyze', true), true);
  assert.equal(m.effectiveChrome('s1', 'analyze'), true);
  assert.equal(m.effectiveChrome('s2', 'analyze'), false); // per chat
  m.setBrowserChoice('s1', 'analyze', false); // sticky for the chat
  assert.equal(m.effectiveChrome('s1', 'analyze'), true);
});

// ── automatic compression ────────────────────────────────────────────────────
test('auto-compress: crossing the token threshold queues a compression ahead of the next message', async () => {
  const { m, spawned, turns } = makeManager();
  const events = [];
  m.on('autoCompress', (e) => events.push(e));
  const p = m.sendToAgent('s', 'coding', 'work');
  await tick();
  spawned[0].state.ctxTokens = 130000; // reported by the API during the turn
  turns[0].resolve('ok');
  await p;
  const next = m.sendToAgent('s', 'coding', 'continue');
  await tick();
  assert.equal(turns.length, 2);
  assert.ok(turns[1].msg.includes('CONTEXT COMPRESSION'), 'summary turn runs before the next message');
  turns[1].resolve(SUMMARY);
  await tick(); await tick();
  assert.equal(spawned[0].state.proc.killed, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'compressed');
  assert.equal(events[0].tokens, 130000);
  assert.ok(turns[2].msg.includes('summary line') && turns[2].msg.endsWith('continue'));
  // The fresh process is still above the threshold after its first turn: that is its baseline, no loop.
  spawned[1].state.ctxTokens = 125000;
  turns[2].resolve('ok');
  await next;
  await tick();
  assert.equal(turns.length, 3, 'no immediate re-compression');
  const more = m.sendToAgent('s', 'coding', 'more');
  await tick();
  spawned[1].state.ctxTokens = 150000; // grew 25k over the baseline
  turns[3].resolve('ok');
  await more;
  await tick();
  assert.ok(turns[4] && turns[4].msg.includes('CONTEXT COMPRESSION'));
  turns[4].resolve(SUMMARY);
});

test('auto-compress: below threshold, disabled, extra slots and failed attempts do not (re)trigger', async () => {
  const { m, spawned, turns } = makeManager();
  const send = async (msg, tokens, taskId) => {
    const p = m.sendToAgent('s', 'coding', msg, undefined, taskId);
    await tick();
    const t = turns[turns.length - 1];
    t.state.ctxTokens = tokens;
    t.resolve('ok');
    await p;
    await tick();
  };
  await send('a', 70000);
  assert.equal(turns.length, 1, 'below the default threshold (coding uses the lower 75k heavy-agent default)');
  m.autoCompressTokens = 0;
  m.autoCompressTokensExplicit = true;
  await send('b', 190000);
  assert.equal(turns.length, 2, 'disabled');
  m.autoCompressTokens = 120000;
  m.autoCompressTokensExplicit = true; // simulate the user explicitly configuring a global threshold
  // extra slot (second concurrent task) is never auto-compressed
  const hold = m.sendToAgent('s', 'docs', 'hold', undefined, 'A');
  await tick();
  await send('c', 190000, 'B');
  assert.equal(turns.filter((t) => t.msg.includes('CONTEXT COMPRESSION')).length, 0);
  turns.find((t) => t.msg === 'hold').resolve('ok');
  await hold;
  m.releaseTask('s', 'A'); m.releaseTask('s', 'B');
  // failed summary: old process kept, retried only after further growth
  const n = turns.length;
  await send('d', 190000);
  assert.ok(turns[n + 1].msg.includes('CONTEXT COMPRESSION'));
  turns[n + 1].resolve('tiny');
  await tick(); await tick();
  assert.equal(spawned[0].state.alive, true);
  await send('e', 195000);
  assert.equal(turns.length, n + 3, 'no retry after only 5k growth');
  await send('f', 215000);
  assert.ok(turns[n + 4].msg.includes('CONTEXT COMPRESSION'), 'retried after 20k growth');
  turns[n + 4].resolve(SUMMARY);
});

test('auto-compress threshold: env overrides, 0 turns it off, tiny values are clamped', () => {
  const m = new AgentManager({ autoCompressTokens: 80000 });
  assert.equal(m.autoCompressThreshold('coding'), 80000);
  process.env.DAMON_AUTO_COMPRESS_TOKENS = '500';
  process.env.DAMON_AUTO_COMPRESS_TOKENS_DOCS = '0';
  try {
    assert.equal(m.autoCompressThreshold('coding'), 20000);
    assert.equal(m.autoCompressThreshold('docs'), 0);
  } finally {
    delete process.env.DAMON_AUTO_COMPRESS_TOKENS;
    delete process.env.DAMON_AUTO_COMPRESS_TOKENS_DOCS;
  }
  // invalid value is treated as unset: falls back to the built-in default, so coding keeps its own lower heavy-agent default.
  assert.equal(new AgentManager({ autoCompressTokens: 'x' }).autoCompressThreshold('coding'), 75000);
});

test('resetAgent drops only that agent in the task slot, after its in-flight turn; next message spawns fresh', async () => {
  const { m, spawned, turns } = makeManager();
  const p1 = m.sendToAgent('s', 'reviewer', 'review 1');
  const c1 = m.sendToAgent('s', 'coding', 'code');
  await tick();
  assert.equal(m.resetAgent('s', 'reviewer'), true); // queued behind the running turn
  const p2 = m.sendToAgent('s', 'reviewer', 'review 2');
  await tick();
  const first = spawned.find((x) => x.name === 'reviewer').state;
  assert.equal(first.proc.killed, false, 'a turn in flight is not killed');
  turns.forEach((t) => t.resolve('ok'));
  await Promise.all([p1, c1]);
  await tick();
  assert.equal(first.proc.killed, true);
  turns.filter((t) => t.msg === 'review 2').forEach((t) => t.resolve('ok2'));
  assert.equal(await p2, 'ok2');
  assert.equal(spawned.filter((x) => x.name === 'reviewer').length, 2);
  assert.equal(spawned.filter((x) => x.name === 'coding').length, 1);
  assert.equal(spawned.find((x) => x.name === 'coding').state.proc.killed, false);
  assert.equal(m.resetAgent('nope', 'reviewer'), false);
});

test('MCP wait: a pending damon_playwright server holds the first message even when it never connected before', async () => {
  const { AgentManager, PLAYWRIGHT_MCP_KEY } = require('../src/main/agent-manager');
  const m = new AgentManager({ getProvider: () => 'claude' });
  m.knownGood = new Set(['some-other-server']); // Playwright has never been seen connected
  m._markGood = () => {}; // do not touch the persisted list
  const mk = (extra) => ({ needsMcp: true, mcpReady: false, alive: true, spawnedAt: Date.now(), ...extra });
  const polls = (seq) => { let i = 0; m._mcpStatus = async () => seq[Math.min(i++, seq.length - 1)]; return () => i; };

  let count = polls([[{ name: PLAYWRIGHT_MCP_KEY, status: 'pending' }], [{ name: PLAYWRIGHT_MCP_KEY, status: 'connected' }]]);
  const a = mk({ wantsPlaywright: true });
  assert.deepEqual(await m._waitForMcp(a, 's', 'testing'), []);
  assert.equal(count(), 2); // polled again instead of going ahead without the tools
  assert.equal(a.mcpReady, true);

  // an agent that does not rely on it is not held by a pending unknown server
  count = polls([[{ name: PLAYWRIGHT_MCP_KEY, status: 'pending' }]]);
  assert.deepEqual(await m._waitForMcp(mk({ wantsPlaywright: false }), 's', 'coding'), []);
  assert.equal(count(), 1);

  // failed (e.g. npx could not start it): reported so _deliver restarts the agent
  polls([[{ name: PLAYWRIGHT_MCP_KEY, status: 'failed' }]]);
  assert.deepEqual(await m._waitForMcp(mk({ wantsPlaywright: true }), 's', 'testing'), [PLAYWRIGHT_MCP_KEY]);
});

test('turnCostOf: claude total_cost_usd is a per-process running total, other runtimes report the turn itself', () => {
  const { turnCostOf } = require('../src/main/agent-manager');
  const proc1 = {};
  assert.strictEqual(turnCostOf(proc1, 'claude', 0.5), 0.5);
  assert.ok(Math.abs(turnCostOf(proc1, 'claude', 0.7) - 0.2) < 1e-9);
  // CLI restart (resetAgent / compress): a NEW process state starts from 0, even when its total is already above the old one.
  const proc2 = {};
  assert.ok(Math.abs(turnCostOf(proc2, 'claude', 0.9) - 0.9) < 1e-9);
  // a lower value on the same state still means the counter restarted
  assert.ok(Math.abs(turnCostOf(proc2, 'claude', 0.1) - 0.1) < 1e-9);
  assert.strictEqual(turnCostOf({}, 'anthropic', 0.3), 0.3);
  assert.strictEqual(turnCostOf({}, 'anthropic', 0.3), 0.3);
  assert.strictEqual(turnCostOf({}, 'codex', 0), 0);
});

test('figma choice: the Figma MCP is attached to an on-demand agent only after a task of that chat needed it', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  const m = new AgentManager({ getProvider: () => 'claude' });
  assert.equal(m.effectiveFigma('s1', 'coding'), false);
  assert.equal(m.setFigmaChoice('s1', 'github', true), false); // not an on-demand agent
  assert.equal(m.effectiveFigma('s1', 'github'), false);
  assert.equal(m.setFigmaChoice('s1', 'coding', true), true);
  assert.equal(m.effectiveFigma('s1', 'coding'), true);
  assert.equal(m.effectiveFigma('s2', 'coding'), false); // per chat
  m.setFigmaChoice('s1', 'coding', false); // sticky for the chat
  assert.equal(m.effectiveFigma('s1', 'coding'), true);
});

test('figma deny list: other connectors are denied, Figma itself never; servers agents keep known-good servers', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  const m = new AgentManager({ getProvider: () => 'claude' });
  const none = m._figmaDenyList({ mcp: 'none', figma: true }, __dirname);
  assert.ok(none.includes('mcp__claude_ai_Claude_Docs'));
  assert.ok(!none.some((r) => /figma/i.test(r)));
  m.knownGood = new Set(['vps2']);
  const servers = m._figmaDenyList({ mcp: 'servers', figma: true }, __dirname);
  assert.ok(servers.includes('mcp__claude_ai_Claude_Docs'));
  // an artifacts-only process (non-strict too) denies Figma, never claude-artifacts
  const art = m._figmaDenyList({ mcp: 'none', figma: false, artifacts: true }, __dirname);
  assert.ok(art.includes('mcp__claude_ai_Figma'));
  assert.ok(!art.some((r) => /artifacts/i.test(r)));
});

test('browser choice: a Founder employee gets Chrome only by the explicit flag, per chat, and it sticks', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  const m = new AgentManager({ getProvider: () => 'claude' });
  const defs = { ops: { id: 'ops', role: 'Ops', tools: ['Read'], founder: true } };
  m.registry.dynamicDef = (sid, agent) => defs[agent] || null;
  assert.equal(m.effectiveChrome('s1', 'ops'), false); // off until granted
  assert.equal(m.setBrowserChoice('s1', 'ops', true), false); // a task text alone never grants it
  assert.equal(m.effectiveChrome('s1', 'ops'), false);
  assert.equal(m.setBrowserChoice('s1', 'ops', true, true), true);
  assert.equal(m.effectiveChrome('s1', 'ops'), true);
  assert.equal(m.founderChrome('s1', 'ops'), true);
  assert.equal(m.founderChrome('s1', 'analyze'), false); // built-in agents have their own prompt rules
  assert.equal(m.effectiveChrome('s2', 'ops'), false); // per chat
  m.setBrowserChoice('s1', 'ops', false, true); // sticky for the chat
  assert.equal(m.effectiveChrome('s1', 'ops'), true);
});

test('artifacts choice: only Founder employees are on-demand; aminDamon grants it per chat and it sticks', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  const m = new AgentManager({ getProvider: () => 'claude' });
  const defs = { designer: { id: 'designer', role: 'Designer', tools: ['Read', 'Write'], founder: true } };
  m.registry.dynamicDef = (sid, agent) => defs[agent] || null;
  assert.equal(m.setArtifactsChoice('s1', 'coding', true), false); // built-in agent: never
  assert.equal(m.effectiveArtifacts('s1', 'coding'), false);
  assert.equal(m.effectiveArtifacts('s1', 'designer'), false); // off until granted
  assert.equal(m.setArtifactsChoice('s1', 'designer', true), true);
  assert.equal(m.effectiveArtifacts('s1', 'designer'), true);
  assert.equal(m.effectiveArtifacts('s2', 'designer'), false); // per chat
  m.setArtifactsChoice('s1', 'designer', false); // sticky for the chat
  assert.equal(m.effectiveArtifacts('s1', 'designer'), true);
  process.env.DAMON_ARTIFACTS = '0';
  try { assert.equal(m.setArtifactsChoice('s1', 'designer', true), false); assert.equal(m.effectiveArtifacts('s1', 'designer'), false); }
  finally { delete process.env.DAMON_ARTIFACTS; }
});
