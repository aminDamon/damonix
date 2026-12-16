const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { chatsOf, nextChatTitle, cleanTitle, siblingNote } = require('../src/main/chats');
const { FileLock } = require('../src/main/file-lock');

const P = path.resolve('proj-a');
const sessions = [
  { id: 'a1', projectPath: P, title: 'Chat 1', createdAt: 1 },
  { id: 'a2', projectPath: P, title: 'Auth work', createdAt: 2 },
  { id: 'b1', projectPath: path.resolve('proj-b'), title: 'Chat 1', createdAt: 3 },
  { id: 'legacy', folder: path.resolve('proj-c'), createdAt: 0 },
];

test('chatsOf: only the same project, oldest first; legacy "folder" sessions count', () => {
  assert.deepStrictEqual(chatsOf(sessions, P).map((s) => s.id), ['a1', 'a2']);
  assert.deepStrictEqual(chatsOf(sessions, path.resolve('proj-c')).map((s) => s.id), ['legacy']);
});

test('nextChatTitle: first unused number, per project', () => {
  assert.strictEqual(nextChatTitle(sessions, P), 'Chat 2');
  assert.strictEqual(nextChatTitle(sessions, path.resolve('proj-b')), 'Chat 2');
  assert.strictEqual(nextChatTitle([], P), 'Chat 1');
  assert.strictEqual(nextChatTitle([...sessions, { id: 'a3', projectPath: P, title: 'chat 2', createdAt: 4 }], P), 'Chat 3');
});

test('cleanTitle trims, collapses whitespace and clips to 60 chars', () => {
  assert.strictEqual(cleanTitle('  hello   world \n'), 'hello world');
  assert.strictEqual(cleanTitle(null), '');
  assert.strictEqual(cleanTitle('x'.repeat(100)).length, 60);
});

test('siblingNote lists running tasks of OTHER chats of the same project only', () => {
  const running = [
    { sessionId: 'a1', prompt: 'my own task' },
    { sessionId: 'a2', prompt: 'refactor   login\nflow' },
    { sessionId: 'b1', prompt: 'other project' },
  ];
  const note = siblingNote(sessions, 'a1', running);
  assert.match(note, /chat "Auth work": refactor login flow/);
  assert.doesNotMatch(note, /my own task|other project/);
  assert.strictEqual(siblingNote(sessions, 'a1', [{ sessionId: 'a1', prompt: 'x' }]), '');
  assert.strictEqual(siblingNote(sessions, 'nope', running), '');
});

test('file-lock scope: chats (sessions) of one project conflict on the same file; other projects and unscoped sessions do not', () => {
  const l = new FileLock();
  const dir = path.resolve('proj-a');
  assert.ok(l.acquire('a1', ['src/x.js'], 'coding', dir, 'T1', dir).ok);
  const r = l.acquire('a2', ['src/x.js'], 'coding', dir, 'T2', dir);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.conflicts[0].sessionId, 'a1');
  assert.ok(l.acquire('a2', ['src/y.js'], 'coding', dir, 'T2', dir).ok, 'a different file is fine');
  assert.ok(l.acquire('b1', ['src/x.js'], 'coding', path.resolve('proj-b'), 'T3', path.resolve('proj-b')).ok, 'another project is fine');
  assert.ok(l.acquire('z', ['src/x.js'], 'coding', dir, 'T4').ok, 'no scope = isolated sessions (legacy)');
  l.release('a1', undefined, 'T1');
  assert.ok(l.acquire('a2', ['src/x.js'], 'coding', dir, 'T2', dir).ok, 'free after release');
  l.release('a2'); l.release('b1'); l.release('z');
  assert.strictEqual(l.scopes.size, 0, 'scopes are cleaned up with their locks');
});

test('auto chat title: limitWords caps at 6 words and strips quotes; needsAutoTitle only for untouched default names', () => {
  const chats = require('../src/main/chats');
  assert.strictEqual(chats.limitWords('"one two three four five six seven eight".'), 'one two three four five six');
  assert.strictEqual(chats.limitWords('   '), '');
  assert.ok(chats.needsAutoTitle({ title: 'Chat 2' }));
  assert.ok(!chats.needsAutoTitle({ title: 'Chat 2', titleLocked: true }));
  assert.ok(!chats.needsAutoTitle({ title: 'Chat 2', autoTitled: true }));
  assert.ok(!chats.needsAutoTitle({ title: 'My own name' }));
});
