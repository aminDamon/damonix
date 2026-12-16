'use strict';
// The server's plans.js is the single source of truth; the client keeps its own copies of a few constants (it cannot
// require the server). These tests fail when the two drift apart.
const test = require('node:test');
const assert = require('node:assert/strict');
const plans = require('../server/src/plans');
const meter = require('../src/main/credit-meter');
const gate = require('../src/main/license-gate');
const { FEATURES } = require('../src/main/license-features');
const { MAX_USAGE_MC } = require('../src/main/license-client');
const { MAX_USAGE_MC_DEFAULT } = require('../server/src/license-routes');
const serverTokens = require('../server/src/license-token');

test('sync: credit exchange rate (credits per USD, milli-credits per credit) is identical on client and server', () => {
  assert.equal(meter.CREDITS_PER_USD, plans.CREDITS_PER_USD);
  assert.equal(meter.MC_PER_CREDIT, plans.MC_PER_CREDIT);
  // the gate converts balance -> USD with the same constants: 1 USD worth of credits = exactly 1 USD
  assert.equal(gate.mcToUsd(plans.CREDITS_PER_USD * plans.MC_PER_CREDIT), 1);
});

test('sync: every feature a plan grants is a feature id the client knows, and every client feature is sold by some plan', () => {
  const clientIds = new Set(Object.values(FEATURES));
  const sold = new Set();
  for (const plan of Object.values(plans.PLANS)) {
    for (const f of plan.features) {
      assert.ok(clientIds.has(f), `plan ${plan.id} grants "${f}", which the client does not know (it would never unlock)`);
      sold.add(f);
    }
  }
  for (const id of clientIds) assert.ok(sold.has(id), `client feature "${id}" is not granted by any plan`);
});

test('sync: the top plan lists exactly the client feature ids; free grants none', () => {
  assert.deepEqual([...plans.PLANS.pro.features].sort(), Object.values(FEATURES).sort());
  assert.deepEqual([...plans.PLANS.free.features], []);
  assert.equal(plans.planHasFeature('nonsense', 'goal'), false, 'unknown plan ids never grant features');
});

test('sync: feature ids are the documented lower-case names', () => {
  assert.deepEqual(FEATURES, { GOAL: 'goal', GMAIL: 'gmail', BLOG: 'blog' });
});

test('sync: the client splits usage at the server per-call cap', () => {
  assert.equal(MAX_USAGE_MC, MAX_USAGE_MC_DEFAULT);
});

test('sync: client accepts the server key ids and token lifetime', () => {
  assert.deepEqual([...serverTokens.KIDS], ['k1', 'k2']);
  assert.equal(serverTokens.TOKEN_TTL_SECONDS, 3600);
  // the client verifier enforces the same ceiling: a token living longer than the server's TTL is rejected
  const src = require('node:fs').readFileSync(require.resolve('../src/main/license-verify'), 'utf8');
  assert.match(src, new RegExp(`MAX_LIFETIME_S = ${serverTokens.TOKEN_TTL_SECONDS}\\b`));
  assert.match(src, /KIDS = \['k1', 'k2'\]/);
});

test('sync: a pro monthly grant is worth whole credits (no fractional milli-credit drift)', () => {
  for (const plan of Object.values(plans.PLANS)) {
    assert.ok(Number.isInteger(plan.monthlyCredits * plans.MC_PER_CREDIT));
  }
  for (const pack of Object.values(plans.PACKS)) assert.ok(Number.isInteger(pack.credits * plans.MC_PER_CREDIT));
});
