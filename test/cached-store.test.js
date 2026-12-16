const test = require('node:test');
const assert = require('node:assert');
const { createCachedStore } = require('../src/main/cached-store');

// Behaves like electron-store: every access of `.store` is a full file read / write.
function fakeDisk(initial = {}) {
  let file = JSON.stringify(initial);
  const d = {
    reads: 0,
    writes: 0,
    fail: false,
    get store() { d.reads++; return JSON.parse(file); },
    set store(v) { if (d.fail) throw new Error('disk full'); d.writes++; file = JSON.stringify(v); },
    saved: () => JSON.parse(file),
  };
  return d;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('cached store: the file is read once however many values are read', () => {
  const disk = fakeDisk({ sessions: [{ id: 'a' }], settings: { theme: 'dark' } });
  const s = createCachedStore(disk);
  s.get('sessions');
  s.get('sessions');
  assert.equal(s.get('settings.theme'), 'dark');
  assert.equal(s.get('missing', 7), 7);
  assert.equal(s.has('sessions'), true);
  assert.equal(s.has('missing'), false);
  assert.equal(disk.reads, 1);
});

test('cached store: callers get copies, so changing a result or a set value does not change the store', () => {
  const s = createCachedStore(fakeDisk({ sessions: [{ id: 'a' }] }));
  s.get('sessions')[0].id = 'changed';
  assert.equal(s.get('sessions')[0].id, 'a');
  const value = { n: 1, gone: undefined };
  s.set('x', value);
  value.n = 2;
  assert.deepStrictEqual(s.get('x'), { n: 1 });
  assert.throws(() => s.set('x', undefined));
});

test('cached store: a burst of changes is one write, and reads see them at once', async () => {
  const disk = fakeDisk({});
  const s = createCachedStore(disk, { delayMs: 10 });
  s.set('a', 1);
  s.set('settings.theme', 'light');
  s.set({ b: 2 });
  s.delete('a');
  assert.equal(s.get('settings.theme'), 'light');
  assert.equal(disk.writes, 0);
  await wait(40);
  assert.equal(disk.writes, 1);
  assert.deepStrictEqual(disk.saved(), { settings: { theme: 'light' }, b: 2 });
});

test('cached store: flush writes pending changes now (app quit) and is a no-op otherwise', () => {
  const disk = fakeDisk({});
  const s = createCachedStore(disk, { delayMs: 60000 });
  s.flush();
  assert.equal(disk.writes, 0);
  s.set('a', 1);
  s.flush();
  s.flush();
  assert.equal(disk.writes, 1);
  assert.deepStrictEqual(disk.saved(), { a: 1 });
});

test('cached store: a failed write is kept and retried', async () => {
  const disk = fakeDisk({});
  const errors = [];
  const s = createCachedStore(disk, { delayMs: 10, onError: (e) => errors.push(e.message) });
  disk.fail = true;
  s.set('a', 1);
  await wait(25);
  disk.fail = false;
  await wait(40);
  assert.ok(errors.includes('disk full'));
  assert.deepStrictEqual(disk.saved(), { a: 1 });
});

test('cached store: a file changed by someone else is read again', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cached-store-')), 'config.json');
  const write = (v) => fs.writeFileSync(file, JSON.stringify(v));
  write({ a: 1 });
  let reads = 0;
  const s = createCachedStore({ path: file, get store() { reads++; return JSON.parse(fs.readFileSync(file, 'utf8')); }, set store(v) { write(v); } });
  assert.equal(s.get('a'), 1);
  write({ a: 'changed outside' });
  assert.equal(s.get('a'), 'changed outside');
  s.set('b', 2);
  s.flush();
  assert.equal(s.get('b'), 2);
  assert.equal(reads, 2); // our own write is not a reason to read again
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});
