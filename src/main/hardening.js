// Window hardening + global crash handlers for the main process. Kept free of top-level electron imports so the
// logic can be unit-tested with plain stubs (see test/hardening.test.js).
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

const isWebUrl = (u) => { try { const p = new URL(u).protocol; return p === 'https:' || p === 'http:'; } catch { return false; } };

/** True when `url` is the app's own page (dev server origin, or a file:// page inside the renderer dist folder). */
function isAppUrl(url, { devOrigin, rendererDir }) {
  try {
    const u = new URL(url);
    if (devOrigin) return u.origin === new URL(devOrigin).origin;
    if (u.protocol !== 'file:') return false;
    const rel = path.relative(path.resolve(rendererDir), path.resolve(fileURLToPath(u)));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch { return false; }
}

/**
 * New windows are always denied (web links open in the system browser instead); in-window navigation away from the
 * app page is blocked (web links likewise go to the system browser). Also refuses <webview> attachment.
 */
function hardenWebContents(contents, { shell, devOrigin, rendererDir }) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, { devOrigin, rendererDir })) return;
    event.preventDefault();
    if (isWebUrl(url)) shell.openExternal(url).catch(() => {});
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

/** The only permission the app's own page may use: copying text to the clipboard (a user-gesture write). */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

/** Denies every permission request/check (camera, mic, geolocation, notifications, ...) except the allow-list. */
function hardenSession(ses) {
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
}

/**
 * Logs uncaught exceptions / unhandled rejections to <logDir>/crash.log instead of letting the process die silently.
 * The app keeps running; the user sees one error box per session (the first uncaught exception) so a broken state is
 * not hidden. `proc` is injectable for tests.
 */
function installCrashHandlers({ logDir, showError, proc = process }) {
  const logFile = path.join(logDir, 'crash.log');
  let shown = false;
  const write = (kind, err) => {
    const text = err && err.stack ? err.stack : String(err);
    try {
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${kind}: ${text}\n`);
    } catch { /* logging must never throw */ }
    console.error(`[crash] ${kind}:`, text);
  };
  proc.on('uncaughtException', (err) => {
    write('uncaughtException', err);
    if (!shown && showError) {
      shown = true;
      try { showError('Damonix hit an unexpected error', `${(err && err.message) || err}\n\nDetails were saved to:\n${logFile}`); } catch { /* ignore */ }
    }
  });
  proc.on('unhandledRejection', (reason) => write('unhandledRejection', reason));
  return { logFile };
}

module.exports = { isAppUrl, isWebUrl, hardenWebContents, hardenSession, ALLOWED_PERMISSIONS, installCrashHandlers };
