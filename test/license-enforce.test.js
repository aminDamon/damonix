'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { licenseEnforced } = require('../src/main/license-enforce');

test('dev / tests: off by default, opt-in with DAMON_LICENSE_ENFORCE=1 (or legacy DAMON_LICENSE=1)', () => {
  assert.equal(licenseEnforced({ env: {}, packaged: false }), false);
  assert.equal(licenseEnforced({ env: { DAMON_LICENSE_ENFORCE: '0' }, packaged: false }), false);
  assert.equal(licenseEnforced({ env: { DAMON_LICENSE_ENFORCE: '1' }, packaged: false }), true);
  assert.equal(licenseEnforced({ env: { DAMON_LICENSE: '1' }, packaged: false }), true);
});

test('packaged builds always enforce; the environment cannot turn it off', () => {
  assert.equal(licenseEnforced({ env: {}, packaged: true }), true);
  assert.equal(licenseEnforced({ env: { DAMON_LICENSE_ENFORCE: '0', DAMON_LICENSE: '0' }, packaged: true }), true);
});

test('packaged: owner local mode needs BOTH the owner username and the owner key', () => {
  const crypto = require('node:crypto');
  const { ownerKeyValid, OWNER_KEY_SHA256 } = require('../src/main/license-enforce');
  const key = 'k'.repeat(48);
  const ownerKeyHash = crypto.createHash('sha256').update(key, 'utf8').digest('hex');
  const on = (o) => licenseEnforced({ env: {}, packaged: true, ownerKeyHash, ...o });
  assert.equal(on({ user: 'aminDamon', ownerKey: key }), false);
  assert.equal(on({ user: 'AMINDAMON', ownerKey: `${key}\n` }), false); // case-insensitive user, trailing newline in the file
  assert.equal(on({ user: 'aminDamon', ownerKey: null }), true); // seeded account on a customer machine: no key
  assert.equal(on({ user: 'aminDamon', ownerKey: 'x'.repeat(48) }), true); // wrong key
  assert.equal(on({ user: 'emad', ownerKey: key }), true); // key alone is not enough
  assert.equal(on({ user: null, ownerKey: key }), true); // signed out
  assert.equal(ownerKeyValid('', ownerKeyHash), false);
  assert.equal(ownerKeyValid(key, 'not-a-hash'), false);
  assert.match(OWNER_KEY_SHA256, /^[0-9a-f]{64}$/);
  // dev opt-in still enforces, even for the owner
  assert.equal(licenseEnforced({ env: { DAMON_LICENSE_ENFORCE: '1' }, packaged: false, user: 'aminDamon', ownerKey: key, ownerKeyHash }), true);
});
