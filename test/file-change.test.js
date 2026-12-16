const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { AgentManager } = require('../src/main/agent-manager');
const { extractFileChange, extractToolResults, FileChangeTracker, MAX_DIFF_CHARS } = require('../src/main/file-change');

const root = path.resolve(process.cwd());
const tu = (name, input, id = 't1') => ({ type: 'tool_use', id, name, input });
const ctx = { sessionId: 'S', taskId: 'T', agent: 'coding' };

test('Write -> create with additions, path relative to project', () => {
  const c = extractFileChange(tu('Write', { file_path: path.join(root, 'src', 'a.js'), content: 'a\nb\nc' }), root);
  assert.strictEqual(c.kind, 'create');
  assert.strictEqual(c.path, 'src/a.js');
  assert.strictEqual(c.additions, 3);
  assert.strictEqual(c.deletions, 0);
  assert.match(c.diff, /^@@ .*@@\n\+a\n\+b\n\+c$/);
});

test('Edit / MultiEdit / NotebookEdit counts', () => {
  const e = extractFileChange(tu('Edit', { file_path: 'x.js', old_string: 'a\nb', new_string: 'c' }), root);
  assert.deepStrictEqual([e.kind, e.additions, e.deletions], ['modify', 1, 2]);
  const m = extractFileChange(tu('MultiEdit', { file_path: 'x.js', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd\ne' }] }), root);
  assert.deepStrictEqual([m.additions, m.deletions], [3, 2]);
  const n = extractFileChange(tu('NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'print(1)', edit_mode: 'replace' }), root);
  assert.strictEqual(n.additions, 1);
  assert.strictEqual(n.path, 'n.ipynb');
});

test('non-write tools, missing path and paths outside the project are ignored', () => {
  assert.strictEqual(extractFileChange(tu('Read', { file_path: 'a.js' }), root), null);
  assert.strictEqual(extractFileChange(tu('Write', { content: 'x' }), root), null);
  assert.strictEqual(extractFileChange(tu('Write', { file_path: path.join(root, '..', 'evil.js'), content: 'x' }), root), null);
  assert.strictEqual(extractFileChange(tu('Write', { file_path: 'a.js', content: 'x' }), ''), null);
});

test('deny-listed files keep the path but never expose a diff', () => {
  for (const p of ['.env', 'config/.env.local', 'keys/server.pem', '.git/config']) {
    const c = extractFileChange(tu('Write', { file_path: p, content: 'SECRET=1' }), root);
    assert.strictEqual(c.denied, true, p);
    assert.strictEqual(c.diff, '');
    assert.strictEqual(c.additions, 0);
  }
});

test('huge diffs are capped and flagged truncated', () => {
  const big = 'x'.repeat(100).concat('\n').repeat(2000);
  const c = extractFileChange(tu('Write', { file_path: 'big.txt', content: big }), root);
  assert.strictEqual(c.truncated, true);
  assert.ok(c.diff.length <= MAX_DIFF_CHARS);
  assert.strictEqual(c.additions, 2001 - 0 - (big.endsWith('\n') ? 0 : 1)); // counts stay exact
});

test('tracker merges edits of one file in a task; pending until tool_result; failures are dropped', () => {
  const evs = [];
  const t = new FileChangeTracker((e) => evs.push(e));
  t.add(ctx, extractFileChange(tu('Edit', { file_path: 'a.js', old_string: 'a', new_string: 'b' }, 'e1'), root));
  assert.strictEqual(evs.at(-1).status, 'pending');
  t.add(ctx, extractFileChange(tu('Edit', { file_path: 'a.js', old_string: 'c', new_string: 'd' }, 'e2'), root));
  assert.strictEqual(evs.at(-1).edits, 2);
  assert.strictEqual(evs.at(-1).additions, 2);
  t.resolve([{ toolUseId: 'e1', isError: false, text: '' }], 'coding');
  assert.strictEqual(evs.at(-1).status, 'pending'); // e2 still open
  t.resolve([{ toolUseId: 'e2', isError: true, text: 'no match' }], 'coding');
  const last = evs.at(-1);
  assert.strictEqual(last.status, 'done');
  assert.strictEqual(last.edits, 1);
  assert.strictEqual(last.additions, 1);
  // another task keeps its own record
  t.add({ ...ctx, taskId: 'T2' }, extractFileChange(tu('Edit', { file_path: 'a.js', old_string: 'a', new_string: 'b' }, 'e3'), root));
  assert.strictEqual(evs.at(-1).taskId, 'T2');
  assert.strictEqual(evs.at(-1).edits, 1);
});

test('all edits failed -> status failed; Write result text decides create vs update', () => {
  const evs = [];
  const t = new FileChangeTracker((e) => evs.push(e));
  t.add(ctx, extractFileChange(tu('Edit', { file_path: 'f.js', old_string: 'a', new_string: 'b' }, 'f1'), root));
  t.resolve([{ toolUseId: 'f1', isError: true, text: '' }], 'coding');
  assert.strictEqual(evs.at(-1).status, 'failed');
  assert.strictEqual(evs.at(-1).additions, 0);
  t.add(ctx, extractFileChange(tu('Write', { file_path: 'w.js', content: 'x' }, 'w1'), root));
  t.resolve([{ toolUseId: 'w1', isError: false, text: 'The file w.js has been updated successfully' }], 'coding');
  assert.strictEqual(evs.at(-1).kind, 'modify');
});

test('extractToolResults reads user lines', () => {
  const r = extractToolResults({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: [{ type: 'text', text: 'bad' }] }, { type: 'text', text: 'ignore' }] } });
  assert.deepStrictEqual(r, [{ toolUseId: 'x', isError: true, text: 'bad' }]);
});

test('AgentManager emits fileChange with a taskId for any agent (founder employees too)', () => {
  const m = new AgentManager({ claudeBin: 'claude' });
  const evs = [];
  m.on('fileChange', (e) => evs.push(e));
  const line = { type: 'assistant', message: { content: [tu('Write', { file_path: 'a.js', content: 'x' }, 'm1')] } };
  m._trackFileChanges(line, { sessionId: 'S', taskId: 'T', agent: 'coding', cwd: root });
  m._trackFileChanges(line, { sessionId: 'S', taskId: null, agent: 'coding', cwd: root });
  assert.strictEqual(evs.length, 1);
  assert.strictEqual(evs[0].taskId, 'T');
  assert.strictEqual(evs[0].agent, 'coding');
  const emp = { type: 'assistant', message: { content: [tu('Edit', { file_path: 'b.js', old_string: 'a', new_string: 'b' }, 'e9')] } };
  m._trackFileChanges(emp, { sessionId: 'S', taskId: 'T', agent: 'emp-backend-1', cwd: root });
  assert.strictEqual(evs.at(-1).agent, 'emp-backend-1');
  assert.strictEqual(evs.at(-1).path, 'b.js');
  m._trackFileChanges({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'm1', content: 'File created successfully' }] } }, { sessionId: 'S', taskId: 'T', agent: 'coding', cwd: root });
  assert.strictEqual(evs.at(-1).status, 'done');
  m.fileChanges.clearTask('S', 'T');
  assert.strictEqual(m.fileChanges.files.size, 0);
});
