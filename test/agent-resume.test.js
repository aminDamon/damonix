// A dropped context must stay dropped: after a model switch or a reset the next spawn has no --resume.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AgentManager } = require('../src/main/agent-manager');

const OTHER_MODEL = 'claude-opus-5-5';
const SUMMARY = '## Goal\n' + 'SUMMARY-MARKER line\n'.repeat(30);
const OLD = 'OLD-HISTORY-MARKER';

/** A manager running a fake Claude CLI that records every spawn's argv and every message it receives. */
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-resume-'));
  const log = path.join(dir, 'calls.jsonl');
  const script = path.join(dir, 'fake-claude.js');
  fs.writeFileSync(script, [
    "const fs = require('fs');",
    `const log = (o) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, ...o }) + '\\n');`,
    'log({ args: process.argv.slice(2) });',
    "require('readline').createInterface({ input: process.stdin }).on('line', (line) => {",
    '  const msg = JSON.stringify(JSON.parse(line));',
    '  log({ msg });',
    "  console.log(JSON.stringify({ type: 'system', subtype: 'init', mcp_servers: [], session_id: 'conv-' + process.pid }));",
    `  const result = msg.includes('CONTEXT COMPRESSION') ? ${JSON.stringify(SUMMARY)} : 'ok';`,
    "  console.log(JSON.stringify({ type: 'result', result }));",
    '});',
  ].join('\n'));
  const saved = new Map();
  const m = new AgentManager({
    claudeBin: `"${process.execPath}" "${script}"`,
    getProvider: () => 'claude',
    getResumeId: (sid, key) => saved.get(`${sid}::${key}`),
    persistResumeId: (sid, key, id) => saved.set(`${sid}::${key}`, id),
    forgetResumeId: (sid, key) => saved.delete(`${sid}::${key}`),
  });
  m._waitForMcp = async () => [];
  m._newSession('s', dir);
  t.after(() => {
    m.stopAll();
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* still locked */ }
  });
  /** One entry per spawned process, in spawn order. */
  const spawns = () => {
    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return rows.filter((r) => r.args).map((r) => ({ pid: r.pid, args: r.args, msgs: rows.filter((x) => x.pid === r.pid && x.msg).map((x) => x.msg) }));
  };
  return { m, dir, saved, spawns, main: () => m.sessions.get('s').main };
}

const send = (m, text, model, taskId, guard) => m.sendToAgent('s', 'coding', text, 30000, taskId, model, undefined, guard);

function assertFresh(spawn, saved) {
  assert.ok(!spawn.args.includes('--resume'), `unexpected --resume in: ${spawn.args.join(' ')}`);
  assert.ok(!spawn.msgs.join('').includes(OLD), 'old history was sent to the new process');
  assert.equal(saved.get('s::coding'), `conv-${spawn.pid}`, 'the new conversation is the saved one');
}

test('control: after an app shutdown the same conversation is resumed', async (t) => {
  const { m, dir, saved, spawns } = setup(t);
  await send(m, OLD);
  const id = saved.get('s::coding');
  m.killSession('s');
  m._newSession('s', dir);
  await send(m, 'again');
  const args = spawns()[1].args;
  assert.equal(args[args.indexOf('--resume') + 1], id);
});

test('restart + an MCP server fails to connect: the retry still resumes the same conversation', async (t) => {
  const { m, dir, saved, spawns } = setup(t);
  await send(m, OLD);
  const id = saved.get('s::coding');
  m.killSession('s');
  m._newSession('s', dir);
  let calls = 0;
  m._waitForMcp = async () => (calls++ === 0 ? ['vps'] : []); // first resumed process: a server times out
  await send(m, 'again');
  const args = spawns().at(-1).args; // the retry process, after the failed one was stopped
  assert.equal(args[args.indexOf('--resume') + 1], id);
});

test('a resumed process stopped by the app before its first message keeps the saved id', async (t) => {
  const { m, dir, saved } = setup(t);
  await send(m, OLD);
  const id = saved.get('s::coding');
  m.killSession('s');
  m._newSession('s', dir);
  const s = m.sessions.get('s');
  const a = s.main.agents.coding = m._spawn('coding', dir, 's', s.main, true);
  const exited = new Promise((r) => a.proc.on('exit', r));
  m.stopAll(); // app closed while the agent was still connecting
  await exited;
  assert.equal(saved.get('s::coding'), id);
});

test('model switch: the new process has no --resume and gets only the summary', async (t) => {
  const { m, saved, spawns } = setup(t);
  await send(m, OLD);
  saved.set('s::coding::codex', 'old-thread');
  await send(m, 'next task', OTHER_MODEL);
  const [, next] = spawns();
  assertFresh(next, saved);
  assert.ok(next.msgs[0].includes('SUMMARY-MARKER') && next.msgs[0].includes('next task'));
  assert.equal(saved.has('s::coding::codex'), false);
});

