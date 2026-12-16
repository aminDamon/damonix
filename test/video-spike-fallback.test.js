'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { CRITERIA, evaluate } = require('../marketing/videos/real-component-spike/fallback-criteria');

const good = () => ({ bundleExitCode: 0, frameHashes: ['a', 'a'], mockedModules: 1, mockLines: 10, spikeMinutes: 45, qualityOk: true, qualityMinutesOpen: 0, visualSimilarity: 0.995 });
const ids = (r) => r.failed.map((f) => f.id);

test('all criteria met -> real component', () => {
  assert.deepStrictEqual(evaluate(good()), { fallback: false, failed: [], warnings: [] });
});

test('build failure -> fallback', () => {
  assert.deepStrictEqual(ids(evaluate({ ...good(), bundleExitCode: 1 })), ['build']);
});

test('non-deterministic or missing hashes -> fallback', () => {
  assert.deepStrictEqual(ids(evaluate({ ...good(), frameHashes: ['a', 'b'] })), ['determinism']);
  assert.deepStrictEqual(ids(evaluate({ ...good(), frameHashes: ['a'] })), ['determinism']);
});

test('large mock (modules or lines) -> fallback; limits are inclusive', () => {
  assert.strictEqual(evaluate({ ...good(), mockedModules: CRITERIA.MAX_MOCKED_MODULES }).fallback, false);
  assert.strictEqual(evaluate({ ...good(), mockedModules: CRITERIA.MAX_MOCKED_MODULES + 1 }).fallback, true);
  assert.strictEqual(evaluate({ ...good(), mockLines: CRITERIA.MAX_MOCK_LINES }).fallback, false);
  assert.strictEqual(evaluate({ ...good(), mockLines: CRITERIA.MAX_MOCK_LINES + 1 }).fallback, true);
});

test('time-box and check:quality window -> fallback', () => {
  assert.deepStrictEqual(ids(evaluate({ ...good(), spikeMinutes: CRITERIA.MAX_SPIKE_MINUTES + 1 })), ['time']);
  const slow = { ...good(), qualityOk: false, qualityMinutesOpen: CRITERIA.MAX_QUALITY_FIX_MINUTES + 1 };
  assert.deepStrictEqual(ids(evaluate(slow)), ['time']);
  assert.strictEqual(evaluate({ ...good(), qualityOk: false, qualityMinutesOpen: 5 }).fallback, false);
});

test('missing/garbage input never passes', () => {
  assert.strictEqual(evaluate(null).fallback, true);
  assert.strictEqual(evaluate({}).fallback, true);
});

test('phase 3 (3D): screenshot fallback is kept and check:quality must pass outright (no grace window)', () => {
  const { PHASE3_3D_POLICY } = require('../marketing/videos/real-component-spike/fallback-criteria');
  assert.strictEqual(PHASE3_3D_POLICY.ENABLED, false);
  assert.ok(Object.isFrozen(PHASE3_3D_POLICY));
  assert.ok(PHASE3_3D_POLICY.REOPEN_CONDITION.length > 40);
  const { REOPEN_CONDITION, ...rest } = PHASE3_3D_POLICY;
  assert.deepStrictEqual(rest, { ENABLED: false, FALLBACK: 'screenshot', MUST_PASS_CHECK_QUALITY: true, MOTION_SOURCE: 'useCurrentFrame' });
  const passing = evaluate({ ...good(), threeD: true });
  assert.strictEqual(passing.fallback, true);
  assert.deepStrictEqual(ids(passing), ['3d-disabled']);
  // 2D keeps its 30 minute grace window; 3D does not
  const open = { ...good(), qualityOk: false, qualityMinutesOpen: 10 };
  assert.strictEqual(evaluate(open).fallback, false);
  const r = evaluate({ ...open, threeD: true });
  assert.strictEqual(r.fallback, true);
  assert.deepStrictEqual(ids(r), ['3d-disabled', '3d-quality']);
});

test('visual similarity: SSIM >= 0.98 or fallback, no partial credit; missing value never passes', () => {
  assert.strictEqual(CRITERIA.MIN_VISUAL_SSIM, 0.98);
  assert.strictEqual(evaluate({ ...good(), visualSimilarity: 0.98 }).fallback, false);
  assert.deepStrictEqual(ids(evaluate({ ...good(), visualSimilarity: 0.979 })), ['visual']);
  const noValue = good(); delete noValue.visualSimilarity;
  const missing = evaluate(noValue);
  assert.deepStrictEqual(ids(missing), ['visual']);
  assert.match(missing.failed[0].reason, /missing measured SSIM against a user-approved reference/);
  assert.deepStrictEqual(ids(evaluate({ ...good(), visualSimilarity: NaN })), ['visual']);
});

test('a different Chrome version only warns (re-approve the reference), it never fails by itself', () => {
  const r = evaluate({ ...good(), referenceChrome: '158.0.1', renderChrome: '159.0.2' });
  assert.strictEqual(r.fallback, false);
  assert.match(r.warnings[0], /re-approve the reference/);
  assert.deepStrictEqual(evaluate({ ...good(), referenceChrome: '158.0.1', renderChrome: '158.0.1' }).warnings, []);
});
