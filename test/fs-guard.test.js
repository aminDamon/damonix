const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const g = require('../src/main/fs-guard');

const WIN = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsguard-'));
const root = path.join(tmp, 'proj');
const outside = path.join(tmp, 'outside');
fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
fs.mkdirSync(path.join(root, '.git'));
fs.mkdirSync(outside);
fs.writeFileSync(path.join(root, 'a.txt'), 'hello');
fs.writeFileSync(path.join(root, 'sub', 'b.txt'), 'bee');
fs.writeFileSync(path.join(root, '..dots.txt'), 'dots');
fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
fs.writeFileSync(path.join(root, 'server.pem'), 'k');
fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
fs.writeFileSync(path.join(outside, 'x.txt'), 'out');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const R = (rel, o) => g.resolveInProject(root, rel, o);

test('resolves valid paths; abs is the real path', () => {
  const r = R('sub/b.txt');
  assert.equal(r.rel, 'sub/b.txt');
  assert.equal(r.abs, fs.realpathSync.native(path.join(root, 'sub', 'b.txt')));
  assert.equal(R('').rel, '');
});

test('traversal and absolute paths rejected', () => {
  assert.equal(code(() => R('../outside/x.txt')), 'OUTSIDE');
  assert.equal(code(() => R('sub/../../outside/x.txt')), 'OUTSIDE');
  assert.equal(code(() => R(path.join(outside, 'x.txt'))), 'OUTSIDE');
  if (process.platform === 'win32') assert.equal(code(() => R('C:\\Windows')), 'OUTSIDE');
});

test('name starting with ".." is not mistaken for traversal (isInside)', () => {
  assert.equal(R('..dots.txt').rel, '..dots.txt');
  assert.equal(g.isInside(root, path.join(root, '..dots')), true);
  assert.equal(g.isInside(root, path.join(root, '..')), false);
  assert.equal(g.isInside(root, root), true);
});

test('bad input types / NUL / length', () => {
  assert.equal(code(() => R('a\0.txt')), 'BAD_PATH');
  assert.equal(code(() => R('x'.repeat(1025))), 'BAD_PATH');
  assert.equal(code(() => R(123)), 'BAD_PATH');
  assert.equal(code(() => g.resolveInProject(undefined, 'a')), 'BAD_ROOT');
  assert.equal(code(() => g.resolveInProject('relative/dir', 'a')), 'BAD_ROOT');
  assert.equal(code(() => g.resolveInProject(path.join(tmp, 'nope'), 'a')), 'BAD_ROOT');
});

test('deny-list', () => {
  assert.equal(code(() => R('.env')), 'DENIED');
  assert.equal(code(() => R('.git/config')), 'DENIED');
  assert.equal(code(() => R('server.pem')), 'DENIED');
  assert.equal(code(() => R('sub/../.env')), 'DENIED');
  assert.equal(g.isDeniedName('id_rsa.pub'), true);
  assert.equal(g.isDeniedName('.git.'), true); // trailing dot stripped by Windows
  assert.equal(g.isDeniedName('.GIT '), true);
  assert.equal(g.isDeniedName('secrets.yaml'), true);
  assert.equal(g.isDeniedName('readme.md'), false);
});

test('denied entries hidden from listings; folders first', () => {
  const l = g.listDir(root, '');
  const names = l.entries.map((e) => e.name);
  assert.ok(!names.includes('.env') && !names.includes('.git') && !names.includes('server.pem'));
  assert.equal(l.entries[0].type, 'dir');
  assert.ok(names.includes('a.txt'));
});

test('isKnownRoot enforced', () => {
  assert.equal(code(() => R('a.txt', { isKnownRoot: () => false })), 'UNKNOWN_ROOT');
  assert.equal(R('a.txt', { isKnownRoot: () => true }).rel, 'a.txt');
});

