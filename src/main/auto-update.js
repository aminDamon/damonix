// Auto-update via electron-updater against the self-hosted generic feed (electron-builder.yml `publish.url`, served by
// server/src/update-routes.js). Only runs in a packaged build (or with DAMON_UPDATE_DEV=1).
//
// Policy (decided, do not weaken without an ADR):
//  - Trust = HTTPS + the sha512 from latest.yml that electron-updater verifies. NO certificate pinning / setCertificateVerifyProc.
//  - The feed URL must be https. http is accepted only for a loopback host in dev mode (DAMON_UPDATE_DEV=1). Otherwise
//    the updater stays disabled (state 'disabled').
//  - Windows only. macOS/Linux are NOT supported: there is no Apple signing/notarization, and auto-update on macOS
//    requires a signed app. See the "no code signing" risk note below.
//  - autoDownload + autoInstallOnAppQuit are true. The silent install-and-restart (quitAndInstall(true, true)) only
//    ever runs from install(), which the renderer calls on a user click in the update banner.
//  - Every automatic failure (server down, bad yml, timeout) is written to <userData>/logs/update.log and swallowed: no
//    dialog, no crash, no UI error. Only a user-initiated "Check for updates" shows an error.
//
// RISK (no code signing): the Windows installer is not Authenticode-signed (no publisherName), so electron-updater only
// checks the sha512 in latest.yml, which comes from the same server as the installer. Whoever controls the update server
// (or its TLS) can ship arbitrary code to every client. The server and its upload path therefore are the trust anchor.
// SmartScreen also warns on a first manual download of an unsigned installer.
const fs = require('fs');
const path = require('path');

const FIRST_CHECK_DELAY_MS = 45 * 1000; // let the app finish starting before touching the network
const FIRST_CHECK_JITTER_MS = 30 * 1000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const CHECK_INTERVAL_JITTER_MS = 30 * 60 * 1000; // spreads clients so they do not hit the server at the same second
const LOG_MAX_BYTES = 512 * 1024;
const SUPPORTED_PLATFORM = 'win32';

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

// { ok:true } or { ok:false, reason } for the feed URL. https always; http only for loopback and only when allowLoopbackHttp (dev).
function checkFeedUrl(url, { allowLoopbackHttp = false } = {}) {
  let u;
  try { u = new URL(String(url || '')); } catch { return { ok: false, reason: 'feed URL missing or invalid' }; }
  if (u.protocol === 'https:') return { ok: true };
  if (u.protocol === 'http:' && allowLoopbackHttp && isLoopbackHost(u.hostname)) return { ok: true };
  return { ok: false, reason: 'feed URL is not https' };
}

// `url:` from resources/app-update.yml (written by electron-builder from publish.url).
function readFeedUrl(file, fsImpl = fs) {
  try {
    const m = /^url:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m.exec(fsImpl.readFileSync(file, 'utf8'));
    return m ? m[1] : '';
  } catch { return ''; }
}

