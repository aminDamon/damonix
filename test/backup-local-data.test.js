'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  buildZip,
  readZipEntries,
  crc32,
  safeEntryDest,
  doRestore,
} = require('../scripts/backup-local-data');

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('buildZip/readZipEntries round-trip preserves names and data', () => {
  const files = [
    { name: 'config.json', data: Buffer.from('{"a":1}', 'utf8') },
    { name: 'users/u-emad.json', data: Buffer.from('{"b":2}', 'utf8') },
    { name: 'attachments/sess1/note.txt', data: Buffer.from('hello attachment', 'utf8') },
  ];
  const zipBuf = buildZip(files);
  const dir = tmpDir('damon-zip-rt-');
  const zipPath = path.join(dir, 'test.zip');
  fs.writeFileSync(zipPath, zipBuf);

  const entries = readZipEntries(zipPath);
  assert.strictEqual(entries.length, files.length);
  for (const f of files) {
    const e = entries.find((x) => x.name === f.name);
    assert.ok(e, `entry ${f.name} present`);
    assert.ok(e.data.equals(f.data), `entry ${f.name} data matches`);
    assert.strictEqual(e.crc, crc32(f.data));
  }
});

test('readZipEntries detects CRC corruption', () => {
  const files = [{ name: 'config.json', data: Buffer.from('{"a":1}', 'utf8') }];
  const zipBuf = buildZip(files);
  // Flip a byte inside the file data region (right after the 30-byte local header + name).
  const corrupted = Buffer.from(zipBuf);
  const dataOffset = 30 + Buffer.byteLength('config.json', 'utf8');
  corrupted[dataOffset] ^= 0xff;

  const dir = tmpDir('damon-zip-corrupt-');
  const zipPath = path.join(dir, 'corrupt.zip');
  fs.writeFileSync(zipPath, corrupted);

  const entries = readZipEntries(zipPath);
  assert.strictEqual(entries.length, 1);
  const actual = crc32(entries[0].data);
  assert.notStrictEqual(actual, entries[0].crc, 'corrupted entry must fail its CRC check');
});

test('safeEntryDest rejects zip-slip style entry names', () => {
  const userDataDir = tmpDir('damon-userdata-');
  const bad = [
    '../evil.json',
    'users/../../evil.json',
    '..',
    '/etc/passwd',
    'C:/Windows/evil.json',
    'C:evil.json',
    'a\\..\\evil.json',
    'a/b\\c',
    '',
    'a//b',
    'a/./b',
  ];
  for (const name of bad) {
    assert.throws(() => safeEntryDest(userDataDir, name), `expected rejection for ${JSON.stringify(name)}`);
  }
});

test('safeEntryDest accepts normal relative entry names and stays inside userDataDir', () => {
  const userDataDir = tmpDir('damon-userdata-ok-');
  const root = path.resolve(userDataDir);
  for (const name of ['config.json', 'users/u-emad.json', 'attachments/sess1/note.txt']) {
    const dest = safeEntryDest(userDataDir, name);
    const rel = path.relative(root, dest);
    assert.ok(!rel.startsWith('..') && !path.isAbsolute(rel), `dest for ${name} stays inside root`);
  }
});

test('doRestore refuses to touch an existing userData dir without --force', () => {
  const fakeAppData = tmpDir('damon-fake-appdata-');
  const userDataDir = path.join(fakeAppData, 'damon-agent');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(userDataDir, 'config.json'), '{"existing":true}');

  const files = [{ name: 'config.json', data: Buffer.from('{"restored":true}', 'utf8') }];
  const zipDir = tmpDir('damon-backup-zip-');
  const zipPath = path.join(zipDir, 'backup.zip');
  fs.writeFileSync(zipPath, buildZip(files));

  const prevAppData = process.env.APPDATA;
  const prevExit = process.exit;
  const prevErr = console.error;
  process.env.APPDATA = fakeAppData;
  let exitCode = null;
  process.exit = (code) => { exitCode = code; throw new Error('__exit__'); };
  console.error = () => {};
  try {
    assert.throws(() => doRestore(zipPath, false), /__exit__/);
  } finally {
    process.env.APPDATA = prevAppData;
    process.exit = prevExit;
    console.error = prevErr;
  }

  assert.strictEqual(exitCode, 1, 'restore without --force must exit(1) instead of writing');
  assert.strictEqual(
    fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'),
    '{"existing":true}',
    'existing config.json must be left untouched'
  );
});

test('doRestore with --force replaces existing data with the backup contents', () => {
  const fakeAppData = tmpDir('damon-fake-appdata-force-');
  const userDataDir = path.join(fakeAppData, 'damon-agent');
  fs.mkdirSync(path.join(userDataDir, 'users'), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, 'config.json'), '{"old":true}');
  fs.writeFileSync(path.join(userDataDir, 'users', 'u-stale.json'), '{"stale":true}');

  const files = [
    { name: 'config.json', data: Buffer.from('{"new":true}', 'utf8') },
    { name: 'users/u-emad.json', data: Buffer.from('{"fresh":true}', 'utf8') },
  ];
  const zipDir = tmpDir('damon-backup-zip-force-');
  const zipPath = path.join(zipDir, 'backup.zip');
  fs.writeFileSync(zipPath, buildZip(files));

  const prevAppData = process.env.APPDATA;
  process.env.APPDATA = fakeAppData;
  try {
    doRestore(zipPath, true);
  } finally {
    process.env.APPDATA = prevAppData;
  }

  assert.strictEqual(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'), '{"new":true}');
  assert.strictEqual(
    fs.existsSync(path.join(userDataDir, 'users', 'u-stale.json')),
    false,
    '--force must clear stale per-user files not present in the backup'
  );
  assert.strictEqual(fs.readFileSync(path.join(userDataDir, 'users', 'u-emad.json'), 'utf8'), '{"fresh":true}');
});
