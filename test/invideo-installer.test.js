const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createInvideoInstaller, CappedLog, parseNodeMajor, parseCliVersion, INVIDEO_VERSION, STATUS, ERR } = require('../src/main/invideo-installer');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'invideo-test-'));
const TOOLS = { nodePath: '/fake/node', npmCli: '/fake/npm-cli.js' };

/** Fake spawn: handler(file, args, opts, child) decides what the process does. */
function fakeSpawn(handler, calls = []) {
  return (file, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 1234;
    child.killed = false;
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
    calls.push({ file, args, opts, child });
    setImmediate(() => handler(file, args, opts, child));
    return child;
  };
}

function writeInstalled(dir, version = INVIDEO_VERSION) {
  const pkgDir = path.join(dir, 'node_modules', 'invideo');
  fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'invideo', version, bin: { invideo: 'bin/invideo.js' } }));
  fs.writeFileSync(path.join(pkgDir, 'bin', 'invideo.js'), '#!/usr/bin/env node\n');
}

const isBinProbe = (args) => /invideo\.js$/.test(String(args[0]));
/** Healthy install; binOut/binCode control what `invideo --version` does ('hang' = never answers). */
const okHandler = (dir, { binOut = 'invideo 0.1.3\n', binCode = 0 } = {}) => (file, args, opts, child) => {
  if (isBinProbe(args)) { if (binOut === 'hang') return; child.stdout.emit('data', Buffer.from(binOut)); child.emit('close', binCode); return; }
  if (args.includes('--version')) { child.stdout.emit('data', Buffer.from(args[0] === TOOLS.npmCli ? '10.0.0\n' : 'v20.1.0\n')); child.emit('close', 0); return; }
  writeInstalled(dir);
  child.stdout.emit('data', Buffer.from('added 1 package\n'));
  child.emit('close', 0);
};

test('CappedLog keeps only the tail and reports dropped bytes', () => {
  const l = new CappedLog(10);
  l.append('0123456789'); l.append('ABCDE');
  assert.equal(l.dropped, 5);
  assert.match(l.toString(), /56789ABCDE$/);
});

test('parseNodeMajor', () => {
  assert.equal(parseNodeMajor('v20.1.0\n'), 20);
  assert.equal(parseNodeMajor('nope'), null);
});

test('success: pinned args array, shell false, cwd = app folder, state installed', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const calls = [];
  const inst = createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(okHandler(dir), calls) });
  assert.equal(inst.getState().status, STATUS.NOT_INSTALLED);
  const seen = [];
  inst.subscribe((s) => seen.push(s.status));
  const s = await inst.install();
  assert.equal(s.status, STATUS.INSTALLED);
  assert.equal(s.version, INVIDEO_VERSION);
  assert.ok(seen.includes(STATUS.INSTALLING));
  const npm = calls.find((c) => c.args.includes('install'));
  assert.equal(npm.file, TOOLS.nodePath);
  assert.deepEqual(npm.args.slice(0, 4), [TOOLS.npmCli, 'install', `invideo@${INVIDEO_VERSION}`, '--save-exact']);
  assert.ok(!npm.args.includes('-g') && !npm.args.includes('--global'));
  assert.ok(npm.args.includes('--ignore-scripts'));
  assert.equal(npm.opts.shell, false);
  assert.equal(npm.opts.cwd, dir);
  assert.equal(createInvideoInstaller({ baseDir: dir, locate: () => TOOLS }).getState().status, STATUS.INSTALLED); // detected from disk
});

test('prerequisites: missing node / old node / missing npm', async () => {
  const dir = path.join(tmp(), 'x');
  let r = await createInvideoInstaller({ baseDir: dir, locate: () => ({ nodePath: null, npmCli: null }), spawnFn: fakeSpawn(() => {}) }).install();
  assert.equal(r.status, STATUS.FAILED); assert.equal(r.error.code, ERR.NO_NODE);
  r = await createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn((f, a, o, c) => { c.stdout.emit('data', 'v14.0.0'); c.emit('close', 0); }) }).install();
  assert.equal(r.error.code, ERR.OLD_NODE);
  r = await createInvideoInstaller({ baseDir: dir, locate: () => ({ nodePath: '/n', npmCli: null }), spawnFn: fakeSpawn((f, a, o, c) => { c.stdout.emit('data', 'v20.0.0'); c.emit('close', 0); }) }).install();
  assert.equal(r.error.code, ERR.NO_NPM);
});

test('npm failure => failed and the new folder is removed', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const h = (file, args, opts, child) => {
    if (args.includes('--version')) { child.stdout.emit('data', 'v20.0.0'); child.emit('close', 0); return; }
    child.stderr.emit('data', 'npm ERR! boom'); child.emit('close', 1);
  };
  const r = await createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(h) }).install();
  assert.equal(r.status, STATUS.FAILED); assert.equal(r.error.code, ERR.NPM_FAILED);
  assert.match(r.log, /boom/);
  assert.equal(fs.existsSync(dir), false);
});

test('timeout kills the process', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const calls = [];
  const h = (file, args, opts, child) => { if (args.includes('--version')) { child.stdout.emit('data', 'v20.0.0'); child.emit('close', 0); } /* install hangs */ };
  const r = await createInvideoInstaller({ baseDir: dir, timeoutMs: 50, locate: () => TOOLS, spawnFn: fakeSpawn(h, calls) }).install();
  assert.equal(r.error.code, ERR.TIMEOUT);
  assert.ok(calls.find((c) => c.args.includes('install')).child.killed);
});

