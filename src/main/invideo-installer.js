const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { scrubbedEnv } = require('./installer');

/**
 * Installs the official invideo CLI (npm package "invideo") for the app, main process only.
 *
 * States: not-installed -> installing -> installed | failed   (cancel => failed with error.code "cancelled").
 * Safety rules:
 *   - the package and version are pinned in code (INVIDEO_PACKAGE@INVIDEO_VERSION, --save-exact); nothing from the
 *     renderer / an agent reaches the command line;
 *   - it is installed ONLY into the app's own folder (<baseDir>, e.g. <userData>/invideo-cli), never with -g;
 *   - processes are started with spawn(file, argsArray) and shell:false: node is run directly on npm-cli.js
 *     (no npm.cmd / cmd.exe, so no shell string is ever built);
 *   - every install has a timeout, can be cancelled (AbortSignal-style via cancel()), and its log is a capped tail;
 *   - prerequisites (Node >= MIN_NODE_MAJOR and npm) are checked first and reported with a clear error code.
 */

const INVIDEO_PACKAGE = 'invideo';
const INVIDEO_VERSION = '0.1.3';
const MIN_NODE_MAJOR = 16; // engines.node of invideo@0.1.3 is ">=16"
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 15 * 1000;
const MAX_LOG_BYTES = 32 * 1024; // the install log keeps only the last 32 KB

const STATUS = Object.freeze({ NOT_INSTALLED: 'not-installed', INSTALLING: 'installing', INSTALLED: 'installed', FAILED: 'failed' });
const ERR = Object.freeze({
  NO_NODE: 'node-missing', OLD_NODE: 'node-too-old', NO_NPM: 'npm-missing', NPM_FAILED: 'npm-failed',
  TIMEOUT: 'timeout', CANCELLED: 'cancelled', VERIFY: 'verify-failed', NOT_RUNNABLE: 'verify-not-runnable', BAD_OUTPUT: 'verify-bad-output', VERSION_MISMATCH: 'verify-version-mismatch', SPAWN: 'spawn-failed', BAD_DIR: 'bad-install-dir',
});

class InstallError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Keeps only the last `max` bytes of what is appended; remembers how much was dropped. */
class CappedLog {
  constructor(max = MAX_LOG_BYTES) { this.max = max; this.buf = Buffer.alloc(0); this.dropped = 0; }
  append(chunk) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    let all = Buffer.concat([this.buf, b]);
    if (all.length > this.max) { this.dropped += all.length - this.max; all = all.subarray(all.length - this.max); }
    this.buf = all;
  }
  toString() {
    const t = this.buf.toString('utf8');
    return this.dropped ? `…(${this.dropped} earlier bytes dropped)\n${t}` : t;
  }
}

/** Finds a file named one of `names` in the PATH folders (no shell, no `where`). Returns an absolute path or null. */
function findOnPath(names, envPath = process.env.PATH || process.env.Path || '') {
  for (const dir of String(envPath).split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = path.join(dir.replace(/^"|"$/g, ''), n);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
  }
  return null;
}

