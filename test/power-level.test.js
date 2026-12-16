const test = require('node:test');
const assert = require('node:assert');
const { runPrompt, TaskControl, normalizeParallel } = require('../src/main/orchestrator');
const { AgentManager } = require('../src/main/agent-manager');
const { normalizePower, routerNote, teamPickPolicy } = require('../src/main/power-level');

/** Fake manager: aminDamon follows a script; model/effort choices are recorded like AgentManager keeps them. */
function fakeManager(script, replies = {}) {
  const calls = [];
  const models = new Map();
  const efforts = new Map();
  return {
    calls,
    async sendToAgent(_sid, agent, msg) {
      calls.push({ agent, msg, model: models.get(agent), effort: efforts.get(agent) });
      if (agent === 'aminDamon') return JSON.stringify(script.shift());
      const r = replies[agent];
      return (Array.isArray(r) ? r.shift() : r) ?? `done ${agent}`;
    },
    maybeResetForNewTask() { return false; },
    getModelChoice: (_s, a) => models.get(a),
    getEffortChoice: (_s, a) => efforts.get(a),
    setModelChoice: (_s, a, m) => { models.set(a, m); return true; },
    setEffortChoice: (_s, a, e) => { efforts.set(a, e); return true; },
  };
}
const route = (target, extra = {}) => ({ decision: 'route', target, task: 'do it', ...extra });
const answer = { decision: 'answer', response: 'ok' };
const CHANGED = 'done\nCHANGES:\n- src/a.js — logic change';
const TRIVIAL = 'done\nTRIVIAL: yes\nCHANGES:\n- src/a.js — typo';
const run = (manager, power, extra = {}) => runPrompt({
  manager, sessionId: 'S', prompt: 'hi', emit: () => {}, control: new TaskControl(), projectPath: process.cwd(),
  confirm: async () => true, reviewDiff: async () => '', power, ...extra,
});
const callsOf = (m, agent) => m.calls.filter((c) => c.agent === agent);

test('normalizePower falls back to medium', () => {
  assert.equal(normalizePower('low'), 'low');
  assert.equal(normalizePower('HIGH'), 'high');
  assert.equal(normalizePower(undefined), 'medium');
  assert.equal(normalizePower('max'), 'medium');
});

test('the level note reaches aminDamon with the first message only', async () => {
  for (const power of ['low', 'medium', 'high']) {
    const m = fakeManager([route('coding'), answer]);
    await run(m, power);
    const [first, second] = callsOf(m, 'aminDamon');
    assert.ok(first.msg.includes(routerNote(power)), power);
    assert.ok(!second.msg.includes('POWER LEVEL'), power);
  }
});

test('without a level nothing is added (legacy callers)', async () => {
  const m = fakeManager([answer]);
  await run(m, undefined);
  assert.ok(!m.calls[0].msg.includes('POWER LEVEL'));
});

test('low refuses heavy models and high effort, using cheap defaults', async () => {
  const m = fakeManager([route('analyze', { model: 'claude-opus-5-5', heavy: true, effort: 'high' }), answer]);
  await run(m, 'low');
  assert.equal(callsOf(m, 'analyze')[0].model, 'claude-haiku-5-5');
  assert.equal(callsOf(m, 'analyze')[0].effort, 'medium');
});

test('low keeps a valid stronger pick for a complex task', async () => {
  const m = fakeManager([route('analyze', { model: 'claude-sonnet-5-5', effort: 'medium' }), answer]);
  await run(m, 'low');
  assert.equal(callsOf(m, 'analyze')[0].model, 'claude-sonnet-5-5');
  assert.equal(callsOf(m, 'analyze')[0].effort, 'medium');
});

test('low lowers the video floor', async () => {
  const m = fakeManager([route('video'), answer]);
  await run(m, 'low', { videoQualityGate: async () => null });
  assert.equal(callsOf(m, 'video')[0].model, 'claude-sonnet-5-5');
  assert.equal(callsOf(m, 'video')[0].effort, 'medium');
});

test('medium keeps the previous pick rules', async () => {
  const m = fakeManager([route('analyze', { model: 'claude-opus-5-5' }), answer]);
  await run(m, 'medium');
  assert.equal(callsOf(m, 'analyze')[0].model, undefined);
  assert.equal(callsOf(m, 'analyze')[0].effort, undefined);
});

test('high defaults to the strong model and high effort', async () => {
  const m = fakeManager([route('analyze'), answer]);
  await run(m, 'high');
  assert.equal(callsOf(m, 'analyze')[0].model, 'claude-opus-5-5');
  assert.equal(callsOf(m, 'analyze')[0].effort, 'high');
});

