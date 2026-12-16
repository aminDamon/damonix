const test = require('node:test');
const assert = require('node:assert');
const { FileLock } = require('../src/main/file-lock');

const CWD = process.cwd();

test('legacy (no taskId): same agent is re-entrant, other agent conflicts, release(session) frees all', () => {
  const l = new FileLock();
  assert.ok(l.acquire('s', ['a.txt'], 'coding', CWD).ok);
  assert.ok(l.acquire('s', ['a.txt'], 'coding', CWD).ok);
  const r = l.acquire('s', ['a.txt'], 'docs', CWD);
  assert.equal(r.ok, false);
  assert.equal(r.conflicts[0].agent, 'coding');
  l.release('s');
  assert.ok(l.acquire('s', ['a.txt'], 'docs', CWD).ok);
});

test('legacy: directory lock conflicts with a file inside it and vice versa', () => {
  const l = new FileLock();
  assert.ok(l.acquire('s', ['src'], 'coding', CWD).ok);
  assert.equal(l.acquire('s', ['src/x.js'], 'docs', CWD).ok, false);
  l.release('s', 'coding');
  assert.ok(l.acquire('s', ['src/x.js'], 'docs', CWD).ok);
  assert.equal(l.acquire('s', ['src'], 'coding', CWD).ok, false);
});

test('per-task keys: the same agent name in two tasks of one session conflicts on the same path', () => {
  const l = new FileLock();
  assert.ok(l.acquire('s', ['f.txt'], 'coding', CWD, 'A').ok);
  const r = l.acquire('s', ['f.txt'], 'coding', CWD, 'B');
  assert.equal(r.ok, false);
  assert.equal(r.conflicts[0].taskId, 'A');
  // disjoint paths are fine
  assert.ok(l.acquire('s', ['g.txt'], 'coding', CWD, 'B').ok);
});

test('per-task keys: releasing one task leaves the other task\'s locks intact', () => {
  const l = new FileLock();
  l.acquire('s', ['f.txt'], 'coding', CWD, 'A');
  l.acquire('s', ['g.txt'], 'coding', CWD, 'B');
  l.release('s', undefined, 'A');
  assert.ok(l.acquire('s', ['f.txt'], 'docs', CWD, 'B').ok, 'A\'s path is free again');
  assert.equal(l.acquire('s', ['g.txt'], 'docs', CWD, 'A').ok, false, 'B still holds g.txt');
});

test('per-task keys: release by agent only drops that agent within the task', () => {
  const l = new FileLock();
  l.acquire('s', ['f.txt'], 'coding', CWD, 'A');
  l.acquire('s', ['g.txt'], 'docs', CWD, 'A');
  l.release('s', 'coding', 'A');
  assert.ok(l.acquire('s', ['f.txt'], 'testing', CWD, 'B').ok);
  assert.equal(l.acquire('s', ['g.txt'], 'testing', CWD, 'B').ok, false);
});

test('sessions are isolated and release(session) without a taskId drops every task of that session only', () => {
  const l = new FileLock();
  l.acquire('s1', ['f.txt'], 'coding', CWD, 'A');
  l.acquire('s1', ['g.txt'], 'coding', CWD, 'B');
  l.acquire('s2', ['f.txt'], 'coding', CWD, 'C');
  assert.ok(l.acquire('s2', ['g.txt'], 'docs', CWD, 'D').ok, 'other session is unaffected');
  l.release('s1');
  assert.ok(l.acquire('s1', ['f.txt', 'g.txt'], 'docs', CWD, 'E').ok);
  assert.equal(l.acquire('s2', ['f.txt'], 'docs', CWD, 'D').ok, false, 's2 lock untouched');
});

test('a failed acquire is all-or-nothing', () => {
  const l = new FileLock();
  l.acquire('s', ['f.txt'], 'coding', CWD, 'A');
  assert.equal(l.acquire('s', ['new.txt', 'f.txt'], 'docs', CWD, 'B').ok, false);
  assert.ok(l.acquire('s', ['new.txt'], 'testing', CWD, 'A').ok, 'new.txt was not locked by the failed call');
});
