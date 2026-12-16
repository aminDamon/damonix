#!/usr/bin/env node
'use strict';
// Installs the Remotion browser the kit renders with, unless it is already there.
//
//   node scripts/ensure-chrome.js [--force]     exit 0 = browser present/installed, 1 = failed (message on stderr), 2 = bad usage
//
// Why not `npx remotion browser ensure`: in Remotion 4.0.546 that CLI command passes only browserExecutable/logLevel to
// ensureBrowser(), ignores --chrome-mode and always fetches headless-shell. The Node API ensureBrowser({chromeMode}) honours it.
// Order: chrome-for-testing first; without an explicit DAMON_CHROME_MODE a failed download falls back to headless-shell
// (Chrome for Testing lives on storage.googleapis.com, which answers HTTP 403 in some countries; headless-shell does not).
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findChrome, forcedMode, DEFAULT_MODE, classifyTimeout, TIMEOUT_ADVICE } = require('./chrome-lib');

const firstLine = (e) => String((e && e.message) || e).split(/\r?\n/)[0];

async function main(argv) {
  if (argv.some((a) => a !== '--force')) { console.error('Usage: node scripts/ensure-chrome.js [--force]'); return 2; }
  const kitDir = path.resolve(__dirname, '..');
  const have = findChrome({ kitDir });
  if (have.found && !argv.includes('--force')) {
    console.log(`Chrome already installed (${have.mode} ${have.version || 'unknown'}): ${have.path}\nSkipping the download.`);
    return 0;
  }
  let ensureBrowser;
  try { ({ ensureBrowser } = require(require.resolve('@remotion/renderer', { paths: [kitDir] }))); } catch (e) {
    console.error(`@remotion/renderer not found (run npm ci in the kit first): ${firstLine(e)}`);
    return 1;
  }
  const forced = forcedMode();
  if (!forced) {
    // Remotion caches a failed download promise per process, so each fallback step runs in a fresh child process.
    for (const mode of [DEFAULT_MODE, 'headless-shell']) {
      const r = spawnSync(process.execPath, [__filename, ...argv], { env: { ...process.env, DAMON_CHROME_MODE: mode }, stdio: 'inherit' });
      if (r.status === 0) {
        if (mode !== DEFAULT_MODE) console.log(`NOTE: fell back from ${DEFAULT_MODE} (it could not be downloaded here). remotion.config.ts picks the installed mode automatically.`);
        return 0;
      }
    }
    return 1;
  }
  let last = null;
  try {
    console.log(`Installing the ${forced} browser...`);
    await ensureBrowser({ chromeMode: forced, logLevel: 'info' });
    const now = findChrome({ kitDir, mode: forced });
    if (now.found) { console.log(`Chrome ready (${now.mode} ${now.version || 'unknown'}): ${now.path}`); return 0; }
    last = new Error(`ensureBrowser finished but no ${forced} browser is on disk`);
  } catch (e) { last = e; console.error(`${forced}: ${firstLine(e)}`); }
  const kind = classifyTimeout(last && last.message);
  console.error(`Chrome install failed [${kind}]. ${TIMEOUT_ADVICE[kind]}`);
  return 1;
}

// Remotion also rejects an internal copy of a failed download promise; the awaited one is handled in main(), so ignore the duplicate.
process.on('unhandledRejection', () => {});
main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
