'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const exec = promisify(execFile);
const root = path.resolve(__dirname, '..');

async function runElectronPhases(phases, marker) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'damon-electron-'));
  const fixture = path.join(root, 'test-support', 'goal-electron.cjs');
  const env = { ...process.env, NODE_ENV: 'production', DAMON_LICENSE_ENFORCE: '0' };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    await exec(process.execPath, [path.join(root, 'scripts/build-preload.js')], { cwd: root });
    await exec(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build', 'test-support/goal-ui', '--config', 'vite.config.js',
      '--outDir', path.join(profile, 'renderer')], { cwd: root });
    for (const phase of phases) {
      // Nested Windows CI sandboxes can prevent Chromium from launching its sandboxed GPU/renderer.
      const flags = env.DAMON_ELECTRON_TEST_NESTED === '1' ? ['--no-sandbox', '--in-process-gpu'] : [];
      const result = await exec(require('electron'), [...flags, fixture, profile, phase], {
        cwd: root, env, windowsHide: true, timeout: 45000, maxBuffer: 256 * 1024,
      }).catch((err) => { throw new Error(`Electron ${phase} failed\n${String(err.stderr).slice(-4000)}\n${String(err.stdout).slice(-2400)}`, { cause: err }); });
      assert.match(result.stdout, marker);
    }
  } finally {
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// [FREE-BUILD] skipped: this end-to-end run registers app accounts, and accounts are off in this build.
test('Electron Goal IPC routes, meters, reviews, stops and restores per account', { skip: 'accounts are off in the free build' }, () =>
  runElectronPhases(['run', 'restart'], /GOAL_IPC_PASSED/));

// [FREE-BUILD] skipped: this end-to-end run registers app accounts, and accounts are off in this build.
test('Electron chat opens the Codex picker and shows each Astra choice over a previously observed model', { skip: 'accounts are off in the free build' }, () =>
  runElectronPhases(['models'], /CODEX_MODEL_PICKER_PASSED/));
