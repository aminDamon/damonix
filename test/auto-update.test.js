const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { setupAutoUpdate, checkFeedUrl, readFeedUrl } = require('../src/main/auto-update');

const tick = () => new Promise((r) => setTimeout(r, 15));
const quiet = { info() {}, warn() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'damon-upd-'));

function make(opts = {}) {
  const au = new EventEmitter();
  au.checks = 0; au.quit = null;
  au.checkForUpdates = opts.check || (() => { au.checks++; return Promise.resolve(); });
  au.quitAndInstall = (...a) => { au.quit = a; };
  const dir = tmp();
  const sent = [];
  const ctl = setupAutoUpdate({
    app: { isPackaged: true }, updater: au, log: quiet, platform: 'win32', env: {}, feedUrl: 'https://updates.example.com/damonix',
    logFile: path.join(dir, 'update.log'), killFile: path.join(dir, 'update-disabled'), startupDelayMs: 0, startupJitterMs: 0,
    send: (s) => sent.push(s), ...opts.setup,
  });
  return { au, ctl, sent, dir };
}

test('not packaged: no-op (null)', () => {
  assert.strictEqual(setupAutoUpdate({ app: { isPackaged: false }, updater: new EventEmitter(), env: {} }), null);
});

test('feed URL policy: https only, http only for loopback in dev', () => {
  assert.ok(checkFeedUrl('https://u.example.com/x').ok);
  assert.ok(!checkFeedUrl('http://u.example.com/x').ok);
  assert.ok(!checkFeedUrl('http://localhost:4180').ok); // packaged/prod: even loopback http refused
  assert.ok(checkFeedUrl('http://localhost:4180', { allowLoopbackHttp: true }).ok);
  assert.ok(checkFeedUrl('http://127.0.0.1:4180', { allowLoopbackHttp: true }).ok);
  assert.ok(!checkFeedUrl('http://evil.example.com', { allowLoopbackHttp: true }).ok);
  assert.ok(!checkFeedUrl('').ok);
  assert.ok(!checkFeedUrl('ftp://x.example.com').ok);
});

test('readFeedUrl reads url from app-update.yml', () => {
  const dir = tmp(); const f = path.join(dir, 'app-update.yml');
  fs.writeFileSync(f, 'provider: generic\nurl: https://u.example.com/damonix\nchannel: latest\n');
  assert.strictEqual(readFeedUrl(f), 'https://u.example.com/damonix');
  assert.strictEqual(readFeedUrl(path.join(dir, 'missing.yml')), '');
});

test('disabled (no checks, no updater touched) for non-https feed, non-Windows platform, kill switch', async () => {
  for (const setup of [{ feedUrl: 'http://u.example.com' }, { platform: 'darwin' }, { platform: 'linux' }, { env: { DAMON_UPDATE_DISABLED: '1' } }, { feedUrl: '' }]) {
    const { au, ctl, sent } = make({ setup });
    await tick();
    assert.strictEqual(au.checks, 0, JSON.stringify(setup));
    assert.strictEqual(ctl.getStatus().state, 'disabled');
    assert.strictEqual(sent[0].state, 'disabled');
    assert.deepStrictEqual(ctl.install(), { ok: false, error: 'updates disabled' });
    assert.strictEqual((await ctl.check(true)).state, 'disabled');
  }
  const dir = tmp(); fs.writeFileSync(path.join(dir, 'flag'), '');
  assert.strictEqual(make({ setup: { killFile: path.join(dir, 'flag') } }).ctl.getStatus().state, 'disabled');
});

test('policy flags, no cert verify proc, scheduled startup check, file log', async () => {
  const { au, ctl, dir } = make();
  assert.strictEqual(au.autoDownload, true);
  assert.strictEqual(au.autoInstallOnAppQuit, true);
  assert.strictEqual(au.allowDowngrade, true);
  assert.strictEqual(typeof au.setCertificateVerifyProc, 'undefined');
  assert.strictEqual(au.checks, 0); // not synchronous: delayed by the startup timer
  await tick();
  assert.strictEqual(au.checks, 1);
  au.logger.info('hello');
  assert.match(fs.readFileSync(path.join(dir, 'update.log'), 'utf8'), /hello/);
  ctl.stop();
});

test('automatic check failure is silent: logged to file, no error state, no throw', async () => {
  const { au, ctl, sent, dir } = make({ check: () => { const e = new Error('ECONNREFUSED'); setImmediate(() => au.emit('error', e)); return Promise.reject(e); } });
  await tick();
  assert.ok(sent.every((s) => s.state !== 'error'));
  assert.strictEqual(ctl.getStatus().state, 'idle');
  assert.match(fs.readFileSync(path.join(dir, 'update.log'), 'utf8'), /ECONNREFUSED/);
  ctl.stop();
});

test('manual check failure surfaces the error in status (Settings), still no throw', async () => {
  let au0;
  const { au, ctl } = make({ check: () => { const e = new Error('ECONNREFUSED'); setImmediate(() => au0.emit('error', e)); return Promise.reject(e); }, setup: { startupDelayMs: 3600000 } });
  au0 = au;
  const st = await ctl.check(true);
  assert.strictEqual(st.state, 'error');
  assert.match(st.error, /ECONNREFUSED/);
  ctl.stop();
});

test('status flow: available -> progress -> downloaded; install only after download, silent quitAndInstall(true, true)', async () => {
  const { au, ctl, sent } = make({ setup: { startupDelayMs: 3600000 } });
  assert.deepStrictEqual(ctl.install(), { ok: false, error: 'no update downloaded' });
  au.emit('update-available', { version: '1.2.3' });
  au.emit('download-progress', { percent: 41.6, bytesPerSecond: 100 });
  assert.strictEqual(ctl.getStatus().state, 'downloading');
  assert.strictEqual(ctl.getStatus().percent, 42);
  assert.deepStrictEqual(ctl.install(), { ok: false, error: 'no update downloaded' });
  await tick();
  assert.strictEqual(au.quit, null);
  au.emit('update-downloaded', { version: '1.2.3' });
  assert.strictEqual(sent[sent.length - 1].state, 'downloaded');
  assert.deepStrictEqual(ctl.install(), { ok: true });
  await tick();
  assert.deepStrictEqual(au.quit, [true, true]);
  ctl.stop();
});

test('check is skipped while an update is downloading/downloaded', async () => {
  const { au, ctl } = make({ setup: { startupDelayMs: 3600000 } });
  au.emit('update-available', { version: '2.0.0' });
  await ctl.check(true);
  assert.strictEqual(au.checks, 0);
  ctl.stop();
});
