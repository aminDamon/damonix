'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const KIT = path.join(__dirname, '..', 'backend', 'video-kit');
const lib = require(path.join(KIT, 'scripts', 'chrome-lib.js'));

// A fake kit folder with package.json, .kit-version, node_modules/.bin/remotion and an optional fake browser.
function fakeKit({ mode = 'chrome-for-testing', version = '158.0.8127.2-remotion-v3', withChrome = true, kitVersion = '2' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { remotion: '4.0.546' } }));
  if (kitVersion) fs.writeFileSync(path.join(dir, '.kit-version'), `${kitVersion}\n`);
  fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'remotion'), '');
  if (withChrome) {
    const folder = mode === 'headless-shell' ? 'chrome-headless-shell' : 'chrome-for-testing';
    const exe = mode === 'headless-shell' ? 'chrome-headless-shell.exe' : 'chrome.exe';
    const d = path.join(dir, 'node_modules', '.remotion', folder, version, 'win64', 'x');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, exe), '');
  }
  return dir;
}

test('findChrome: finds the installed browser and its version; reports missing; user-defined path wins', () => {
  const dir = fakeKit();
  const c = lib.findChrome({ kitDir: dir, env: {} });
  assert.equal(c.found, true);
  assert.equal(c.mode, 'chrome-for-testing');
  assert.equal(c.version, '158.0.8127.2');
  assert.ok(c.path.endsWith('chrome.exe'));
  assert.equal(lib.findChrome({ kitDir: fakeKit({ withChrome: false }), env: {} }).found, false);
  const user = path.join(dir, 'my-chrome.exe');
  fs.writeFileSync(user, '');
  const u = lib.findChrome({ kitDir: dir, env: { DAMON_CHROME_EXECUTABLE: user } });
  assert.deepEqual([u.found, u.source, u.path], [true, 'user-defined', user]);
});

test('wantedMode: prefers chrome-for-testing, falls back to an installed headless-shell, DAMON_CHROME_MODE forces', () => {
  const hs = fakeKit({ mode: 'headless-shell' });
  assert.equal(lib.wantedMode({}, hs), 'headless-shell');
  assert.equal(lib.wantedMode({ DAMON_CHROME_MODE: 'chrome-for-testing' }, hs), 'chrome-for-testing');
  assert.equal(lib.wantedMode({}, fakeKit({ withChrome: false })), 'chrome-for-testing');
  assert.equal(lib.wantedMode({}, fakeKit()), 'chrome-for-testing');
  assert.equal(lib.wantedMode({ DAMON_CHROME_MODE: 'bogus' }, hs), 'headless-shell');
});

test('.kit-ready: mark-ready writes JSON (kit version, remotion, Chrome mode+version); ready() checks all of them', () => {
  const dir = fakeKit();
  assert.equal(lib.checkKitReady({ kitDir: dir, env: {} }).ready, false); // nothing marked yet
  const m = lib.markKitReady({ kitDir: dir, env: {}, now: () => new Date('2026-01-02T03:04:05Z') });
  assert.deepEqual([m.kitVersion, m.remotion, m.chromeMode, m.chromeVersion, m.installedAt], ['2', '4.0.546', 'chrome-for-testing', '158.0.8127.2', '2026-01-02T03:04:05.000Z']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.kit-ready'), 'utf8')).chromeVersion, '158.0.8127.2');
  assert.equal(lib.checkKitReady({ kitDir: dir, env: {} }).ready, true);

  fs.writeFileSync(path.join(dir, '.kit-version'), '3\n'); // template moved on
  assert.match(lib.checkKitReady({ kitDir: dir, env: {} }).reasons.join('|'), /\.kit-version changed/);
  fs.writeFileSync(path.join(dir, '.kit-version'), '2\n');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { remotion: '4.0.999' } }));
  assert.match(lib.checkKitReady({ kitDir: dir, env: {} }).reasons.join('|'), /remotion version/);
});

