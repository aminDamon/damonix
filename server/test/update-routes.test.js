'use strict';
// Self-hosted electron-updater feed: GET /latest.yml, GET /win/:version/:file (see src/update-routes.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDb } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');

function setup() {
  const updatesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-updates-'));
  const db = openDb(':memory:');
  const config = { ...loadConfig(), updatesDir };
  const app = buildApp({ db, config });
  return { app, updatesDir };
}

test('GET /latest.yml returns no-cache header and yaml content-type', async () => {
  const { app, updatesDir } = setup();
  fs.writeFileSync(path.join(updatesDir, 'latest.yml'), 'version: 1.2.3\n');
  const res = await app.inject({ method: 'GET', url: '/latest.yml' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-cache, no-store, must-revalidate');
  assert.match(res.headers['content-type'], /text\/yaml/);
  assert.equal(res.body, 'version: 1.2.3\n');
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('GET /win/:version/:file happy path serves installer with immutable cache and Range support', async () => {
  const { app, updatesDir } = setup();
  const dir = path.join(updatesDir, 'win', '1.2.3');
  fs.mkdirSync(dir, { recursive: true });
  const data = Buffer.from('0123456789'.repeat(10));
  fs.writeFileSync(path.join(dir, 'Damonix-Setup-1.2.3.exe'), data);

  const res = await app.inject({ method: 'GET', url: '/win/1.2.3/Damonix-Setup-1.2.3.exe' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(res.headers['accept-ranges'], 'bytes');
  assert.equal(res.headers['content-type'], 'application/octet-stream');
  assert.equal(res.rawPayload.length, data.length);
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('GET /win/:version/:file rejects path traversal and invalid segments with 400', async () => {
  const { app, updatesDir } = setup();

  const traversal = await app.inject({ method: 'GET', url: '/win/..%2f..%2fetc/passwd' });
  assert.equal(traversal.statusCode, 400);

  const badVersion = await app.inject({ method: 'GET', url: '/win/' + encodeURIComponent('../1.2.3') + '/x.exe' });
  assert.equal(badVersion.statusCode, 400);

  const badFile = await app.inject({ method: 'GET', url: '/win/1.2.3/' + encodeURIComponent('../../secret') });
  assert.equal(badFile.statusCode, 400);

  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('GET /win/:version/:file returns 404 for a missing file', async () => {
  const { app, updatesDir } = setup();
  const res = await app.inject({ method: 'GET', url: '/win/1.2.3/missing.exe' });
  assert.equal(res.statusCode, 404);
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('GET /win/:version/:file with a full Range request returns 206 and content-range', async () => {
  const { app, updatesDir } = setup();
  const dir = path.join(updatesDir, 'win', '1.2.3');
  fs.mkdirSync(dir, { recursive: true });
  const data = Buffer.from('0123456789'.repeat(10)); // 100 bytes
  fs.writeFileSync(path.join(dir, 'app.exe'), data);

  const res = await app.inject({
    method: 'GET',
    url: '/win/1.2.3/app.exe',
    headers: { range: 'bytes=0-9' },
  });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers['content-range'], 'bytes 0-9/100');
  assert.equal(res.headers['content-length'], '10');
  assert.equal(res.rawPayload.toString(), data.subarray(0, 10).toString());
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('GET /win/:version/:file with a suffix Range (bytes=-N) returns the last N bytes', async () => {
  const { app, updatesDir } = setup();
  const dir = path.join(updatesDir, 'win', '1.2.3');
  fs.mkdirSync(dir, { recursive: true });
  const data = Buffer.from('0123456789'.repeat(10)); // 100 bytes
  fs.writeFileSync(path.join(dir, 'app.exe'), data);

  const res = await app.inject({
    method: 'GET',
    url: '/win/1.2.3/app.exe',
    headers: { range: 'bytes=-10' },
  });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers['content-range'], 'bytes 90-99/100');
  assert.equal(res.headers['content-length'], '10');
  assert.equal(res.rawPayload.toString(), data.subarray(90, 100).toString());
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('GET /win/:version/:file with an invalid Range header returns 416', async () => {
  const { app, updatesDir } = setup();
  const dir = path.join(updatesDir, 'win', '1.2.3');
  fs.mkdirSync(dir, { recursive: true });
  const data = Buffer.from('0123456789'.repeat(10)); // 100 bytes
  fs.writeFileSync(path.join(dir, 'app.exe'), data);

  const res = await app.inject({
    method: 'GET',
    url: '/win/1.2.3/app.exe',
    headers: { range: 'bytes=200-300' },
  });
  assert.equal(res.statusCode, 416);
  assert.equal(res.headers['content-range'], 'bytes */100');
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('unrelated routes still get the default cache-control: no-store from the onSend hook', async () => {
  const { app, updatesDir } = setup();
  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(res.headers['cache-control'], 'no-store');
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('feed is also served under /updates and archive/<version> serves rollback files with the same headers', async () => {
  const { app, updatesDir } = setup();
  fs.writeFileSync(path.join(updatesDir, 'latest.yml'), 'version: 1.2.3\n');
  fs.mkdirSync(path.join(updatesDir, 'win', '1.2.3'), { recursive: true });
  fs.mkdirSync(path.join(updatesDir, 'archive', '1.2.2'), { recursive: true });
  fs.writeFileSync(path.join(updatesDir, 'win', '1.2.3', 'Damonix-Setup-1.2.3.exe'), '0123456789');
  fs.writeFileSync(path.join(updatesDir, 'archive', '1.2.2', 'Damonix-Setup-1.2.2.exe'), '0123456789');
  const yml = await app.inject({ method: 'GET', url: '/updates/latest.yml' });
  assert.equal(yml.statusCode, 200);
  assert.equal(yml.headers['cache-control'], 'no-cache, no-store, must-revalidate');
  for (const url of ['/updates/win/1.2.3/Damonix-Setup-1.2.3.exe', '/archive/1.2.2/Damonix-Setup-1.2.2.exe']) {
    const r = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-3' } });
    assert.equal(r.statusCode, 206, url);
    assert.equal(r.headers['accept-ranges'], 'bytes');
    assert.equal(r.headers['content-range'], 'bytes 0-3/10');
  }
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('archive-update.js archives a version with its latest.yml and rollback restores the feed', () => {
  const { archiveVersion, rollbackTo } = require('../scripts/archive-update');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-arch-'));
  fs.mkdirSync(path.join(root, 'win', '1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(root, 'win', '1.0.0', 'a.exe'), 'x');
  fs.writeFileSync(path.join(root, 'latest.yml'), 'version: 1.0.0\n');
  archiveVersion(root, '1.0.0');
  assert.ok(fs.existsSync(path.join(root, 'archive', '1.0.0', 'a.exe')));
  fs.writeFileSync(path.join(root, 'latest.yml'), 'version: 2.0.0\n');
  fs.rmSync(path.join(root, 'win', '1.0.0'), { recursive: true });
  rollbackTo(root, '1.0.0');
  assert.equal(fs.readFileSync(path.join(root, 'latest.yml'), 'utf8'), 'version: 1.0.0\n');
  assert.ok(fs.existsSync(path.join(root, 'win', '1.0.0', 'a.exe')));
  assert.throws(() => archiveVersion(root, '../x'), /invalid version/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('rollback end-to-end through the CLI: feed serves the old version again and its installer is downloadable', async () => {
  const { execFileSync } = require('child_process');
  const { app, updatesDir } = setup();
  const put = (ver, body) => {
    fs.mkdirSync(path.join(updatesDir, 'win', ver), { recursive: true });
    fs.writeFileSync(path.join(updatesDir, 'win', ver, `Damonix-Setup-${ver}.exe`), body);
    fs.writeFileSync(path.join(updatesDir, 'latest.yml'), `version: ${ver}\npath: win/${ver}/Damonix-Setup-${ver}.exe\n`);
  };
  const cli = path.join(__dirname, '..', 'scripts', 'archive-update.js');
  put('1.0.0', 'old-installer');
  execFileSync(process.execPath, [cli, 'archive', '1.0.0', '--dir', updatesDir]); // BEFORE the new release
  put('2.0.0', 'new-installer');
  assert.match((await app.inject({ method: 'GET', url: '/latest.yml' })).body, /version: 2\.0\.0/);
  fs.rmSync(path.join(updatesDir, 'win', '1.0.0'), { recursive: true }); // old installer pruned from win/
  execFileSync(process.execPath, [cli, 'rollback', '1.0.0', '--dir', updatesDir]);
  const yml = await app.inject({ method: 'GET', url: '/latest.yml' });
  assert.match(yml.body, /version: 1\.0\.0/);
  assert.equal(yml.headers['cache-control'], 'no-cache, no-store, must-revalidate');
  const exe = await app.inject({ method: 'GET', url: '/win/1.0.0/Damonix-Setup-1.0.0.exe' });
  assert.equal(exe.statusCode, 200);
  assert.equal(exe.body, 'old-installer');
  fs.rmSync(updatesDir, { recursive: true, force: true });
});

test('kill switch: disable makes latest.yml and win/* answer 404 (archive stays readable), enable restores them', async () => {
  const { disableUpdates, enableUpdates } = require('../scripts/archive-update');
  const { app, updatesDir } = setup();
  fs.mkdirSync(path.join(updatesDir, 'win', '1.0.0'), { recursive: true });
  fs.mkdirSync(path.join(updatesDir, 'archive', '0.9.0'), { recursive: true });
  fs.writeFileSync(path.join(updatesDir, 'win', '1.0.0', 'a.exe'), 'x');
  fs.writeFileSync(path.join(updatesDir, 'archive', '0.9.0', 'a.exe'), 'y');
  fs.writeFileSync(path.join(updatesDir, 'latest.yml'), 'version: 1.0.0\n');
  disableUpdates(updatesDir);
  for (const url of ['/latest.yml', '/updates/latest.yml', '/win/1.0.0/a.exe', '/updates/win/1.0.0/a.exe']) {
    const r = await app.inject({ method: 'GET', url });
    assert.equal(r.statusCode, 404, url);
    assert.equal(r.headers['x-damon-updates'], 'disabled');
  }
  assert.equal((await app.inject({ method: 'GET', url: '/archive/0.9.0/a.exe' })).statusCode, 200);
  enableUpdates(updatesDir);
  assert.equal((await app.inject({ method: 'GET', url: '/latest.yml' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/win/1.0.0/a.exe' })).statusCode, 200);
  fs.rmSync(updatesDir, { recursive: true, force: true });
});