/** Locates { nodePath, npmCli } without a shell. Either can be null. */
function locateTools({ platform = process.platform, envPath } = {}) {
  const win = platform === 'win32';
  const nodePath = findOnPath(win ? ['node.exe'] : ['node'], envPath);
  let npmCli = null;
  const tryCli = (p) => { try { if (!npmCli && fs.statSync(p).isFile()) npmCli = p; } catch { /* next */ } };
  if (nodePath) {
    const dirs = [path.dirname(nodePath)];
    try { dirs.push(path.dirname(fs.realpathSync(nodePath))); } catch { /* ignore */ }
    for (const d of dirs) {
      tryCli(path.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js')); // Windows installer layout
      tryCli(path.join(d, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')); // unix layout
    }
  }
  if (!npmCli) { // npm shim on PATH that is a symlink to npm-cli.js (nvm, homebrew, linux packages)
    const shim = findOnPath(win ? ['npm-cli.js'] : ['npm'], envPath);
    if (shim) { try { const real = fs.realpathSync(shim); if (/npm-cli\.js$/i.test(real)) tryCli(real); } catch { /* ignore */ } }
  }
  return { nodePath, npmCli };
}

function parseNodeMajor(out) {
  const m = /v?(\d+)\.(\d+)\.(\d+)/.exec(String(out || ''));
  return m ? Number(m[1]) : null;
}

/** First x.y.z in the output of `invideo --version` (e.g. "invideo 0.1.3"), or null. */
function parseCliVersion(out) {
  const m = /\b(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.-]+)?\b/.exec(String(out || ''));
  return m ? m[1] : null;
}

/**
 * Runs file+args (shell:false). Resolves { code, out, timedOut, aborted }; never rejects.
 * Output is appended to `log` (capped) and also returned (capped) for short probes.
 */
function run(spawnFn, file, args, { cwd, env, timeoutMs, signal, log } = {}) {
  return new Promise((resolve) => {
    const own = log || new CappedLog(4096);
    let child;
    let done = false;
    let timedOut = false;
    let aborted = false;
    let timer = null;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ code, out: own.toString(), timedOut, aborted });
    };
    const kill = () => {
      if (!child) return;
      try {
        if (process.platform === 'win32' && child.pid) { // npm spawns children: kill the whole tree (args array, no shell)
          spawnFn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', shell: false }).on('error', () => {});
        }
        child.kill();
      } catch { /* already gone */ }
    };
    function onAbort() { aborted = true; kill(); finish(-1); }
    try {
      child = spawnFn(file, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) { own.append(err.message); finish(-1); return; }
    if (signal) { if (signal.aborted) { onAbort(); return; } signal.addEventListener('abort', onAbort); }
    if (timeoutMs) timer = setTimeout(() => { timedOut = true; kill(); finish(-1); }, timeoutMs);
    if (child.stdout) child.stdout.on('data', (d) => own.append(d));
    if (child.stderr) child.stderr.on('data', (d) => own.append(d));
    child.on('error', (err) => { own.append(`\n${err.message}`); finish(-1); });
    child.on('close', (code) => finish(code == null ? -1 : code));
  });
}

/**
 * @param {{ baseDir:string, spawnFn?:Function, locate?:Function, timeoutMs?:number, maxLogBytes?:number, env?:object }} opts
 *   baseDir: the app's own folder for the CLI (must be an absolute path); spawnFn/locate are injectable for tests.
 */
