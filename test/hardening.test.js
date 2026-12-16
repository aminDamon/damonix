const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

const { isAppUrl, hardenWebContents, hardenSession, installCrashHandlers } = require('../src/main/hardening');
const { checkTools } = require('../src/main/startup-check');

const rendererDir = path.resolve(__dirname, 'fixtures', 'renderer-dist');

function fakeContents() {
  const ee = new EventEmitter();
  ee.setWindowOpenHandler = (fn) => { ee.openHandler = fn; };
  return ee;
}

test('isAppUrl: dev origin or a file inside the renderer dist only', () => {
  assert.ok(isAppUrl('http://127.0.0.1:5173/#/x', { devOrigin: 'http://127.0.0.1:5173', rendererDir }));
  assert.ok(!isAppUrl('https://evil.example.com', { devOrigin: 'http://127.0.0.1:5173', rendererDir }));
  const inside = require('url').pathToFileURL(path.join(rendererDir, 'index.html')).href;
  const outside = require('url').pathToFileURL(path.join(rendererDir, '..', 'secret.html')).href;
  assert.ok(isAppUrl(inside, { devOrigin: null, rendererDir }));
  assert.ok(!isAppUrl(outside, { devOrigin: null, rendererDir }));
  assert.ok(!isAppUrl('https://evil.example.com', { devOrigin: null, rendererDir }));
  assert.ok(!isAppUrl('not a url', { devOrigin: null, rendererDir }));
});

test('hardenWebContents: new windows denied, web links go to the browser, foreign navigation blocked', () => {
  const opened = [];
  const shell = { openExternal: (u) => { opened.push(u); return Promise.resolve(); } };
  const c = fakeContents();
  hardenWebContents(c, { shell, devOrigin: null, rendererDir });

  assert.deepStrictEqual(c.openHandler({ url: 'https://example.com/a' }), { action: 'deny' });
  assert.deepStrictEqual(c.openHandler({ url: 'file:///C:/Windows/system32/calc.exe' }), { action: 'deny' });
  assert.deepStrictEqual(opened, ['https://example.com/a']);

  const nav = (url) => { let prevented = false; c.emit('will-navigate', { preventDefault: () => { prevented = true; } }, url); return prevented; };
  const inside = require('url').pathToFileURL(path.join(rendererDir, 'index.html')).href;
  assert.strictEqual(nav(inside), false);
  assert.strictEqual(nav('https://evil.example.com/x'), true);
  assert.strictEqual(nav('file:///C:/secret.txt'), true);
  assert.deepStrictEqual(opened, ['https://example.com/a', 'https://evil.example.com/x']);

  let attachPrevented = false;
  c.emit('will-attach-webview', { preventDefault: () => { attachPrevented = true; } });
  assert.ok(attachPrevented);
});

test('installCrashHandlers: logs both kinds, shows one error box, never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-crash-'));
  const proc = new EventEmitter();
  const shown = [];
  const origErr = console.error;
  console.error = () => {};
  try {
    const { logFile } = installCrashHandlers({ logDir: dir, showError: (t, b) => shown.push([t, b]), proc });
    proc.emit('uncaughtException', new Error('boom'));
    proc.emit('uncaughtException', new Error('boom2'));
    proc.emit('unhandledRejection', 'plain reason');
    const log = fs.readFileSync(logFile, 'utf8');
    assert.match(log, /uncaughtException: Error: boom/);
    assert.match(log, /uncaughtException: Error: boom2/);
    assert.match(log, /unhandledRejection: plain reason/);
    assert.strictEqual(shown.length, 1);
  } finally { console.error = origErr; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkTools: reports only what is missing, with a hint; the codex CLI only matters for the codex provider', async () => {
  const have = new Set(['claude', 'node', 'npm', 'git']);
  const which = async (c) => have.has(c);
  const missing = await checkTools({ which, platform: 'win32' });
  assert.deepStrictEqual(missing.map((m) => m.id).sort(), ['npx', 'python']);
  assert.ok(missing.every((m) => m.hint.length > 10 && m.affects));
  assert.deepStrictEqual((await checkTools({ which: async (c) => c !== 'git', platform: 'win32' })).map((m) => m.id), ['git']);
  // API-key providers need neither the claude nor the codex CLI
  assert.deepStrictEqual(await checkTools({ which: async (c) => c !== 'claude' && c !== 'codex', platform: 'win32', provider: 'anthropic' }), []);

  const all = new Set(['claude', 'node', 'npm', 'npx', 'py', 'git']);
  assert.deepStrictEqual(await checkTools({ which: async (c) => all.has(c), platform: 'win32' }), []);

  const codex = await checkTools({ which: async (c) => all.has(c), platform: 'win32', provider: 'codex' });
  assert.deepStrictEqual(codex.map((m) => m.id), ['codex']);
  // custom binary names are honoured
  assert.deepStrictEqual(await checkTools({ which: async (c) => c === 'node' || c === 'npm' || c === 'npx' || c === 'my-claude' || c === 'python3' || c === 'git', platform: 'linux', claudeBin: 'my-claude' }), []);
});

test('hardenSession: every permission is denied except clipboard-sanitized-write', () => {
  let req, chk;
  hardenSession({ setPermissionRequestHandler: (h) => { req = h; }, setPermissionCheckHandler: (h) => { chk = h; } });
  const ask = (p) => { let r; req(null, p, (v) => { r = v; }); return r; };
  assert.equal(ask('media'), false);
  assert.equal(ask('geolocation'), false);
  assert.equal(ask('notifications'), false);
  assert.equal(ask('clipboard-sanitized-write'), true);
  assert.equal(chk(null, 'clipboard-read'), false);
  assert.equal(chk(null, 'clipboard-sanitized-write'), true);
});