test('swap log: only a real model/effort difference is counted, with from/to and outcome', async (t) => {
  const { m } = setup(t);
  const swaps = [];
  m.on('specSwap', (e) => swaps.push(e));
  await send(m, OLD);
  await send(m, 'same setting');
  assert.equal(swaps.length, 0);
  await send(m, 'other model', OTHER_MODEL);
  m.setEffortChoice('s', 'coding', 'max');
  await send(m, 'other effort', OTHER_MODEL);
  assert.equal(m.specSwapCount, 2);
  assert.deepEqual(swaps.map((s) => [s.agent, s.outcome]), [['coding', 'summarised'], ['coding', 'summarised']]);
  assert.equal(swaps[0].to.model, OTHER_MODEL);
  assert.notEqual(swaps[0].from.model, OTHER_MODEL);
  assert.equal(swaps[1].to.effort, 'max');
});

test('model switch before the first message: a resumed process is replaced without --resume', async (t) => {
  const { m, dir, saved, spawns, main } = setup(t);
  saved.set('s::coding', 'old-conversation');
  const slot = main();
  slot.agents.coding = m._spawn('coding', dir, 's', slot, true); // resumed, no message yet
  await send(m, 'next task', OTHER_MODEL);
  assertFresh(spawns().find((s) => s.msgs.length), saved); // the replaced process may die before logging anything
});

test('guarded model switch (no summary): the new process has no --resume', async (t) => {
  const { m, saved, spawns } = setup(t);
  await send(m, OLD);
  await send(m, 'next task', OTHER_MODEL, undefined, () => {});
  assertFresh(spawns()[1], saved);
});

/** Pretend the coding process reported real API sizes: `first` at its first call, `now` at its latest one. */
const sizes = (main, now, first = 25000) => Object.assign(main().agents.coding, { ctxTokens: now, firstCtx: first });

test('new task with a huge context: summarised (never a blind kill), the new process has no --resume', async (t) => {
  const { m, saved, spawns, main } = setup(t);
  await send(m, OLD);
  sizes(main, 90000);
  assert.equal(m.maybeResetForNewTask('s', 'coding'), true);
  await send(m, 'next task');
  const [old, next] = spawns();
  assert.ok(old.msgs.some((x) => x.includes('CONTEXT COMPRESSION')), 'the old process wrote a summary first');
  assertFresh(next, saved);
  assert.ok(next.msgs[0].includes('SUMMARY-MARKER'));
});

test('new task with a big context: the new process has no --resume and gets only the summary', async (t) => {
  const { m, saved, spawns, main } = setup(t);
  await send(m, OLD);
  sizes(main, 50000);
  assert.equal(m.maybeResetForNewTask('s', 'coding'), true);
  await send(m, 'next task');
  const [, next] = spawns();
  assertFresh(next, saved);
  assert.ok(next.msgs[0].includes('SUMMARY-MARKER'));
});

test('new task: no compression when the context is mostly the fixed system prompt/tools', async (t) => {
  const { m, spawns, main } = setup(t);
  await send(m, OLD);
  sizes(main, 50000, 42000); // only ~8k of conversation: a summary + cold start would cost more than it saves
  assert.equal(m.maybeResetForNewTask('s', 'coding'), false);
  await send(m, 'next task');
  assert.equal(spawns().length, 1);
});

test('new task: the default slot of ANOTHER running task is never touched', async (t) => {
  const { m, spawns, main } = setup(t);
  await send(m, OLD, undefined, 'task-1'); // task-1 owns the default slot
  sizes(main, 90000);
  assert.equal(m.maybeResetForNewTask('s', 'coding', 'task-2'), false);
  main().busy.add('coding'); // also: never while its own turn is queued/running
  assert.equal(m.maybeResetForNewTask('s', 'coding', 'task-1'), false);
  main().busy.delete('coding');
  assert.equal(m.maybeResetForNewTask('s', 'coding', 'task-1'), true);
  await send(m, 'next', undefined, 'task-1');
  assert.equal(spawns().length, 2);
});

test('new task: automatic compression switched off means no new-task compression either', async (t) => {
  const prev = process.env.DAMON_AUTO_COMPRESS_TOKENS;
  process.env.DAMON_AUTO_COMPRESS_TOKENS = '0';
  t.after(() => { if (prev === undefined) delete process.env.DAMON_AUTO_COMPRESS_TOKENS; else process.env.DAMON_AUTO_COMPRESS_TOKENS = prev; });
  const { m, main } = setup(t);
  await send(m, OLD);
  sizes(main, 90000);
  assert.equal(m.maybeResetForNewTask('s', 'coding'), false);
});

test('resumed conversation: the agent prompt is not prepended again', async (t) => {
  const { m, saved, spawns } = setup(t);
  saved.set('s::coding', 'old-conversation');
  await send(m, 'after restart');
  const [first] = spawns();
  assert.ok(first.args.includes('--resume'));
  assert.ok(!first.msgs[0].includes('\n\n---\n\n'), 'agent prompt was sent again into a resumed conversation');
});

