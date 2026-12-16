'use strict';
// No IPC channel may let the renderer set or choose a plan / balance / feature. The only license channel is the
// read-only LICENSE_STATUS; everything the renderer sees about plans is derived in the main process from the signed token.
// These are static checks over the real sources (index.js cannot be loaded without Electron).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { IPC } = require('../src/shared/constants');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const indexSrc = read('src/main/index.js');
const preloadSrc = read('src/main/preload.js');

const SENSITIVE = /(plan|licen[cs]e|credit|balance|feature|entitle|tier|quota|subscription)/i;

test('the only license-related IPC channel is the read-only LICENSE_STATUS', () => {
  const names = Object.keys(IPC).filter((k) => SENSITIVE.test(k) || SENSITIVE.test(String(IPC[k])));
  // EMAIL_* etc. are not matched; anything that is must be on the allow-list below
  assert.deepEqual(names.sort(), ['LICENSE_STATUS']);
  assert.equal(IPC.LICENSE_STATUS, 'license:status');
});

test('LICENSE_STATUS handler takes no renderer argument and never reads one', () => {
  const m = indexSrc.match(/ipcMain\.handle\(IPC\.LICENSE_STATUS,\s*\(([^)]*)\)\s*=>/);
  assert.ok(m, 'handler not found');
  assert.equal(m[1].trim(), '', 'LICENSE_STATUS must not accept any argument (plan / credits cannot be injected)');
});

test('the preload exposes only license.status() (no setter, no args forwarded)', () => {
  const block = preloadSrc.match(/license:\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(block, 'license block not found in preload');
  const members = [...block[1].matchAll(/^\s*(\w+)\s*:/gm)].map((x) => x[1]);
  assert.deepEqual(members, ['status']);
  assert.match(block[1], /status:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.LICENSE_STATUS\)\s*,?/);
});

test('no ipcMain handler forwards renderer data into the license client / store / meter', () => {
  // A handler = its first line plus following lines up to the next column-0 line that is not a closing brace
  // (so code after the handler, e.g. app.whenReady(...), is not attributed to it).
  const lines = indexSrc.split('\n');
  const handlers = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^ipcMain\.(handle|on)\(/.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && (lines[j] === '' || /^[\s}]/.test(lines[j]))) j++;
    handlers.push(lines.slice(i, j).join('\n'));
  }
  assert.ok(handlers.length > 20, 'expected many handlers; the splitter is broken');
  const MUTATORS = /(licenseClient\.(recordUsage|refresh|start|flushOutbox)|licenseStore\.|creditMeter\.(setLease|record|ack)|setLease\()/;
  for (const h of handlers) {
    const head = h.split('\n')[0].slice(0, 80);
    if (!MUTATORS.test(h)) continue;
    assert.fail(`IPC handler "${head}" calls a license mutator; the renderer must not drive license state`);
  }
});

test('no handler persists a renderer-supplied plan / features / credits into settings', () => {
  // generic settings:set style channels must not whitelist license keys
  const settingsHandlers = indexSrc.match(/ipcMain\.handle\(IPC\.SETTINGS_[A-Z_]+[\s\S]*?\n\}\);/g) || [];
  for (const h of settingsHandlers) {
    assert.doesNotMatch(h, /\b(plan|licenseToken|creditsMc|features)\b\s*[:=]/, 'settings handler touches license fields');
  }
});

test('the status handler returns derived, server-signed data only: no write-back of renderer values', () => {
  const m = indexSrc.match(/ipcMain\.handle\(IPC\.LICENSE_STATUS[\s\S]*?\n\}\);/);
  assert.ok(m);
  assert.doesNotMatch(m[0], /store\.set|licenseClient\.(recordUsage|refresh)|\b_e\b|\be\./);
  assert.match(m[0], /licenseClient\.getStatus\(\)/);
});

test('the renderer sources never contain plan-setting calls or token handling', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  const files = walk(path.join(root, 'src/renderer')).filter((f) => /\.(jsx?|tsx?)$/.test(f));
  assert.ok(files.length > 10);
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /license\.(set|apply|activate|grant|upgrade|setPlan)\w*\(/, `${path.relative(root, f)} calls a license setter`);
    assert.doesNotMatch(src, /invoke\(\s*['"]license:(?!status['"])/, `${path.relative(root, f)} invokes a non-status license channel`);
  }
});