function createInvideoInstaller(opts = {}) {
  const baseDir = opts.baseDir && path.isAbsolute(opts.baseDir) ? path.resolve(opts.baseDir) : null;
  const spawnFn = opts.spawnFn || spawn;
  const locate = opts.locate || locateTools;
  const timeoutMs = opts.timeoutMs || INSTALL_TIMEOUT_MS;
  const maxLogBytes = opts.maxLogBytes || MAX_LOG_BYTES;
  const listeners = new Set();

  let state = { status: STATUS.NOT_INSTALLED, pinnedVersion: INVIDEO_VERSION, step: '', version: null, binPath: null, installDir: baseDir, error: null, log: '', logDropped: 0 };
  let current = null; // { promise, controller }

  const snapshot = () => ({ ...state, error: state.error ? { ...state.error } : null });
  const emit = () => { const s = snapshot(); for (const l of listeners) { try { l(s); } catch { /* listener bug must not break the install */ } } };
  const set = (patch) => { state = { ...state, ...patch }; emit(); };

  /** Reads the install on disk: installed only when the pinned version and its bin file are really there. */
  function inspectDisk() {
    if (!baseDir) return null;
    const pkgDir = path.join(baseDir, 'node_modules', INVIDEO_PACKAGE);
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
      if (pkg.version !== INVIDEO_VERSION) return null;
      const rel = typeof pkg.bin === 'string' ? pkg.bin : (pkg.bin && pkg.bin[INVIDEO_PACKAGE]);
      if (!rel) return null;
      const bin = path.resolve(pkgDir, String(rel));
      const relCheck = path.relative(pkgDir, bin);
      if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null;
      if (!fs.statSync(bin).isFile()) return null;
      return { version: pkg.version, binPath: bin };
    } catch { return null; }
  }

  /** Re-reads the disk and updates the state (not while an install is running). */
  function refresh() {
    if (current) return snapshot();
    const found = inspectDisk();
    if (found) state = { ...state, status: STATUS.INSTALLED, step: '', version: found.version, binPath: found.binPath, error: null };
    else if (state.status === STATUS.INSTALLED) state = { ...state, status: STATUS.NOT_INSTALLED, version: null, binPath: null };
    emit();
    return snapshot();
  }

  /** Checks Node and npm. Resolves { nodePath, npmCli, nodeVersion } or throws InstallError. */
  async function checkPrerequisites(env, signal) {
    const { nodePath, npmCli } = locate();
    if (!nodePath) throw new InstallError(ERR.NO_NODE, 'Node.js was not found on PATH. Install it from https://nodejs.org/ (it includes npm), then try again.');
    const v = await run(spawnFn, nodePath, ['--version'], { env, timeoutMs: PROBE_TIMEOUT_MS, signal });
    if (v.aborted) throw new InstallError(ERR.CANCELLED, 'Cancelled.');
    const major = v.code === 0 ? parseNodeMajor(v.out) : null;
    if (major == null) throw new InstallError(ERR.NO_NODE, 'Node.js was found but could not be run.');
    if (major < MIN_NODE_MAJOR) throw new InstallError(ERR.OLD_NODE, `Node.js ${MIN_NODE_MAJOR} or newer is required (found ${v.out.trim()}).`);
    if (!npmCli) throw new InstallError(ERR.NO_NPM, 'npm was not found next to Node.js. Reinstall Node.js from https://nodejs.org/ (it includes npm).');
    const n = await run(spawnFn, nodePath, [npmCli, '--version'], { env, timeoutMs: PROBE_TIMEOUT_MS, signal });
    if (n.aborted) throw new InstallError(ERR.CANCELLED, 'Cancelled.');
    if (n.code !== 0) throw new InstallError(ERR.NO_NPM, 'npm was found but could not be run.');
    return { nodePath, npmCli, nodeVersion: v.out.trim() };
  }

  async function doInstall(signal) {
    if (!baseDir) throw new InstallError(ERR.BAD_DIR, 'The install folder is not configured.');
    const env = { ...scrubbedEnv(), ...(opts.env || {}) };
    const log = new CappedLog(maxLogBytes);
    const syncLog = () => { state = { ...state, log: log.toString(), logDropped: log.dropped }; };

    set({ step: 'prerequisites' });
    const { nodePath, npmCli, nodeVersion } = await checkPrerequisites(env, signal);
    log.append(`node ${nodeVersion}\n`);

    set({ step: 'preparing' });
    const hadInstall = !!inspectDisk();
    fs.mkdirSync(baseDir, { recursive: true });
    const pj = path.join(baseDir, 'package.json');
    if (!fs.existsSync(pj)) fs.writeFileSync(pj, JSON.stringify({ name: 'damon-invideo-cli', version: '0.0.0', private: true }, null, 2));

    set({ step: 'installing' });
    // The only npm command line this module can ever build. cwd = our own folder, so nothing is global.
    const args = [npmCli, 'install', `${INVIDEO_PACKAGE}@${INVIDEO_VERSION}`, '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', '--no-update-notifier'];
    const tick = setInterval(() => { syncLog(); emit(); }, 500); // throttled progress for the UI
    let r;
    try { r = await run(spawnFn, nodePath, args, { cwd: baseDir, env, timeoutMs, signal, log }); } finally { clearInterval(tick); syncLog(); }

    const cleanup = () => { if (!hadInstall) { try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ } } };
    if (r.aborted) { cleanup(); throw new InstallError(ERR.CANCELLED, 'Installation cancelled.'); }
    if (r.timedOut) { cleanup(); throw new InstallError(ERR.TIMEOUT, `Installation timed out after ${Math.round(timeoutMs / 1000)}s.`); }
    if (r.code !== 0) { cleanup(); throw new InstallError(ERR.NPM_FAILED, `npm install failed (exit ${r.code}). See the log.`); }

    set({ step: 'verifying' });
    const found = inspectDisk();
    if (!found) { cleanup(); throw new InstallError(ERR.VERIFY, `The installed package does not match ${INVIDEO_PACKAGE}@${INVIDEO_VERSION}.`); }

    // Run the installed CLI once: `node <bin> --version` (array args, no shell, short timeout) must print the pinned version.
    const v = await run(spawnFn, nodePath, [found.binPath, '--version'], { cwd: baseDir, env, timeoutMs: PROBE_TIMEOUT_MS, signal });
    log.append(`\n[verify] invideo --version -> exit ${v.code}: ${v.out.trim().slice(0, 200)}\n`);
    syncLog();
    if (v.aborted) { cleanup(); throw new InstallError(ERR.CANCELLED, 'Installation cancelled.'); }
    if (v.timedOut) { cleanup(); throw new InstallError(ERR.NOT_RUNNABLE, 'The installed invideo command did not answer to --version in time.'); }
    if (v.code !== 0) { cleanup(); throw new InstallError(ERR.NOT_RUNNABLE, `The installed invideo command could not run (exit ${v.code}).`); }
    const reported = parseCliVersion(v.out);
    if (!reported) { cleanup(); throw new InstallError(ERR.BAD_OUTPUT, 'invideo --version printed no recognisable version.'); }
    if (reported !== INVIDEO_VERSION) { cleanup(); throw new InstallError(ERR.VERSION_MISMATCH, `invideo --version reports ${reported}, expected ${INVIDEO_VERSION}.`); }
    return found;
  }

  /** Starts the install (or returns the running one). Resolves the final state; never rejects. */
  function install() {
    if (current) return current.promise;
    const controller = new AbortController();
    set({ status: STATUS.INSTALLING, step: 'prerequisites', error: null, log: '', logDropped: 0 });
    const promise = (async () => {
      try {
        const found = await doInstall(controller.signal);
        set({ status: STATUS.INSTALLED, step: '', version: found.version, binPath: found.binPath, error: null });
      } catch (err) {
        const code = err instanceof InstallError ? err.code : ERR.SPAWN;
        set({ status: STATUS.FAILED, step: '', error: { code, message: err.message || String(err) } });
      } finally { current = null; }
      return snapshot();
    })();
    current = { promise, controller };
    return promise;
  }

  /** Aborts a running install (kills the npm process tree). Returns false when nothing is running. */
  function cancel() {
    if (!current) return false;
    current.controller.abort();
    return true;
  }

  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }

  /**
   * Env for the `video` agent so it finds the app's pinned CLI (prompt A2): DAMON_INVIDEO_BIN = absolute path of the CLI script and
   * <baseDir>/node_modules/.bin in front of PATH (npm's own invideo / invideo.cmd shims). {} when the CLI is not installed.
   * The PATH key keeps the casing already present in `baseEnv` (Windows spreads process.env as "Path").
   */
  function agentEnv(baseEnv = process.env) {
    if (!baseDir || state.status !== STATUS.INSTALLED || !state.binPath) return {};
    const key = Object.keys(baseEnv).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    const binDir = path.join(baseDir, 'node_modules', '.bin');
    const old = baseEnv[key];
    return { DAMON_INVIDEO_BIN: state.binPath, [key]: old ? `${binDir}${path.delimiter}${old}` : binDir };
  }

  refresh();
  return { getState: snapshot, refresh, install, cancel, subscribe, agentEnv, isRunning: () => !!current };
}

module.exports = {
  createInvideoInstaller, locateTools, findOnPath, parseNodeMajor, parseCliVersion, CappedLog, InstallError,
  INVIDEO_PACKAGE, INVIDEO_VERSION, MIN_NODE_MAJOR, INSTALL_TIMEOUT_MS, MAX_LOG_BYTES, STATUS, ERR,
};