test('mustExist:false allows missing target, missing parent fails', () => {
  const r = R('new.md', { mustExist: false });
  assert.equal(r.exists, false);
  assert.equal(code(() => R('new.md')), 'NOT_FOUND');
  assert.equal(code(() => R('nodir/new.md', { mustExist: false })), 'NOT_FOUND');
});

test('read: normal, binary, truncated', () => {
  assert.equal(g.readFile(root, 'a.txt').content, 'hello');
  const b = g.readFile(root, 'bin.dat');
  assert.equal(b.binary, true);
  assert.equal(b.content, '');
  fs.writeFileSync(path.join(root, 'big.txt'), 'x'.repeat(g.LIMITS.MAX_READ_BYTES + 100));
  const big = g.readFile(root, 'big.txt');
  assert.equal(big.truncated, true);
  assert.equal(big.content.length, g.LIMITS.MAX_READ_BYTES);
  assert.equal(code(() => g.readFile(root, 'sub')), 'NOT_FILE');
});

test('list truncation at MAX_LIST_ENTRIES', () => {
  const d = path.join(root, 'many');
  fs.mkdirSync(d);
  for (let i = 0; i < g.LIMITS.MAX_LIST_ENTRIES + 5; i++) fs.writeFileSync(path.join(d, `f${i}`), '');
  const l = g.listDir(root, 'many');
  assert.equal(l.truncated, true);
  assert.equal(l.entries.length, g.LIMITS.MAX_LIST_ENTRIES);
  assert.equal(l.total, g.LIMITS.MAX_LIST_ENTRIES + 5);
});

test('symlink/junction escaping the project is rejected', (t) => {
  const link = path.join(root, 'link');
  try { fs.symlinkSync(outside, link, WIN ? 'junction' : 'dir'); } catch { return t.skip('cannot create link'); }
  assert.equal(code(() => R('link/x.txt')), 'OUTSIDE');
  assert.equal(code(() => R('link')), 'OUTSIDE');
  assert.equal(code(() => R('link/new.txt', { mustExist: false })), 'OUTSIDE');
});

test('symlink to a denied target inside the project is rejected', (t) => {
  const link = path.join(root, 'innocent');
  try { fs.symlinkSync(path.join(root, '.git'), link, WIN ? 'junction' : 'dir'); } catch { return t.skip('cannot create link'); }
  assert.equal(code(() => R('innocent')), 'DENIED');
});

test('Windows: ADS and reserved names', { skip: !WIN }, () => {
  assert.equal(code(() => R('a.txt:stream')), 'BAD_PATH');
  assert.equal(code(() => R('a.txt::$DATA')), 'BAD_PATH');
  assert.equal(code(() => R('sub/b.txt:Zone.Identifier')), 'BAD_PATH');
  for (const n of ['CON', 'nul', 'COM1', 'lpt9', 'aux.txt', 'NUL.', 'con .txt', 'sub/PRN']) {
    assert.equal(code(() => R(n, { mustExist: false })), 'BAD_PATH', n);
  }
  assert.equal(g.isWinReservedName('console.txt'), false);
  assert.equal(code(() => R('.git.')), 'DENIED');
});