test('compress context: the new process has no --resume and gets only the summary', async (t) => {
  const { m, saved, spawns } = setup(t);
  await send(m, OLD);
  const [result] = await m.compressContext('s', { minChars: 0, agents: ['coding'] });
  assert.equal(result.status, 'compressed');
  assert.equal(saved.has('s::coding'), false);
  await send(m, 'next task');
  const [, next] = spawns();
  assertFresh(next, saved);
  assert.ok(next.msgs[0].includes('SUMMARY-MARKER') && next.msgs[0].includes('next task'));
});

for (const [label, drop] of [['reset', (m) => m.resetAgent('s', 'coding')], ['disable', (m) => m.disableAgent('coding')], ['clear context', (m) => m.clearContext('s')]]) {
  test(`${label}: the new process has no --resume`, async (t) => {
    const { m, saved, spawns } = setup(t);
    await send(m, OLD);
    drop(m);
    await send(m, 'next task');
    assertFresh(spawns()[1], saved);
  });
}

test('a model switch in a parallel task slot keeps the main conversation id', async (t) => {
  const { m, saved } = setup(t);
  await send(m, 'main work', undefined, 'A');
  const id = saved.get('s::coding');
  await send(m, 'parallel work', undefined, 'B');
  await send(m, 'parallel again', OTHER_MODEL, 'B');
  assert.equal(saved.get('s::coding'), id);
});

/** A second manager on the same saved store and fake CLI: what the app has after a restart. */
function restart(t, dir, saved) {
  const m2 = new AgentManager({
    claudeBin: `"${process.execPath}" "${path.join(dir, 'fake-claude.js')}"`,
    getProvider: () => 'claude',
    getResumeId: (sid, key) => saved.get(`${sid}::${key}`),
    persistResumeId: (sid, key, id) => saved.set(`${sid}::${key}`, id),
    forgetResumeId: (sid, key) => saved.delete(`${sid}::${key}`),
  });
  m2._waitForMcp = async () => [];
  m2._newSession('s', dir);
  t.after(() => m2.stopAll());
  return m2;
}

test('compress, then an app restart before the next message: the summary is not lost', async (t) => {
  const { m, dir, saved, spawns } = setup(t);
  await send(m, OLD);
  const [r] = await m.compressContext('s', { minChars: 0, agents: ['coding'] });
  assert.equal(r.status, 'compressed');
  assert.ok(saved.get('s::coding::seed').includes('SUMMARY-MARKER'), 'summary saved next to the resume ids');
  m.stopAll(); // app closes: the in-memory seed is gone
  const m2 = restart(t, dir, saved);
  await send(m2, 'after restart');
  const next = spawns()[1];
  assertFresh(next, saved);
  assert.ok(next.msgs[0].includes('SUMMARY-MARKER'), 'the new process starts from the saved summary');
  assert.equal(saved.has('s::coding::seed'), false, 'dropped once the new conversation has an id');
});

test('reset drops a saved summary too', async (t) => {
  const { m, saved } = setup(t);
  await send(m, OLD);
  await m.compressContext('s', { minChars: 0, agents: ['coding'] });
  m.resetAgent('s', 'coding');
  await m.sessions.get('s').main.chains.coding;
  assert.equal(saved.has('s::coding::seed'), false);
});

test('project context note: whole once per process, then only what changed', async (t) => {
  const { m, spawns } = setup(t);
  const staff = Array.from({ length: 30 }, (_, i) => `- emp${i}: a fairly long role description for employee number ${i}`);
  const note = (idle) => ['[[COMPANY]', 'Staff:', '- dev: builds', ...staff, 'ATTENTION:', `- seo: idle for ${idle} tasks`, 'Cabinet:', '- plan [a1]'].join('\n');
  const say = (text, n) => m.sendToAgent('s', 'coding', text, 30000, undefined, undefined, undefined, undefined, { note: n });
  await say('q1', note(1));
  await say('q2', note(1));
  await say('q3', note(2));
  const msgs = spawns()[0].msgs.map((x) => JSON.parse(x).message.content).map((c) => (typeof c === 'string' ? c : c.map((b) => b.text).join('')));
  assert.ok(msgs[0].includes('- dev: builds') && msgs[0].includes('q1'));
  assert.ok(!msgs[1].includes('- dev: builds') && msgs[1].includes('unchanged') && msgs[1].includes('q2'));
  assert.ok(msgs[2].includes('- seo: idle for 2 tasks') && msgs[2].includes('- seo: idle for 1 tasks') && !msgs[2].includes('- dev: builds'));
  assert.ok(msgs[2].includes('In "ATTENTION:"'), 'a changed line keeps its section');
  m.resetAgent('s', 'coding'); // a new process has never seen the note
  await say('q4', note(2));
  const fresh = spawns()[1].msgs.map((x) => JSON.stringify(JSON.parse(x))).join('');
  assert.ok(fresh.includes('- dev: builds'));
});
