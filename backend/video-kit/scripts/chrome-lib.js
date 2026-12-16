#!/usr/bin/env node
'use strict';
// Chrome + readiness helpers for the video kit (no dependencies, plain node).
//
//   node scripts/chrome-lib.js find [--json]   exit 0 and print the installed Remotion browser; exit 1 when it is missing
//   node scripts/chrome-lib.js ready [--json]  exit 0 when .kit-ready matches .kit-version, the pinned remotion version,
//                                              node_modules/.bin/remotion and the installed Chrome version; else exit 1 + reasons
//   node scripts/chrome-lib.js mark-ready      write .kit-ready (JSON) after a successful install; exit 1 if Chrome is missing
//   node scripts/chrome-lib.js classify        read a log on stdin, print download | delay-render | launch | unknown (+ advice)
//
// Env: DAMON_CHROME_EXECUTABLE (a Chrome the user/app supplies; used as is), DAMON_CHROME_MODE (chrome-for-testing | headless-shell;
// default: chrome-for-testing, or an installed headless-shell when that is all there is; see wantedMode).
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MODE = 'chrome-for-testing';
const MODES = Object.freeze(['chrome-for-testing', 'headless-shell']);
const KIT_DIR = path.resolve(__dirname, '..');
const EXE_NAMES = Object.freeze({
  'chrome-for-testing': ['chrome.exe', 'chrome', 'Google Chrome for Testing'],
  'headless-shell': ['chrome-headless-shell.exe', 'chrome-headless-shell'],
});
// folder under node_modules/.remotion per mode (Remotion names the headless-shell folder "chrome-headless-shell")
const MODE_DIRS = Object.freeze({ 'chrome-for-testing': 'chrome-for-testing', 'headless-shell': 'chrome-headless-shell' });
const MAX_DEPTH = 6;

const forcedMode = (env = process.env) => (MODES.includes(env.DAMON_CHROME_MODE) ? env.DAMON_CHROME_MODE : null);

function hasBrowser(kitDir, mode) {
  const root = path.join(kitDir, 'node_modules', '.remotion', MODE_DIRS[mode]);
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return false; }
  return dirs.some((v) => !!walkFor(path.join(root, v), EXE_NAMES[mode]));
}

/**
 * The mode the kit renders with: DAMON_CHROME_MODE if set, else the preferred chrome-for-testing when it is installed,
 * else an installed headless-shell (the Chrome for Testing host storage.googleapis.com is unreachable from some countries,
 * HTTP 403), else the preferred default (what ensure-chrome.js will try first).
 */