// File logger: appends, rotates to <file>.old above LOG_MAX_BYTES, never throws. Also mirrors to `mirror` (console).
function createFileLogger(file, { mirror, fsImpl = fs, now = () => new Date() } = {}) {
  const write = (level, args) => {
    const line = `${now().toISOString()} ${level} ${args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    if (file) {
      try {
        fsImpl.mkdirSync(path.dirname(file), { recursive: true });
        try { if (fsImpl.statSync(file).size > LOG_MAX_BYTES) fsImpl.renameSync(file, `${file}.old`); } catch { /* no file yet */ }
        fsImpl.appendFileSync(file, line);
      } catch { /* logging must never break the updater */ }
    }
    try { if (mirror && mirror[level]) mirror[level](...args); } catch { /* ignore */ }
  };
  return { info: (...a) => write('info', a), warn: (...a) => write('warn', a), error: (...a) => write('error', a), debug: (...a) => write('info', a) };
}

// Returns null when not packaged (and not DAMON_UPDATE_DEV). Otherwise a controller { check(manual), install(), getStatus(), stop() }.
// A controller whose state is 'disabled' is returned when the platform/feed/kill-switch forbids updates.
function setupAutoUpdate({
  app, getWindow, send = () => {}, updater, log = console, env = process.env, platform = process.platform, fsImpl = fs,
  feedUrl, logFile, killFile, startupDelayMs = FIRST_CHECK_DELAY_MS, startupJitterMs = FIRST_CHECK_JITTER_MS,
  intervalMs = CHECK_INTERVAL_MS, intervalJitterMs = CHECK_INTERVAL_JITTER_MS, random = Math.random,
}) {
  const devMode = env.DAMON_UPDATE_DEV === '1';
  if (!app.isPackaged && !devMode) return null;

  const userData = typeof app.getPath === 'function' ? app.getPath('userData') : '';
  const logger = createFileLogger(logFile !== undefined ? logFile : userData && path.join(userData, 'logs', 'update.log'), { mirror: log, fsImpl });

  let status = { state: 'idle' };
  const publish = (patch) => {
    status = { ...patch, checkedAt: status.checkedAt };
    try { send(status); } catch { /* renderer gone */ }
    return status;
  };
  const disabled = (reason) => {
    logger.warn('[update] disabled:', reason);
    publish({ state: 'disabled', reason });
    return {
      check: async () => status, install: () => ({ ok: false, error: 'updates disabled' }), getStatus: () => status, stop() {},
    };
  };

  // 1. Scope: Windows only (no macOS signing/notarization, no Linux target).
  if (platform !== SUPPORTED_PLATFORM) return disabled(`auto-update supports Windows only (platform: ${platform})`);
  // 2. Local kill switch: env var or a flag file in userData (the server-side switch is update-routes.js KILL_SWITCH).
  const flag = killFile !== undefined ? killFile : userData && path.join(userData, 'update-disabled');
  if (env.DAMON_UPDATE_DISABLED === '1' || (flag && fsImpl.existsSync(flag))) return disabled('updates switched off (DAMON_UPDATE_DISABLED / update-disabled flag)');
  // 3. HTTPS-only feed.
  const url = feedUrl !== undefined ? feedUrl : (devMode ? env.DAMON_UPDATE_URL : readFeedUrl(path.join(process.resourcesPath || '', 'app-update.yml'), fsImpl));
  const verdict = checkFeedUrl(url, { allowLoopbackHttp: devMode });
  if (!verdict.ok) return disabled(verdict.reason);

  let au = updater;
  if (!au) {
    try { ({ autoUpdater: au } = require('electron-updater')); } catch (err) { return disabled(`electron-updater unavailable: ${err.message}`); }
  }
  if (devMode) { au.forceDevUpdateConfig = true; if (typeof au.setFeedURL === 'function') au.setFeedURL({ provider: 'generic', url }); }
  au.logger = logger;
  au.autoDownload = true;
  au.autoInstallOnAppQuit = true;
  // A rollback publishes an OLDER latest.yml; without this, clients already on the bad version would ignore it.
  au.allowDowngrade = true;

  let manualPending = false;
  let lastErr = null;
  const busy = () => ['checking', 'downloading', 'downloaded'].includes(status.state);

  au.on('checking-for-update', () => publish({ state: 'checking', manual: manualPending }));
  au.on('update-available', (info) => { logger.info('[update] available', info && info.version); publish({ state: 'downloading', version: info && info.version, percent: 0 }); });
  au.on('update-not-available', () => { status = { state: 'not-available', checkedAt: Date.now() }; try { send(status); } catch { /* ignore */ } });
  au.on('download-progress', (p) => publish({ state: 'downloading', version: status.version, percent: Math.round((p && p.percent) || 0), bytesPerSecond: p && p.bytesPerSecond }));
  au.on('update-downloaded', (info) => { logger.info('[update] downloaded', info && info.version); publish({ state: 'downloaded', version: (info && info.version) || status.version }); });
  au.on('error', (err) => {
    lastErr = err;
    logger.warn('[update] failed:', err && err.message);
    // Silent for automatic work; only a user-initiated check surfaces the message (in Settings, never a dialog).
    if (manualPending) publish({ state: 'error', error: String((err && err.message) || err).split('\n')[0].slice(0, 200) });
    else publish({ state: 'idle' });
  });

  const check = (manual = false) => {
    if (busy()) return Promise.resolve(status);
    manualPending = !!manual;
    return Promise.resolve().then(() => au.checkForUpdates()).catch((err) => {
      if (err !== lastErr) { logger.warn('[update] check failed:', err && err.message); publish(manualPending ? { state: 'error', error: String((err && err.message) || err).slice(0, 200) } : { state: 'idle' }); }
    }).then(() => { manualPending = false; return status; });
  };

  // quitAndInstall(isSilent=true, isForceRunAfter=true): silent NSIS install, then relaunch. Only after a user click.
  const install = () => {
    if (status.state !== 'downloaded') return { ok: false, error: 'no update downloaded' };
    logger.info('[update] installing', status.version);
    setImmediate(() => { try { au.quitAndInstall(true, true); } catch (err) { logger.warn('[update] install failed:', err && err.message); } });
    return { ok: true };
  };

  // Startup delay + jitter, then every ~6h with jitter (chained timeouts so each gap is re-randomised).
  let timer = null;
  let stopped = false;
  const schedule = (base, jitter) => {
    if (stopped) return;
    timer = setTimeout(() => { check(false).finally(() => schedule(intervalMs, intervalJitterMs)); }, base + Math.floor(random() * jitter));
    if (timer.unref) timer.unref();
  };
  schedule(startupDelayMs, startupJitterMs);

  return { check, install, getStatus: () => status, stop: () => { stopped = true; clearTimeout(timer); } };
}

module.exports = { setupAutoUpdate, checkFeedUrl, readFeedUrl, createFileLogger, isLoopbackHost };
