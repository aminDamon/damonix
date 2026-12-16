const test = require('node:test');
const assert = require('node:assert');
const { parseDecision } = require('../src/main/orchestrator');

const any = () => true;

test('parseDecision: repairs a decision object missing its final closing brace', () => {
  // Real founder-mode reply: the "coach" object closed but the root object did not.
  const raw = '{"decision":"route","target":"dev","task":"do it","coach":{"dev":[{"kind":"pitfall","text":"x"}]}';
  const d = parseDecision(raw, any);
  assert.strictEqual(d.decision, 'route');
  assert.strictEqual(d.target, 'dev');
  assert.ok(!d.invalid);
  assert.deepStrictEqual(d.coach, { dev: [{ kind: 'pitfall', text: 'x' }] });
});

test('parseDecision: repairs a missing closing brace and bracket', () => {
  const d = parseDecision('{"decision":"answer","response":"hi","cabinet":[{"op":"add"}', any);
  assert.strictEqual(d.response, 'hi');
  assert.ok(!d.invalid);
});

test('parseDecision: does not "repair" text cut inside a string', () => {
  const d = parseDecision('{"decision":"answer","response":"cut he', any);
  assert.strictEqual(d.invalid, true);
});

test('parseDecision: plain prose stays an invalid answer', () => {
  const d = parseDecision('just some text', any);
  assert.strictEqual(d.invalid, true);
  assert.strictEqual(d.response, 'just some text');
});