test('readBinary: whitelist, base64 round-trip, size limit, guard checks', () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
  fs.writeFileSync(path.join(root, 'pic.PNG'), bytes);
  fs.writeFileSync(path.join(root, 'sub', 'doc.pdf'), Buffer.from('%PDF-1.4'));
  const r = g.readBinary(root, 'pic.PNG');
  assert.equal(r.mime, 'image/png');
  assert.equal(r.ext, 'png');
  assert.equal(r.size, bytes.length);
  assert.ok(Buffer.from(r.base64, 'base64').equals(bytes));
  assert.equal(g.readBinary(root, 'sub/doc.pdf').mime, 'application/pdf');
  // not whitelisted
  assert.equal(code(() => g.readBinary(root, 'a.txt')), 'BAD_TYPE');
  assert.equal(code(() => g.readBinary(root, 'bin.dat')), 'BAD_TYPE');
  // directory with a whitelisted extension
  fs.mkdirSync(path.join(root, 'dir.png'));
  assert.equal(code(() => g.readBinary(root, 'dir.png')), 'NOT_FILE');
  // missing, traversal, denied
  assert.equal(code(() => g.readBinary(root, 'nope.png')), 'NOT_FOUND');
  assert.equal(code(() => g.readBinary(root, '../outside/x.png')), 'OUTSIDE');
  fs.writeFileSync(path.join(root, 'secret.key'), 'k');
  assert.equal(code(() => g.readBinary(root, 'secret.key')), 'DENIED');
  // too large (sparse file, never read)
  const big = path.join(root, 'big.pdf');
  const fd = fs.openSync(big, 'w');
  fs.ftruncateSync(fd, g.LIMITS.MAX_BINARY_BYTES + 1);
  fs.closeSync(fd);
  assert.equal(code(() => g.readBinary(root, 'big.pdf')), 'TOO_LARGE');
});

// ---- listFiles (chat "@" picker) ----
function mkProj(name, layout) {
  const p = path.join(tmp, name);
  for (const rel of layout) {
    const abs = path.join(p, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, 'x');
  }
  return p;
}

test('listFiles: recursive, relative "/" paths, skips deny-list and SKIP_DIRS', () => {
  const p = mkProj('lf1', ['a.txt', 'src/b.js', 'src/deep/c.js', '.env', 'k.pem', '.git/config', 'node_modules/m/i.js', 'dist/o.js', 'build/o.js']);
  const { files, truncated } = g.listFiles(p);
  assert.deepEqual([...files].sort(), ['a.txt', 'src/b.js', 'src/deep/c.js']);
  assert.equal(truncated, false);
});

test('listFiles: symlinks/junctions are not followed or listed', (t) => {
  const p = mkProj('lf2', ['a.txt']);
  fs.mkdirSync(path.join(tmp, 'lf2-target'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'lf2-target', 'secret.txt'), 'x');
  try { fs.symlinkSync(path.join(tmp, 'lf2-target'), path.join(p, 'link'), WIN ? 'junction' : 'dir'); } catch { return t.skip('cannot create link'); }
  assert.deepEqual(g.listFiles(p).files, ['a.txt']);
});

test('listFiles: truncates at MAX_FILES', () => {
  const p = mkProj('lf3', ['1.txt', '2.txt', '3.txt', '4.txt']);
  const old = g.LIMITS.MAX_FILES;
  g.LIMITS.MAX_FILES = 3;
  try {
    const r = g.listFiles(p);
    assert.equal(r.files.length, 3);
    assert.equal(r.truncated, true);
    g.LIMITS.MAX_FILES = 4; // exactly the limit: not truncated
    const r2 = g.listFiles(p);
    assert.equal(r2.files.length, 4);
    assert.equal(r2.truncated, false);
  } finally { g.LIMITS.MAX_FILES = old; }
});

test('listFiles: honours MAX_FILES_DEPTH', () => {
  const p = mkProj('lf4', ['top.txt', 'a/one.txt', 'a/b/two.txt', 'a/b/c/three.txt']);
  const old = g.LIMITS.MAX_FILES_DEPTH;
  g.LIMITS.MAX_FILES_DEPTH = 1; // root (0) and its direct subfolders (1) are read; deeper are not
  try {
    assert.deepEqual([...g.listFiles(p).files].sort(), ['a/one.txt', 'top.txt']);
  } finally { g.LIMITS.MAX_FILES_DEPTH = old; }
});

test('listFiles: bad root rejected', () => {
  assert.ok(code(() => g.listFiles(path.join(tmp, 'does-not-exist'))));
  assert.equal(code(() => g.listFiles(root, { isKnownRoot: () => false })), 'UNKNOWN_ROOT');
});
