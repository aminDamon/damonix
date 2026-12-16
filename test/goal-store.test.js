const test = require('node:test');
const assert = require('node:assert');
const { GoalStore } = require('../src/main/goal-store');
const { AgentRegistry } = require('../src/main/agent-registry');
const { AGENT_IDS, TARGET_AGENTS } = require('../src/shared/constants');

test('goal state is isolated between chats', () => {
  const gs = new GoalStore();
  gs.start('A', { text: 'goal A', budgetUsd: 5 });
  assert.strictEqual(gs.get('B'), null);
  gs.start('B', { text: 'goal B' });
  gs.addStep('A', { agent: 'coding', summary: 'x', costUsd: 1.5 });
  gs.pause('A');
  gs.askQuestion('B', 'which db?');
  const a = gs.get('A');
  const b = gs.get('B');
  assert.strictEqual(a.status, 'paused');
  assert.strictEqual(a.spentUsd, 1.5);
  assert.strictEqual(a.steps.length, 1);
  assert.strictEqual(b.status, 'paused_question');
  assert.strictEqual(b.pendingQuestion, 'which db?');
  assert.strictEqual(b.spentUsd, 0);
  assert.strictEqual(b.steps.length, 0);
  assert.strictEqual(b.budgetUsd, null);
  gs.cancel('A');
  assert.ok(gs.isActive('B'));
  assert.ok(!gs.isActive('A'));
});

test('reads are copies; budget, double start and validation', () => {
  const gs = new GoalStore();
  gs.start('A', { text: 't', budgetUsd: 1 });
  gs.get('A').steps.push('junk');
  assert.strictEqual(gs.get('A').steps.length, 0);
  assert.throws(() => gs.start('A', { text: 'again' }));
  assert.throws(() => gs.start('C', { text: '' }));
  assert.throws(() => gs.start('C', { text: 'x', budgetUsd: -1 }));
  gs.addCost('A', 0.4);
  assert.ok(!gs.budgetExceeded('A'));
  gs.addCost('A', 0.6);
  assert.ok(gs.budgetExceeded('A'));
  gs.complete('A');
  assert.doesNotThrow(() => gs.start('A', { text: 'new one' })); // a finished goal can be replaced
});

test('goal state persists through an electron-store-like object', () => {
  const data = {};
  const store = { get: (k) => data[k], set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } };
  new GoalStore({ store }).start('A', { text: 'persist' });
  assert.strictEqual(new GoalStore({ store }).get('A').text, 'persist');
});

test('agent registry: custom agents are per chat; built-ins always present', () => {
  const r = new AgentRegistry();
  assert.deepStrictEqual(r.ids('A'), AGENT_IDS);
  assert.deepStrictEqual(r.targets('A'), TARGET_AGENTS);
  r.register('A', { id: 'translator', role: 'Translator' });
  assert.ok(r.has('A', 'translator') && r.hasTarget('A', 'translator'));
  assert.ok(!r.has('B', 'translator') && !r.hasTarget('B', 'translator'));
  assert.ok(r.ids('A').includes('translator') && !r.ids('B').includes('translator'));
  assert.throws(() => r.register('A', { id: 'coding' }));
  assert.throws(() => r.register('A', { id: 'translator' }));
  assert.throws(() => r.register('A', { id: 'bad id!' }));
  r.clearSession('A');
  assert.ok(!r.has('A', 'translator'));
});

test('manager resolves a dynamic agent profile/prompt from the registry, per chat', () => {
  const { AgentManager } = require('../src/main/agent-manager');
  const m = new AgentManager();
  m.registry.register('A', { id: 'translator', role: 'Translator', prompt: 'Translate to French.', tools: ['Read'], model: 'claude-haiku-5-5', effort: 'low' });
  const p = m._profileFor('A', 'translator');
  assert.deepStrictEqual(p.tools, ['Read']);
  assert.strictEqual(p.model, 'claude-haiku-5-5');
  assert.strictEqual(p.effort, 'low');
  assert.strictEqual(p.mcp, 'none');
  assert.match(m._promptFor('A', 'translator'), /Translate to French\./);
  assert.strictEqual(m.effectiveEffort('A', 'translator'), 'low');
  // another chat does not see it; built-ins keep their static profile/prompt
  assert.strictEqual(m._profileFor('B', 'translator').tools, null);
  assert.strictEqual(m._profileFor('A', 'coding').model, require('../src/main/agent-profiles').getProfile('coding').model);
  assert.strictEqual(m._promptFor('A', 'coding'), require('../src/main/prompts').SYSTEM_PROMPTS.coding);
});

