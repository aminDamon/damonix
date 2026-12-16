const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const g = require('../src/main/fs-guard.js');

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fsa-'));
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('importFile: copies an external file in, never overwrites, rejects bad names/missing sources', () => {
  const r = mk();
  const outside = mk();
  const srcAbs = path.join(outside, 'upload.txt');
  fs.writeFileSync(srcAbs, 'payload');
  const res = g.importFile(r, '', srcAbs);
  assert.strictEqual(res.rel, 'upload.txt');
  assert.strictEqual(fs.readFileSync(path.join(r, 'upload.txt'), 'utf8'), 'payload');

  assert.strictEqual(code(() => g.importFile(r, '', srcAbs)), 'EXISTS');
  assert.strictEqual(code(() => g.importFile(r, '', path.join(outside, 'missing.txt'))), 'NOT_FOUND');
  assert.strictEqual(code(() => g.importFile(r, '', srcAbs, '../x')), 'BAD_NAME');
  assert.strictEqual(code(() => g.importFile(r, '', srcAbs, '.env')), 'DENIED');

  g.createFolder(r, '', 'sub');
  const res2 = g.importFile(r, 'sub', srcAbs, 'renamed.txt');
  assert.strictEqual(res2.rel, 'sub/renamed.txt');
});

test('zipEntry: zips a file and a folder, never overwrites an existing archive', () => {
  const r = mk();
  g.createFile(r, '', 'a.txt', 'hello');
  const zf = g.zipEntry(r, 'a.txt');
  assert.strictEqual(zf.rel, 'a.txt.zip');
  assert.ok(fs.existsSync(path.join(r, 'a.txt.zip')));
  assert.strictEqual(code(() => g.zipEntry(r, 'a.txt')), 'EXISTS');

  g.createFolder(r, '', 'd');
  g.createFile(r, 'd', 'inner.txt', 'x');
  const zd = g.zipEntry(r, 'd');
  assert.strictEqual(zd.rel, 'd.zip');
  const entries = new AdmZip(path.join(r, 'd.zip')).getEntries().map((e) => e.entryName.replace(/\\/g, '/'));
  assert.ok(entries.includes('inner.txt'));
});

test('unzipEntry: extracts into a new sibling folder, never overwrites, rejects non-zip', () => {
  const r = mk();
  g.createFolder(r, '', 'd');
  g.createFile(r, 'd', 'inner.txt', 'x');
  g.zipEntry(r, 'd');
  fs.rmSync(path.join(r, 'd'), { recursive: true, force: true });

  const res = g.unzipEntry(r, 'd.zip');
  assert.strictEqual(res.rel, 'd');
  assert.strictEqual(fs.readFileSync(path.join(r, 'd', 'inner.txt'), 'utf8'), 'x');
  assert.strictEqual(code(() => g.unzipEntry(r, 'd.zip')), 'EXISTS');

  g.createFile(r, '', 'plain.txt', 'x');
  assert.strictEqual(code(() => g.unzipEntry(r, 'plain.txt')), 'BAD_TYPE');
});

test('unzipEntry: zip-slip (path traversal) entries are rejected without writing anything', () => {
  const r = mk();
  const zip = new AdmZip();
  zip.addFile('evil.txt', Buffer.from('pwned'));
  // addFile sanitizes '../' itself; set the raw entry name directly to simulate a maliciously-crafted zip.
  zip.getEntries()[0].entryName = '../../evil.txt';
  zip.writeZip(path.join(r, 'evil.zip'));

  assert.strictEqual(code(() => g.unzipEntry(r, 'evil.zip')), 'BAD_PATH');
  assert.ok(!fs.existsSync(path.join(r, 'evil')));
  assert.ok(!fs.existsSync(path.join(path.dirname(r), 'evil.txt')));
});

test('unzipEntry: an entry targeting a denied name is rejected', () => {
  const r = mk();
  const zip = new AdmZip();
  zip.addFile('.env', Buffer.from('A=1'));
  zip.writeZip(path.join(r, 'bad.zip'));

  assert.strictEqual(code(() => g.unzipEntry(r, 'bad.zip')), 'BAD_PATH');
  assert.ok(!fs.existsSync(path.join(r, 'bad')));
});