test('cancel aborts a running install; a second install() shares the running one', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const calls = [];
  const h = (file, args, opts, child) => { if (args.includes('--version')) { child.stdout.emit('data', 'v20.0.0'); child.emit('close', 0); } };
  const inst = createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(h, calls) });
  assert.equal(inst.cancel(), false);
  const p = inst.install();
  assert.equal(inst.install(), p);
  while (!calls.some((c) => c.args.includes('install'))) await new Promise((r) => setImmediate(r));
  assert.equal(inst.cancel(), true);
  const r = await p;
  assert.equal(r.status, STATUS.FAILED); assert.equal(r.error.code, ERR.CANCELLED);
  assert.equal(inst.isRunning(), false);
});

test('log output is capped', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const h = (file, args, opts, child) => {
    if (isBinProbe(args)) { child.stdout.emit('data', 'invideo 0.1.3'); child.emit('close', 0); return; }
    if (args.includes('--version')) { child.stdout.emit('data', 'v20.0.0'); child.emit('close', 0); return; }
    for (let i = 0; i < 100; i++) child.stdout.emit('data', Buffer.alloc(1000, 'a'));
    writeInstalled(dir); child.emit('close', 0);
  };
  const r = await createInvideoInstaller({ baseDir: dir, maxLogBytes: 2000, locate: () => TOOLS, spawnFn: fakeSpawn(h) }).install();
  assert.equal(r.status, STATUS.INSTALLED);
  assert.ok(r.log.length < 2200);
  assert.ok(r.logDropped > 90000);
});

test('relative baseDir is refused', async () => {
  const r = await createInvideoInstaller({ baseDir: 'relative/dir', locate: () => TOOLS, spawnFn: fakeSpawn(() => {}) }).install();
  assert.equal(r.error.code, ERR.BAD_DIR);
});

test('wrong version on disk is not "installed"', () => {
  const dir = tmp();
  writeInstalled(dir, '0.0.9');
  assert.equal(createInvideoInstaller({ baseDir: dir, locate: () => TOOLS }).getState().status, STATUS.NOT_INSTALLED);
});

test('parseCliVersion', () => {
  assert.equal(parseCliVersion('invideo 0.1.3\n'), '0.1.3');
  assert.equal(parseCliVersion('0.1.3'), '0.1.3');
  assert.equal(parseCliVersion('hello'), null);
});

test('verify: runs `node <bin> --version` without a shell and records it in the log', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const calls = [];
  const r = await createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(okHandler(dir), calls) }).install();
  assert.equal(r.status, STATUS.INSTALLED);
  const probe = calls.find((c) => isBinProbe(c.args));
  assert.equal(probe.file, TOOLS.nodePath);
  assert.equal(probe.args[1], '--version');
  assert.equal(probe.opts.shell, false);
  assert.match(r.log, /\[verify\] invideo --version -> exit 0: invideo 0\.1\.3/);
});

test('verify: command exits non-zero => verify-not-runnable, folder removed', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const r = await createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(okHandler(dir, { binOut: 'Error: boom', binCode: 1 })) }).install();
  assert.equal(r.status, STATUS.FAILED); assert.equal(r.error.code, ERR.NOT_RUNNABLE);
  assert.equal(fs.existsSync(dir), false);
});

test('verify: a hung command is killed when the install is cancelled', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const calls = [];
  const inst = createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(okHandler(dir, { binOut: 'hang' }), calls) });
  const p = inst.install();
  while (!calls.some((c) => isBinProbe(c.args))) await new Promise((r) => setImmediate(r));
  inst.cancel();
  const r = await p;
  assert.equal(r.status, STATUS.FAILED); assert.equal(r.error.code, ERR.CANCELLED);
  assert.ok(calls.find((c) => isBinProbe(c.args)).child.killed);
});

test('verify: unrecognisable output => verify-bad-output', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const r = await createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(okHandler(dir, { binOut: 'hello world\n' })) }).install();
  assert.equal(r.error.code, ERR.BAD_OUTPUT);
});

test('verify: a different version printed => verify-version-mismatch', async () => {
  const dir = path.join(tmp(), 'invideo-cli');
  const r = await createInvideoInstaller({ baseDir: dir, locate: () => TOOLS, spawnFn: fakeSpawn(okHandler(dir, { binOut: 'invideo 9.9.9\n' })) }).install();
  assert.equal(r.error.code, ERR.VERSION_MISMATCH);
});

test('agentEnv: {} until installed, then DAMON_INVIDEO_BIN + .bin first on PATH (key casing kept)', () => {
  const dir = tmp();
  const inst = createInvideoInstaller({ baseDir: dir, spawnFn: fakeSpawn(() => {}), locate: () => TOOLS });
  assert.deepEqual(inst.agentEnv({ PATH: '/usr/bin' }), {});
  writeInstalled(dir);
  inst.refresh();
  const bin = path.join(dir, 'node_modules', 'invideo', 'bin', 'invideo.js');
  const env = inst.agentEnv({ PATH: '/usr/bin' });
  assert.equal(env.DAMON_INVIDEO_BIN, bin);
  assert.equal(env.PATH, `${path.join(dir, 'node_modules', '.bin')}${path.delimiter}/usr/bin`);
  const win = inst.agentEnv({ Path: '/win/x' });
  assert.ok(win.Path.startsWith(path.join(dir, 'node_modules', '.bin')) && !('PATH' in win));
});
