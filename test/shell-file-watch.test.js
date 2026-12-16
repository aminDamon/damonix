const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createShellWatch, canChangeFiles } = require('../src/main/shell-file-watch');
const { AgentManager } = require('../src/main/agent-manager');

const hasGit = spawnSync('git', ['--version']).status === 0;

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-shellwatch-'));
  const g = (...a) => spawnSync('git', a, { cwd: dir });
  g('init', '-q');
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'keep\n');
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'base\n');
  g('add', '.'); g('commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'base\nlocal\n'); // dirty before the turn: must not be reported unless changed again
  return dir;
}

test('canChangeFiles: write or shell tools, or all tools', () => {
  assert.strictEqual(canChangeFiles({ tools: null }), true);
  assert.strictEqual(canChangeFiles({ tools: ['Read', 'Bash'] }), true);
  assert.strictEqual(canChangeFiles({ tools: ['Read', 'Grep'] }), false);
});

test('shell watch reports files changed by commands, once, with a diff', { skip: !hasGit }, async () => {
  const dir = repo();
  try {
    const w = createShellWatch(dir);
    await w.ready;
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');         // modify tracked clean file
    fs.writeFileSync(path.join(dir, 'new.txt'), 'hello\n');           // create
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');           // denied: path only
    let list = await w.scan();
    const by = Object.fromEntries(list.map((c) => [c.path, c]));
    assert.deepStrictEqual(Object.keys(by).sort(), ['.env', 'a.txt', 'new.txt']);
    assert.strictEqual(by['a.txt'].kind, 'modify');
    assert.strictEqual(by['a.txt'].additions, 1);
    assert.strictEqual(by['a.txt'].deletions, 1);
    assert.match(by['a.txt'].diff, /\+TWO/);
    assert.strictEqual(by['new.txt'].kind, 'create');
    assert.strictEqual(by['.env'].denied, true);
    assert.strictEqual(by['.env'].diff, '');
    assert.deepStrictEqual(await w.scan(), []); // nothing new

    fs.writeFileSync(path.join(dir, 'dirty.txt'), 'base\nlocal\nmore\n'); // pre-dirty file changed again
    fs.unlinkSync(path.join(dir, 'b.txt'));
    list = await w.scan();
    const by2 = Object.fromEntries(list.map((c) => [c.path, c]));
    assert.deepStrictEqual(Object.keys(by2).sort(), ['b.txt', 'dirty.txt']);
    assert.strictEqual(by2['dirty.txt'].additions, 1);
    assert.strictEqual(by2['dirty.txt'].deletions, 0);
    assert.strictEqual(by2['b.txt'].kind, 'delete');

    fs.writeFileSync(path.join(dir, 'a.txt'), 'edited by tool\n');
    w.touch('a.txt'); // reported by the Edit tool already
    assert.deepStrictEqual(await w.scan(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no git repo -> scan is empty', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-shellwatch-nogit-'));
  try {
    const w = createShellWatch(dir);
    fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
    assert.deepStrictEqual(await w.scan(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AgentManager reports a Bash write of a founder employee after its tool_result', { skip: !hasGit }, async () => {
  const dir = repo();
  try {
    const m = new AgentManager({ claudeBin: 'claude' });
    const evs = [];
    m.on('fileChange', (e) => evs.push(e));
    const state = { runtime: 'claude', cwd: dir, profile: { tools: ['Read', 'Bash'] } };
    m._startShellWatch(state);
    await state.shellWatch.ready;
    const ctx = { sessionId: 'S', taskId: 'T', agent: 'emp-ops-1', cwd: dir, state };
    m._trackFileChanges({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: "sed -i 's/one/ONE/' a.txt" } }] } }, ctx);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'ONE\ntwo\n'); // what the command did
    m._trackFileChanges({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: '' }] } }, ctx);
    await state.shellWatch.scan(); // wait for the queued scan
    const ev = evs.findLast((e) => e.path === 'a.txt');
    assert.ok(ev, 'a.txt reported');
    assert.strictEqual(ev.agent, 'emp-ops-1');
    assert.strictEqual(ev.status, 'done');
    assert.match(ev.diff, /\+ONE/);
    // turn end: final scan catches a late write, then the watch is dropped
    fs.writeFileSync(path.join(dir, 'late.txt'), 'late\n');
    const watch = state.shellWatch;
    m._finishShellWatch(state, { sessionId: 'S', taskId: 'T', agent: 'emp-ops-1' });
    assert.strictEqual(state.shellWatch, null);
    await watch.scan();
    assert.ok(evs.some((e) => e.path === 'late.txt' && e.kind === 'create'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agents without a shell tool get no watch', () => {
  const m = new AgentManager({ claudeBin: 'claude' });
  const s = { runtime: 'claude', cwd: os.tmpdir(), profile: { tools: ['Read', 'Edit'] } };
  m._startShellWatch(s);
  assert.strictEqual(s.shellWatch, null);
  const c = { runtime: 'codex', cwd: os.tmpdir(), profile: { tools: null } };
  m._startShellWatch(c);
  assert.strictEqual(c.shellWatch, null);
});
