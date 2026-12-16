const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { remotionPlanGate } = require('../scripts/check-remotion-plan');

test('release gate: blocked without a confirmed Remotion plan (also for 0/false/no/blank)', () => {
  for (const v of [undefined, '', '  ', '0', 'false', 'No']) {
    const r = remotionPlanGate({ REMOTION_PLAN_CONFIRMED: v });
    assert.strictEqual(r.ok, false, String(v));
    assert.strictEqual(r.level, 'block');
    assert.match(r.message, /Automators/);
  }
});

test('release gate: a named plan lets the release through; DRY_RUN only warns', () => {
  const ok = remotionPlanGate({ REMOTION_PLAN_CONFIRMED: 'Automators' });
  assert.deepStrictEqual([ok.ok, ok.level], [true, 'ok']);
  assert.match(ok.message, /Automators/);
  const dry = remotionPlanGate({ DRY_RUN: '1' });
  assert.deepStrictEqual([dry.ok, dry.level], [true, 'warn']);
});

test('release gate script: exit 2 when blocked, 0 when confirmed; publish-update.sh runs it before building', () => {
  const script = path.join(__dirname, '..', 'scripts', 'check-remotion-plan.js');
  const env = { ...process.env, REMOTION_PLAN_CONFIRMED: '', DRY_RUN: '' };
  assert.strictEqual(spawnSync(process.execPath, [script], { env }).status, 2);
  assert.strictEqual(spawnSync(process.execPath, [script], { env: { ...env, REMOTION_PLAN_CONFIRMED: 'Creators' } }).status, 0);
  const sh = require('fs').readFileSync(path.join(__dirname, '..', 'scripts', 'publish-update.sh'), 'utf8');
  const gate = sh.indexOf('check-remotion-plan.js');
  assert.ok(gate > 0 && gate < sh.indexOf('npm run build') && gate < sh.indexOf('rssh "true"'));
});