test('.kit-ready: the old format (a copy of package.json) and a changed Chrome version are not ready', () => {
  const dir = fakeKit();
  fs.writeFileSync(path.join(dir, '.kit-ready'), JSON.stringify({ name: 'damonix-video-kit', dependencies: { remotion: '4.0.546' } }));
  assert.match(lib.checkKitReady({ kitDir: dir, env: {} }).reasons.join('|'), /no valid \.kit-ready/);
  lib.markKitReady({ kitDir: dir, env: {} });
  const mark = JSON.parse(fs.readFileSync(path.join(dir, '.kit-ready'), 'utf8'));
  fs.writeFileSync(path.join(dir, '.kit-ready'), JSON.stringify({ ...mark, chromeVersion: '1.2.3.4' }));
  assert.match(lib.checkKitReady({ kitDir: dir, env: {} }).reasons.join('|'), /Chrome version changed/);
});

test('markKitReady refuses a half-installed kit (no Chrome / no .kit-version)', () => {
  assert.throws(() => lib.markKitReady({ kitDir: fakeKit({ withChrome: false }), env: {} }), /not installed/);
  assert.throws(() => lib.markKitReady({ kitDir: fakeKit({ kitVersion: null }), env: {} }), /\.kit-version is missing/);
});

test('classifyTimeout tells download, delayRender and browser-launch timeouts apart', () => {
  const k = lib.classifyTimeout;
  assert.equal(k('Error: A delayRender() "Waiting for font" was called but not cleared after 28000ms. See https://remotion.dev/docs/timeout'), 'delay-render');
  assert.equal(k('Timed out evaluating page function "() => window.ready"'), 'delay-render');
  assert.equal(k('Timed out after 30000 ms while trying to connect to the browser! Chrome logged the following:'), 'launch');
  assert.equal(k('Timed out after 28000ms while setting up the headless browser.'), 'launch');
  assert.equal(k('npm error code ETIMEDOUT\nnpm error network request failed'), 'download');
  assert.equal(k('Could not download Chrome for Testing from https://x: Received a status code of 403'), 'download');
  assert.equal(k('something else'), 'unknown');
  assert.equal(k(''), 'unknown');
  for (const kind of Object.values(lib.TIMEOUT_KINDS)) assert.ok(lib.TIMEOUT_ADVICE[kind].length > 20, kind);
});

test('chrome-lib CLI: classify reads stdin, bad command exits 2', () => {
  const run = (args, input) => spawnSync(process.execPath, [path.join(KIT, 'scripts', 'chrome-lib.js'), ...args], { input, encoding: 'utf8' });
  const r = run(['classify', '--json'], 'delayRender() was called but not cleared after 1ms');
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).kind, 'delay-render');
  assert.equal(run(['nope']).status, 2);
});

test('remotion.config.ts: chrome mode, browser executable from env and the delayRender timeout use the verified 4.0.546 API names', () => {
  const cfg = fs.readFileSync(path.join(KIT, 'remotion.config.ts'), 'utf8');
  for (const api of ['Config.setChromeMode(', 'Config.setBrowserExecutable(', 'Config.setDelayRenderTimeoutInMilliseconds(', 'DAMON_CHROME_EXECUTABLE', 'DAMON_DELAY_RENDER_TIMEOUT_MS']) assert.ok(cfg.includes(api), api);
  assert.ok(!cfg.includes('Config.setTimeoutInMilliseconds('), 'deprecated name');
  const dts = path.join(KIT, 'node_modules', '@remotion', 'cli', 'dist', 'config', 'index.d.ts');
  if (fs.existsSync(dts)) { // the names really exist in the installed Remotion
    const d = fs.readFileSync(dts, 'utf8');
    for (const n of ['setChromeMode', 'setBrowserExecutable', 'setDelayRenderTimeoutInMilliseconds']) assert.ok(d.includes(n), n);
  }
});
