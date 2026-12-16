'use strict';
// Folder rules for the phone: what it may browse and open as a project (src/main/mobile-paths.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { checkDir, listDirs, startPoints } = require('../src/main/mobile-paths');

// The OS temp dir sits under AppData on Windows (denied on purpose), so the fixture lives next to this test.
function fixture() {
  const root = fs.mkdtempSync(path.join(__dirname, 'tmp-paths-'));
  for (const d of ['proj', 'proj/src', 'zeta', 'alpha', '.hidden', 'node_modules', '.ssh', 'cred/.aws']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
  return root;
}
const home = path.join(__dirname, 'no-such-home');

test('checkDir allows an ordinary folder and rejects roots, credential/system folders, files, relative and network paths', () => {
  const root = fixture();
  try {
    assert.strictEqual(checkDir(path.join(root, 'proj'), { home }).ok, true);
    assert.strictEqual(checkDir(path.join(root, 'proj', 'src'), { home }).ok, true);
    assert.strictEqual(checkDir(path.parse(root).root, { home }).code, 'ROOT');
    assert.strictEqual(checkDir(path.join(root, '.ssh'), { home }).code, 'DENIED');
    assert.strictEqual(checkDir(path.join(root, 'cred', '.aws'), { home }).code, 'DENIED');
    assert.strictEqual(checkDir(path.join(root, 'node_modules'), { home }).code, 'DENIED');
    assert.strictEqual(checkDir(path.join(root, 'file.txt'), { home }).code, 'NOT_DIR');
    assert.strictEqual(checkDir(path.join(root, 'missing'), { home }).code, 'NOT_FOUND');
    assert.strictEqual(checkDir('relative/dir', { home }).code, 'BAD_PATH');
    assert.strictEqual(checkDir(String.fromCharCode(92, 92) + 'srv' + String.fromCharCode(92) + 'share', { home }).code, 'BAD_PATH');
    assert.strictEqual(checkDir('//srv/share', { home }).code, 'BAD_PATH');
    assert.strictEqual(checkDir('a\0b', { home }).code, 'BAD_PATH');
    assert.strictEqual(checkDir(path.join(root, 'proj'), { home, extraDeny: [root] }).code, 'DENIED'); // the app's own data folder
    assert.strictEqual(checkDir(root, { home: root }).code, 'ROOT'); // the home folder itself is not a project
    assert.strictEqual(checkDir(root, { home: root, allowRoot: true }).ok, true); // but it can be browsed
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('listDirs lists sub-folders only: sorted, no files, no hidden or denied ones; canUse tells if the folder can be a project', () => {
  const root = fixture();
  try {
    const r = listDirs(root, { home });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.dirs.map((d) => d.name), ['alpha', 'cred', 'proj', 'zeta']); // no file.txt, .hidden, .ssh, node_modules
    assert.strictEqual(r.canUse, true);
    assert.strictEqual(r.parent, path.dirname(fs.realpathSync(root)));
    const top = listDirs(path.parse(root).root, { home });
    assert.strictEqual(top.ok, true); assert.strictEqual(top.canUse, false); // a drive can be browsed, not used
    assert.strictEqual(listDirs(path.join(root, '.ssh'), { home }).ok, false);
    assert.strictEqual(listDirs(path.join(root, 'file.txt'), { home }).ok, false);
    const start = listDirs('', { home });
    assert.strictEqual(start.ok, true); assert.strictEqual(start.canUse, false); assert.strictEqual(start.path, '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('startPoints lists existing entry folders only', () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, 'Desktop'));
    const names = startPoints({ home: root }).map((s) => s.name);
    assert(names.includes('Home')); assert(names.includes('Desktop')); assert(!names.includes('Documents'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