test('high allows heavy without the flag, xhigh, and a lighter pick', async () => {
  const strong = fakeManager([route('analyze', { model: 'claude-opus-5-5', effort: 'xhigh' }), answer]);
  await run(strong, 'high');
  assert.equal(callsOf(strong, 'analyze')[0].effort, 'xhigh');
  const light = fakeManager([route('analyze', { model: 'claude-haiku-5-5', effort: 'low' }), answer]);
  await run(light, 'high');
  assert.equal(callsOf(light, 'analyze')[0].model, 'claude-haiku-5-5');
});

test('max is never used on any level', async () => {
  const m = fakeManager([route('analyze', { effort: 'max' }), answer]);
  await run(m, 'high');
  assert.equal(callsOf(m, 'analyze')[0].effort, 'xhigh');
});

test('provider policies: codex has no xhigh, other providers use their own defaults', () => {
  assert.deepEqual(teamPickPolicy('high', 'codex').efforts, ['low', 'medium', 'high']);
  assert.equal(teamPickPolicy('low', 'google-genai').defaults('coding').model, 'gemini-3-flash');
  assert.equal(teamPickPolicy('high', 'openai-compatible').defaults('coding').model, 'gpt-5');
  assert.equal(teamPickPolicy('medium', 'claude'), null);
});

test('low skips the review of an ordinary change', async () => {
  const m = fakeManager([route('coding'), answer], { coding: CHANGED });
  await run(m, 'low');
  assert.equal(callsOf(m, 'reviewer').length, 0);
  assert.match(callsOf(m, 'aminDamon')[1].msg, /not independently reviewed/i);
});

test('low reviews a change aminDamon marked as risky', async () => {
  const m = fakeManager([route('coding', { review: true }), answer], { coding: CHANGED, reviewer: 'VERDICT: APPROVE' });
  await run(m, 'low');
  assert.equal(callsOf(m, 'reviewer').length, 1);
});

test('medium reviews an ordinary change and skips a trivial one', async () => {
  const a = fakeManager([route('coding'), answer], { coding: CHANGED });
  await run(a, 'medium');
  assert.equal(callsOf(a, 'reviewer').length, 1);
  const b = fakeManager([route('coding'), answer], { coding: TRIVIAL });
  await run(b, 'medium');
  assert.equal(callsOf(b, 'reviewer').length, 0);
});

test('high reviews even a trivial change, strictly and with a stronger reviewer', async () => {
  const m = fakeManager([route('coding'), answer], { coding: TRIVIAL });
  await run(m, 'high');
  const [rv] = callsOf(m, 'reviewer');
  assert.match(rv.msg, /STRICT REVIEW/);
  assert.equal(rv.model, 'claude-opus-5-5');
  assert.equal(rv.effort, 'high');
});

test('high re-reviews the fix once; medium reviews once per prompt', async () => {
  const script = () => [route('coding'), route('coding'), route('coding'), answer];
  const replies = () => ({ coding: [CHANGED, CHANGED, CHANGED], reviewer: ['VERDICT: CHANGES_REQUESTED\nMAJOR one', 'VERDICT: APPROVE', 'VERDICT: APPROVE'] });
  const high = fakeManager(script(), replies());
  await run(high, 'high');
  assert.equal(callsOf(high, 'reviewer').length, 2);
  assert.match(callsOf(high, 'reviewer')[1].msg, /Previous review:\nVERDICT: CHANGES_REQUESTED/);
  const medium = fakeManager(script(), replies());
  await run(medium, 'medium');
  assert.equal(callsOf(medium, 'reviewer').length, 1);
});

test('a parallel task keeps its review flag', () => {
  const d = normalizeParallel({ tasks: [{ target: 'flow', task: 'a', review: true }, { target: 'asking', task: 'b' }] });
  assert.equal(d.tasks[0].review, true);
  assert.equal(d.tasks[1].review, undefined);
});

test('changing the level drops earlier per-agent picks but keeps aminDamon', () => {
  const am = new AgentManager({ getProvider: () => 'claude' });
  am.setModelChoice('S', 'coding', 'claude-opus-5-5');
  am.setEffortChoice('S', 'coding', 'high');
  am.setModelChoice('S', 'aminDamon', 'claude-sonnet-5-5');
  am.setModelChoice('T', 'coding', 'claude-opus-5-5');
  am.applyPowerLevel('S', 'medium'); // the default level: nothing changes
  assert.equal(am.getModelChoice('S', 'coding'), 'claude-opus-5-5');
  am.applyPowerLevel('S', 'low');
  assert.equal(am.getModelChoice('S', 'coding'), undefined);
  assert.equal(am.getEffortChoice('S', 'coding'), undefined);
  assert.equal(am.getModelChoice('S', 'aminDamon'), 'claude-sonnet-5-5');
  assert.equal(am.getModelChoice('T', 'coding'), 'claude-opus-5-5');
  am.setModelChoice('S', 'coding', 'claude-haiku-5-5');
  am.applyPowerLevel('S', 'low'); // unchanged level: picks stay
  assert.equal(am.getModelChoice('S', 'coding'), 'claude-haiku-5-5');
});
