'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { checkLicenseGate, mcToUsd } = require('../src/main/license-gate');

test('refuses when the license is not ok (expired / none / clock rollback)', () => {
  const r = checkLicenseGate({ ok: false, state: 'expired', reason: 'expired', creditsMc: 5000 });
  assert.deepStrictEqual([r.ok, r.code], [false, 'LICENSE_EXPIRED']);
  const c = checkLicenseGate({ ok: false, clockRolledBack: true, creditsMc: 5000 });
  assert.strictEqual(c.code, 'LICENSE_EXPIRED');
  assert.match(c.error, /clock/);
});

test('refuses with NO_CREDITS when the balance is zero', () => {
  assert.strictEqual(checkLicenseGate({ ok: true, creditsMc: 0 }).code, 'NO_CREDITS');
  assert.strictEqual(checkLicenseGate({ ok: true }).code, 'NO_CREDITS');
});

test('caps the budget at remaining credits / 10 (USD) and keeps a lower user cap', () => {
  assert.strictEqual(mcToUsd(50000), 5); // 50 credits = $5
  assert.strictEqual(checkLicenseGate({ ok: true, creditsMc: 50000 }).budgetUsd, 5);
  assert.strictEqual(checkLicenseGate({ ok: true, creditsMc: 50000 }, { budgetUsd: 2 }).budgetUsd, 2);
  assert.strictEqual(checkLicenseGate({ ok: true, creditsMc: 50000 }, { budgetUsd: 20 }).budgetUsd, 5);
});
