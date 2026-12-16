const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveLegacyUserData } = require('../src/main/userdata-compat');

function mk(names) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'damonix-compat-'));
  for (const n of names) { fs.mkdirSync(path.join(base, n)); fs.writeFileSync(path.join(base, n, 'config.json'), '{}'); }
  return base;
}

test('fresh install uses the new folder', () => {
  assert.strictEqual(resolveLegacyUserData(mk([])), null);
});
test('legacy damon-agent data is kept in place', () => {
  const base = mk(['damon-agent']);
  assert.strictEqual(resolveLegacyUserData(base), path.join(base, 'damon-agent'));
});
test('legacy "Damon Agent" folder is found too', () => {
  const base = mk(['Damon Agent']);
  assert.strictEqual(resolveLegacyUserData(base), path.join(base, 'Damon Agent'));
});
test('new folder with data wins over legacy', () => {
  assert.strictEqual(resolveLegacyUserData(mk(['damonix', 'damon-agent'])), null);
});
