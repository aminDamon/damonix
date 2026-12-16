const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const g = require('../src/main/fs-guard.js');

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fsw-'));
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('create folder/file, never overwrite, bad names rejected', () => {
  const r = mk();
  assert.strictEqual(g.createFolder(r, '', 'a').rel, 'a');
  assert.strictEqual(g.createFile(r, 'a', 'x.txt', 'hi').rel, 'a/x.txt');
  assert.strictEqual(code(() => g.createFile(r, 'a', 'x.txt')), 'EXISTS');
  assert.strictEqual(code(() => g.createFolder(r, '', 'a')), 'EXISTS');
  for (const n of ['../x', 'a/b', '.', '..', 'a:b', 'x.', '']) assert.strictEqual(code(() => g.createFile(r, '', n)), 'BAD_NAME', n);
  assert.strictEqual(code(() => g.createFile(r, '', '.env')), 'DENIED');
  assert.strictEqual(code(() => g.createFolder(r, '../', 'z')), 'OUTSIDE');
  assert.strictEqual(fs.readFileSync(path.join(r, 'a', 'x.txt'), 'utf8'), 'hi');
});

test('rename, move, delete; root and denied entries are protected', async () => {
  const r = mk();
  g.createFolder(r, '', 'd'); g.createFolder(r, '', 'e'); g.createFile(r, 'd', 'f.txt', 'x');
  assert.strictEqual(g.renameEntry(r, 'd/f.txt', 'g.txt').rel, 'd/g.txt');
  assert.strictEqual(g.moveEntry(r, 'd/g.txt', 'e').rel, 'e/g.txt');
  g.createFile(r, 'd', 'g.txt');
  assert.strictEqual(code(() => g.moveEntry(r, 'd/g.txt', 'e')), 'EXISTS');
  g.createFolder(r, 'd', 'sub');
  assert.strictEqual(code(() => g.moveEntry(r, 'd', 'd/sub')), 'BAD_PATH');
  assert.strictEqual(code(() => g.renameEntry(r, '', 'zz')), 'BAD_PATH');
  fs.mkdirSync(path.join(r, '.git'));
  assert.strictEqual(code(() => g.resolveEntry(r, '.git')), 'DENIED');
  await g.deleteEntry(r, 'd');
  assert.ok(!fs.existsSync(path.join(r, 'd')));
});

test('delete of a symlink only removes the link', async () => {
  const r = mk(); const outside = mk();
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'k');
  try { fs.symlinkSync(outside, path.join(r, 'lnk'), 'junction'); } catch { return; }
  await g.deleteEntry(r, 'lnk');
  assert.ok(fs.existsSync(path.join(outside, 'keep.txt')));
  assert.ok(!fs.existsSync(path.join(r, 'lnk')));
});

test('writeFile: overwrites with conflict check, keeps BOM/CRLF, refuses denied/binary/oversize', () => {
  const r = mk();
  fs.writeFileSync(path.join(r, 'a.md'), '﻿one\r\ntwo\r\n');
  const st = fs.statSync(path.join(r, 'a.md'));
  const w = g.writeFile(r, 'a.md', 'one\nTWO\n', st.mtimeMs);
  assert.strictEqual(w.rel, 'a.md');
  assert.strictEqual(fs.readFileSync(path.join(r, 'a.md'), 'utf8'), '﻿one\r\nTWO\r\n');
  assert.strictEqual(code(() => g.writeFile(r, 'a.md', 'x', st.mtimeMs - 5000)), 'CONFLICT');
  fs.writeFileSync(path.join(r, '.env'), 'A=1');
  assert.strictEqual(code(() => g.writeFile(r, '.env', 'x')), 'DENIED');
  fs.writeFileSync(path.join(r, 'b.bin'), Buffer.from([1, 0, 2]));
  assert.strictEqual(code(() => g.writeFile(r, 'b.bin', 'x')), 'BINARY');
  assert.strictEqual(code(() => g.writeFile(r, 'a.md', 'x'.repeat(g.LIMITS.MAX_READ_BYTES + 1))), 'TOO_LARGE');
  assert.strictEqual(code(() => g.writeFile(r, '../x.md', 'x')), 'OUTSIDE');
  assert.deepStrictEqual(fs.readdirSync(r).filter((n) => n.endsWith('.tmp')), []);
});