function wantedMode(env = process.env, kitDir = KIT_DIR) {
  const forced = forcedMode(env);
  if (forced) return forced;
  if (hasBrowser(kitDir, DEFAULT_MODE)) return DEFAULT_MODE;
  if (hasBrowser(kitDir, 'headless-shell')) return 'headless-shell';
  return DEFAULT_MODE;
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** Walks `dir` (bounded depth) for a file named one of `names`; returns the first absolute path or null. */
function walkFor(dir, names, depth = 0) {
  if (depth > MAX_DEPTH) return null;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) if (e.isFile() && names.includes(e.name)) return path.join(dir, e.name);
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = walkFor(path.join(dir, e.name), names, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** "158.0.8127.2-remotion-v3" -> "158.0.8127.2" (the Chrome version Remotion downloaded), else the folder name. */
function chromeVersionOf(folderName) {
  const m = /^(\d+\.\d+\.\d+\.\d+)/.exec(String(folderName || ''));
  return m ? m[1] : String(folderName || '') || null;
}

/**
 * Looks for an already installed browser, so `remotion browser ensure` can be skipped.
 * @returns {{ found: boolean, mode: string, path?: string, version?: string|null, source?: string }}
 */
function findChrome({ kitDir = KIT_DIR, env = process.env, mode } = {}) {
  const want = mode || wantedMode(env, kitDir);
  const user = env.DAMON_CHROME_EXECUTABLE;
  if (user && isFile(user)) return { found: true, mode: want, path: user, version: null, source: 'user-defined' };
  const root = path.join(kitDir, 'node_modules', '.remotion', MODE_DIRS[want]);
  let versions = [];
  try { versions = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { /* not installed */ }
  for (const v of versions.reverse()) { // newest folder name first
    const exe = walkFor(path.join(root, v), EXE_NAMES[want]);
    if (exe) return { found: true, mode: want, path: exe, version: chromeVersionOf(v), source: 'kit' };
  }
  return { found: false, mode: want };
}

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readKitVersion = (kitDir = KIT_DIR) => { const t = read(path.join(kitDir, '.kit-version')); return t ? t.trim() || null : null; };
function readKitReady(kitDir = KIT_DIR) {
  try {
    const j = JSON.parse(read(path.join(kitDir, '.kit-ready')));
    return j && typeof j === 'object' && !Array.isArray(j) && 'kitVersion' in j ? j : null; // the old format (a copy of package.json) is "not ready"
  } catch { return null; }
}
function remotionVersionOf(kitDir = KIT_DIR) {
  try { return JSON.parse(read(path.join(kitDir, 'package.json'))).dependencies.remotion || null; } catch { return null; }
}
const hasRemotionBin = (kitDir) => ['remotion', 'remotion.cmd'].some((n) => isFile(path.join(kitDir, 'node_modules', '.bin', n)));

/** @returns {{ ready: boolean, reasons: string[], chrome: object }} */
function checkKitReady({ kitDir = KIT_DIR, env = process.env } = {}) {
  const reasons = [];
  const mark = readKitReady(kitDir);
  const kitVersion = readKitVersion(kitDir);
  const chrome = findChrome({ kitDir, env });
  if (!mark) reasons.push('no valid .kit-ready (missing, unreadable or old format)');
  if (!kitVersion) reasons.push('.kit-version missing');
  if (mark && kitVersion && mark.kitVersion !== kitVersion) reasons.push(`.kit-version changed (${mark.kitVersion} -> ${kitVersion}): resync the template and reinstall`);
  if (mark && mark.remotion !== remotionVersionOf(kitDir)) reasons.push('pinned remotion version differs from .kit-ready');
  if (!hasRemotionBin(kitDir)) reasons.push('node_modules/.bin/remotion missing');
  if (!chrome.found) reasons.push(`Chrome (${chrome.mode}) not installed`);
  else if (mark && chrome.version && mark.chromeVersion && mark.chromeVersion !== chrome.version) reasons.push(`Chrome version changed (${mark.chromeVersion} -> ${chrome.version})`);
  else if (mark && mark.chromeMode !== chrome.mode) reasons.push(`Chrome mode changed (${mark.chromeMode} -> ${chrome.mode})`);
  return { ready: reasons.length === 0, reasons, chrome };
}

/** Writes .kit-ready. Throws when Chrome or .kit-version is missing (a half-installed kit must not be marked ready). */
function markKitReady({ kitDir = KIT_DIR, env = process.env, now = () => new Date() } = {}) {
  const chrome = findChrome({ kitDir, env });
  if (!chrome.found) throw new Error(`Chrome (${chrome.mode}) is not installed: run "node scripts/ensure-chrome.js" first`);
  const kitVersion = readKitVersion(kitDir);
  if (!kitVersion) throw new Error('.kit-version is missing');
  const mark = { kitVersion, remotion: remotionVersionOf(kitDir), chromeMode: chrome.mode, chromeVersion: chrome.version, chromePath: chrome.path, installedAt: now().toISOString() };
  fs.writeFileSync(path.join(kitDir, '.kit-ready'), `${JSON.stringify(mark, null, 2)}\n`);
  return mark;
}

const TIMEOUT_KINDS = Object.freeze({ DOWNLOAD: 'download', DELAY_RENDER: 'delay-render', LAUNCH: 'launch', UNKNOWN: 'unknown' });
const TIMEOUT_ADVICE = Object.freeze({
  download: 'Network/download timeout (npm install or the Chrome download): check internet/proxy/disk space/antivirus, retry ONCE with a longer command timeout, then report. Do not touch the composition.',
  'delay-render': 'delayRender timeout in the composition (a font/image/data never finished loading): fix the asset path (staticFile + --public-dir), call continueRender, or raise --timeout once (DAMON_DELAY_RENDER_TIMEOUT_MS). Chrome itself is fine.',
  launch: 'Chrome could not start or connect: run "node scripts/chrome-lib.js find", close stray chrome processes, re-run "node scripts/ensure-chrome.js" once; if it still fails report it. Do not change the composition.',
  unknown: 'Unclassified timeout: report the last error lines; do not retry in a loop.',
});

/** Classifies a render/install log. Specific Remotion messages win over generic network words. */
function classifyTimeout(text) {
  const t = String(text || '');
  if (/delayRender\(\)[\s\S]{0,200}was called but not cleared|delayRender\(\) timed out|Timed out evaluating page function/i.test(t)) return TIMEOUT_KINDS.DELAY_RENDER;
  if (/while trying to connect to the browser|while setting up the headless browser|Failed to launch the browser|Could not launch/i.test(t)) return TIMEOUT_KINDS.LAUNCH;
  if (/status code of 40[13]|Could not download|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|download(ing)?[^\n]{0,80}(timed? ?out|fail)|(timed? ?out|fail)[^\n]{0,80}download|ERR_SOCKET_TIMEOUT|network (timeout|error)/i.test(t)) return TIMEOUT_KINDS.DOWNLOAD;
  return TIMEOUT_KINDS.UNKNOWN;
}

module.exports = { forcedMode, hasBrowser, MODES, DEFAULT_MODE, EXE_NAMES, TIMEOUT_KINDS, TIMEOUT_ADVICE, wantedMode, findChrome, chromeVersionOf, readKitVersion, readKitReady, checkKitReady, markKitReady, classifyTimeout };

function main(argv) {
  const [cmd, ...rest] = argv;
  const json = rest.includes('--json');
  const out = (o, human) => console.log(json ? JSON.stringify(o, null, 2) : human);
  if (cmd === 'find') {
    const c = findChrome();
    out(c, c.found ? `${c.path}\nmode=${c.mode} version=${c.version || 'unknown'} source=${c.source}` : `Chrome (${c.mode}) not installed`);
    return c.found ? 0 : 1;
  }
  if (cmd === 'ready') {
    const r = checkKitReady();
    out(r, r.ready ? 'KIT READY' : `KIT NOT READY:\n${r.reasons.map((x) => `  - ${x}`).join('\n')}`);
    return r.ready ? 0 : 1;
  }
  if (cmd === 'mark-ready') {
    try { const m = markKitReady(); out(m, `.kit-ready written (kit ${m.kitVersion}, ${m.chromeMode} ${m.chromeVersion})`); return 0; } catch (e) { console.error(e.message); return 1; }
  }
  if (cmd === 'classify') {
    let input = '';
    try { input = fs.readFileSync(0, 'utf8'); } catch { /* empty stdin */ }
    const kind = classifyTimeout(input);
    out({ kind, advice: TIMEOUT_ADVICE[kind] }, `${kind}\n${TIMEOUT_ADVICE[kind]}`);
    return 0;
  }
  console.error('Usage: node scripts/chrome-lib.js find|ready|mark-ready|classify [--json]');
  return 2;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
