'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFeatureGate, hasFeature, FEATURES } = require('../src/main/license-features');
const { createEmailService } = require('../src/main/email-connect');

const st = (over = {}) => ({ ok: true, features: ['goal'], ...over });

test('hasFeature: needs a valid status that lists the feature', () => {
  assert.equal(hasFeature(st(), 'goal'), true);
  assert.equal(hasFeature(st(), 'gmail'), false);
  assert.equal(hasFeature(st({ ok: false }), 'goal'), false);
  assert.equal(hasFeature(st({ features: undefined }), 'goal'), false);
  assert.equal(hasFeature(null, 'goal'), false);
  assert.equal(hasFeature(st({ features: ['nope'] }), 'nope'), false); // unknown feature ids never pass
});

test('gate: dormant when not enforced, fail-closed when status throws', () => {
  const off = createFeatureGate({ getStatus: () => st({ ok: false }), enforced: () => false });
  assert.equal(off.enabled('blog'), true);
  const on = createFeatureGate({ getStatus: () => { throw new Error('x'); }, enforced: () => true });
  assert.equal(on.enabled('blog'), false);
});

test('gate: check/assert return FEATURE_LOCKED', () => {
  const g = createFeatureGate({ getStatus: () => st(), enforced: () => true });
  assert.equal(g.check(FEATURES.GOAL), null);
  const r = g.check(FEATURES.GMAIL);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'FEATURE_LOCKED');
  assert.equal(r.feature, 'gmail');
  assert.throws(() => g.assert('blog'), (e) => e.code === 'FEATURE_LOCKED');
  assert.doesNotThrow(() => g.assert('goal'));
});

test('email service: featureGuard blocks connect/read/send and hides the agent env', async () => {
  const g = createFeatureGate({ getStatus: () => st(), enforced: () => true });
  const svc = createEmailService({
    getRecord: () => ({ enc: 'x', readEnabled: true, email: 'a@b.c' }), setRecord() {}, safeStorage: null,
    confirm: async () => true, featureGuard: () => g.assert(FEATURES.GMAIL),
  });
  await assert.rejects(svc.connect({ clientId: 'a', clientSecret: 'b' }), (e) => e.code === 'FEATURE_LOCKED');
  assert.throws(() => svc.setReadEnabled(true), (e) => e.code === 'FEATURE_LOCKED');
  await assert.rejects(svc.list({}), (e) => e.code === 'FEATURE_LOCKED');
  await assert.rejects(svc.read({ id: 'abcdef12' }), (e) => e.code === 'FEATURE_LOCKED');
  await assert.rejects(svc.draft({}), (e) => e.code === 'FEATURE_LOCKED');
  await assert.rejects(svc.send({}), (e) => e.code === 'FEATURE_LOCKED');
  assert.deepEqual(svc.agentEnv(), {});
});