// Goal mode phase 3: spending cap, restart recovery, paused_question answers.
const { runGoal, restoreGoalAgents, goalPromptOptions } = require('../src/main/goal-store');
const mkStore = () => { const data = {}; return { data, get: (k) => data[k], set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } }; };

test('budget stop pauses with reason "budget"; resume needs a raised cap; setBudget({resume}) continues', async () => {
  const gs = new GoalStore();
  gs.start('A', { text: 'g', budgetUsd: 1 });
  const r = await runGoal({ goals: gs, sessionId: 'A', runStep: async () => ({ response: 'x\nGOAL_STATUS: continue', trail: ['aminDamon', 'coding'], costUsd: 1.5 }) });
  assert.strictEqual(r.stopped, 'budget');
  assert.strictEqual(gs.get('A').status, 'paused');
  assert.strictEqual(gs.get('A').pauseReason, 'budget');
  assert.throws(() => gs.resume('A'), /Spending cap/);
  gs.setBudget('A', 1.2, { resume: true }); // still below the spend: stays paused
  assert.strictEqual(gs.get('A').status, 'paused');
  gs.setBudget('A', 5, { resume: true });
  assert.strictEqual(gs.get('A').status, 'running');
  assert.strictEqual(gs.get('A').pauseReason, null);
});

test('restart: a running goal comes back paused/"restart" with spend and steps kept', () => {
  const store = mkStore();
  const a = new GoalStore({ store });
  a.start('A', { text: 'g', budgetUsd: 3 });
  a.addStep('A', { agent: 'coding', summary: 's', costUsd: 0.5 });
  a.start('B', { text: 'h' });
  a.pause('B', 'budget');
  const b = new GoalStore({ store });
  assert.deepStrictEqual(b.recovered, ['A']);
  const g = b.get('A');
  assert.strictEqual(g.status, 'paused');
  assert.strictEqual(g.pauseReason, 'restart');
  assert.strictEqual(g.spentUsd, 0.5);
  assert.strictEqual(g.steps.length, 1);
  assert.strictEqual(b.get('B').pauseReason, 'budget'); // other goals keep their own reason
  assert.doesNotThrow(() => b.resume('A'));
});

test('paused_question: aminDamon question survives a restart, an agent dialog does not; the answer is persisted and consumed', async () => {
  const store = mkStore();
  const a = new GoalStore({ store });
  a.start('A', { text: 'g' });
  a.askQuestion('A', 'which db?');
  a.start('B', { text: 'h' });
  a.askQuestion('B', 'coding asked: x', 'agent');
  const b = new GoalStore({ store });
  assert.strictEqual(b.get('A').status, 'paused_question');
  assert.strictEqual(b.get('A').pendingQuestion, 'which db?');
  assert.strictEqual(b.get('B').status, 'paused');
  assert.throws(() => b.answerQuestion('B', 'x'), /not waiting/);
  assert.throws(() => b.answerQuestion('A', '  '), /Answer required/);
  b.answerQuestion('A', 'sqlite');
  assert.strictEqual(b.get('A').status, 'running');
  assert.strictEqual(new GoalStore({ store }).get('A').pendingAnswer, 'sqlite'); // persisted before the loop ran
  const prompts = [];
  await runGoal({ goals: b, sessionId: 'A', runStep: async ({ prompt }) => { prompts.push(prompt); return { response: 'ok\nGOAL_STATUS: done', answerDelivered: true, trail: ['aminDamon', 'coding'] }; } });
  assert.match(prompts[0], /user answered your question: sqlite/);
  assert.strictEqual(b.get('A').pendingAnswer, '');
});

test('restart: custom agents saved with the goal are re-registered by runGoal', async () => {
  const store = mkStore();
  const reg1 = new AgentRegistry();
  const a = new GoalStore({ store });
  a.start('A', { text: 'g' });
  const o = goalPromptOptions({ goals: a, registry: reg1, sessionId: 'A' });
  assert.deepStrictEqual(o.registerAgents([{ id: 'helper', role: 'h', prompt: 'p', tools: ['Read'] }]), []);
  const b = new GoalStore({ store });
  const reg2 = new AgentRegistry();
  assert.deepStrictEqual(restoreGoalAgents({ goals: b, registry: reg2, sessionId: 'A' }), ['helper']);
  assert.deepStrictEqual(restoreGoalAgents({ goals: b, registry: reg2, sessionId: 'A' }), []); // idempotent
  const reg3 = new AgentRegistry();
  b.resume('A');
  await runGoal({ goals: b, sessionId: 'A', registry: reg3, runStep: async () => ({ response: 'GOAL_STATUS: done', trail: ['aminDamon', 'coding'] }) });
  assert.ok(reg3.has('A', 'helper'));
});
