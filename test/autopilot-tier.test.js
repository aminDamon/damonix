'use strict';
// Project tier: how much expertise and rigor a mission buys (personal | product | critical), aminDamon's judgment.
const test = require('node:test');
const assert = require('node:assert');
const { AutopilotStore, parseTier, migrateMission } = require('../src/main/autopilot-store');
const prompts = require('../src/main/autopilot-prompts');
const catalog = require('../src/main/agent-catalog');
const manifest = require('../src/main/agent-catalog.files.json');

const P = process.cwd();
const T0 = new Date(2026, 11, 7, 9, 0, 0, 0).getTime();
const mission = () => ({ brief: '# Shop\n\nA public web shop with accounts and payments.', briefName: 'shop.md', budgetTokens: 10000000, durationHours: 96, power: 'medium' });
const OK = { time: 'ok', tokens: 'ok', estimate_tokens: 8000000, estimate_hours: 60, summary: 'fits', approach: 'x' };

test('parseTier: string or {level, why}; anything else is ignored', () => {
  assert.deepStrictEqual(parseTier('Product', 'users'), { level: 'product', why: 'users' });
  assert.deepStrictEqual(parseTier({ level: 'critical', why: 'payments' }), { level: 'critical', why: 'payments' });
  assert.strictEqual(parseTier('enterprise'), null);
  assert.strictEqual(parseTier(undefined), null);
});

test('the tier is saved from the assessment and can change later; the mission block shows it', () => {
  const s = new AutopilotStore({ now: () => T0 });
  s.setOn(P, true);
  s.start(P, mission());
  assert.strictEqual(s.mission(P).tier, null);
  assert.match(prompts.missionBlock(s.mission(P), T0), /PROJECT TIER: not set yet/);
  const a = s.beginRun(P, { kind: 'assess', sessionId: 'A' });
  const notes = s.applyDecision(P, 'A', { autopilot: { assessment: { ...OK, tier: 'product', tier_why: 'public shop' } } });
  assert.ok(notes.some((x) => /project tier: product/.test(x)));
  s.finishRun(P, a.id, { ok: true });
  assert.strictEqual(s.mission(P).tier, 'product');
  assert.strictEqual(s.mission(P).tierWhy, 'public shop');
  const k = s.beginRun(P, { kind: 'kickoff', sessionId: 'K' });
  s.applyDecision(P, 'K', { autopilot: { tier: 'critical', tier_why: 'it takes card payments', report: 'r' } });
  s.finishRun(P, k.id, { ok: true });
  const m = s.mission(P);
  assert.strictEqual(m.tier, 'critical');
  assert.ok(m.log.some((x) => x.kind === 'tier' && /was product/.test(x.text)));
  assert.match(prompts.missionBlock(m, T0), /PROJECT TIER: critical \(it takes card payments\)/);
  s.applyDecision(P, 'K', { autopilot: { tier: 'nonsense' } });
  assert.strictEqual(s.mission(P).tier, 'critical');
});

test('older missions get no tier (he decides it in the next run)', () => {
  const m = migrateMission({ brief: 'x', budgetTokens: 1, durationHours: 1, runs: [] });
  assert.strictEqual(m.tier, null);
});

test('the rules scale by tier, keep personal projects lean and name real catalog skills', () => {
  const r = prompts.AUTOPILOT_RULES;
  for (const t of ['personal:', 'product:', 'critical:', 'HEAVY TASKS', 'RESEARCH', 'WebSearch']) assert.ok(r.includes(t), t);
  assert.match(prompts.assessPrompt({ ...mission(), runs: [], milestones: [], schedule: [] }, T0), /"tier":"personal\|product\|critical"/);
  for (const name of (prompts.TIER_GUIDE.match(/"([a-z][a-z0-9-]+)"/g) || []).map((x) => x.slice(1, -1))) {
    if (['tier', 'autopilot', 'personal', 'product', 'critical'].includes(name)) continue;
    assert.ok(catalog.SKILLS[name], `${name} is a catalog skill`);
  }
});

test('ui-ux-pro-max is in the catalog with a pinned manifest and fits the installer limits', () => {
  const e = catalog.anySkill('ui-ux-pro-max');
  assert.ok(e && /^[0-9a-f]{40}$/.test(e.ref) && e.subdir === '.claude/skills/ui-ux-pro-max');
  assert.ok(e.manifest && e.manifest.files.some((f) => f[0] === 'SKILL.md'));
  assert.ok(e.manifest.files.length < 400);
  assert.ok(catalog.skillsFor('coding').some((x) => x.id === 'ui-ux-pro-max'));
  assert.strictEqual(manifest['ui-ux-pro-max'].ref, e.ref);
});
