const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { verifyRelease } = require('../scripts/verify-release');

function setup({ pkgVer = '1.2.3', ymlVer = '1.2.3', p, url, size, sha, blockmap = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-release-'));
  const buf = Buffer.from('installer-bytes');
  const rel = `win/${ymlVer}/App-Setup-${ymlVer}.exe`;
  const dir = path.join(root, 'dist', 'win', ymlVer);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `App-Setup-${ymlVer}.exe`), buf);
  if (blockmap) fs.writeFileSync(path.join(dir, `App-Setup-${ymlVer}.exe.blockmap`), 'x');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: pkgVer }));
  const hash = crypto.createHash('sha512').update(buf).digest('base64');
  const yml = [
    `version: ${ymlVer}`,
    'files:',
    `  - url: ${url || p || rel}`,
    `    sha512: ${sha || hash}`,
    `    size: ${size ?? buf.length}`,
    `path: ${p || rel}`,
    `sha512: ${sha || hash}`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(root, 'dist', 'latest.yml'), yml);
  return { root, hash, size: buf.length };
}

test('verifyRelease: valid release returns version/file/size/sha512', () => {
  const s = setup();
  const r = verifyRelease(s.root);
  assert.deepStrictEqual(r, { version: '1.2.3', file: 'App-Setup-1.2.3.exe', size: s.size, sha512: s.hash });
});

test('verifyRelease: rejects version mismatch with package.json', () => {
  const s = setup({ pkgVer: '9.9.9' });
  assert.throws(() => verifyRelease(s.root), /version mismatch/);
});

test('verifyRelease: rejects bare filename path (no win/<ver>/ prefix)', () => {
  const s = setup({ p: 'App-Setup-1.2.3.exe' });
  assert.throws(() => verifyRelease(s.root), /is not win\/1\.2\.3\//);
});

test('verifyRelease: rejects path with wrong version directory or traversal', () => {
  assert.throws(() => verifyRelease(setup({ p: 'win/0.0.1/App-Setup-1.2.3.exe' }).root), /is not win\//);
  assert.throws(() => verifyRelease(setup({ p: 'win/1.2.3/../x.exe' }).root), /is not win\//);
});

test('verifyRelease: rejects url that differs from path', () => {
  const s = setup({ url: 'win/1.2.3/Other.exe' });
  assert.throws(() => verifyRelease(s.root), /differs from path/);
});

test('verifyRelease: rejects size mismatch', () => {
  const s = setup({ size: 1 });
  assert.throws(() => verifyRelease(s.root), /size mismatch/);
});

test('verifyRelease: rejects sha512 mismatch', () => {
  const s = setup({ sha: crypto.createHash('sha512').update('other').digest('base64') });
  assert.throws(() => verifyRelease(s.root), /sha512/);
});

test('verifyRelease: rejects missing blockmap', () => {
  const s = setup({ blockmap: false });
  assert.throws(() => verifyRelease(s.root), /blockmap not found/);
});
