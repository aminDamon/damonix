const test = require('node:test');
const assert = require('node:assert');
const { GoalStore, runGoal, parseGoalReply, buildGoalPrompt, makeAgentRegistrar, goalPromptOptions, GOAL_LIMITS } = require('../src/main/goal-store');
const { AgentRegistry } = require('../src/main/agent-registry');
const { runPrompt, TaskControl } = require('../src/main/orchestrator');
const { GOAL_MODE_RULES } = require('../src/main/prompts');

// Goal mode phase 2: runGoal loop, goal prompt, agent creation, reviewer integration.
const WORKED = ['aminDamon', 'coding'];
const successfulWork = [{ agent: 'coding', ok: true }];
const reply = (status, trail = WORKED, extra = {}) => ({
  response: `step\nGOAL_STATUS: ${status}`, trail, handoffs: trail === WORKED ? successfulWork : [], ...extra,
});

test('parseGoalReply: status, question, marker lines removed', () => {
  assert.deepStrictEqual(parseGoalReply('all good\nGOAL_STATUS: Done'), { status: 'done', question: null, text: 'all good' });
  for (const sample of ['```\nGOAL_STATUS: done\n```', '> GOAL_STATUS: done', '    GOAL_STATUS: done', 'GOAL_STATUS: done\nMore work']) {
    assert.strictEqual(parseGoalReply(sample).status, null);
  }
  assert.strictEqual(parseGoalReply('x\nGOAL_STATUS: continue').status, 'continue');
  const q = parseGoalReply('blocked\nGOAL_QUESTION: which key?\nGOAL_STATUS: continue');
  assert.strictEqual(q.question, 'which key?');
  assert.strictEqual(parseGoalReply('no marker').status, null);
});

test('goal prompt: full rules first, reminder later; minimal questions + mandatory review are in the rules', () => {
  const g = { text: 'ship it', budgetUsd: 5, spentUsd: 1.234, steps: [{ n: 1, agent: 'aminDamon', summary: 'did a' }] };
  const first = buildGoalPrompt(g, { iteration: 1, maxIterations: 20 });
  assert.ok(first.includes(GOAL_MODE_RULES));
  assert.match(first, /AS LITTLE AS POSSIBLE/);
  assert.match(first, /review stays MANDATORY/);
  assert.match(first, /\$5\.00.*\$1\.23/);
  assert.match(first, /#1 aminDamon: did a/);
  const later = buildGoalPrompt(g, { iteration: 2, maxIterations: 20, first: false, answer: 'use sqlite' });
  assert.ok(!later.includes(GOAL_MODE_RULES));
  assert.match(later, /use sqlite/);
});

test('runGoal: loops until GOAL_STATUS done, records steps and cost', async () => {
  const gs = new GoalStore();
  gs.start('A', { text: 'g' });
  const script = [reply('continue', WORKED, { costUsd: 0.5 }), reply('continue'), reply('done', WORKED, { costUsd: 0.25 })];
  const prompts = [];
  const r = await runGoal({ goals: gs, sessionId: 'A', runStep: async ({ prompt }) => { prompts.push(prompt); return script.shift(); } });
  assert.strictEqual(r.stopped, 'done');
  assert.strictEqual(r.iterations, 3);
  const g = gs.get('A');
  assert.strictEqual(g.status, 'done');
  assert.strictEqual(g.steps.length, 3);
  assert.strictEqual(g.spentUsd, 0.75);
  assert.ok(prompts[0].includes(GOAL_MODE_RULES) && !prompts[1].includes(GOAL_MODE_RULES));
});

test('runGoal: iteration cap, budget cap, stall and error pause the goal (and are resumable)', async () => {
  const gs = new GoalStore();
  gs.start('A', { text: 'g' });
  let r = await runGoal({ goals: gs, sessionId: 'A', maxIterations: 2, runStep: async () => reply('continue') });
  assert.strictEqual(r.stopped, 'max_iterations');
  assert.strictEqual(gs.get('A').status, 'paused');
  gs.resume('A');
  r = await runGoal({ goals: gs, sessionId: 'A', maxIterations: 1, runStep: async () => reply('done') });
  assert.strictEqual(r.stopped, 'done');

  gs.start('B', { text: 'g', budgetUsd: 1 });
  r = await runGoal({ goals: gs, sessionId: 'B', runStep: async () => reply('continue', WORKED, { costUsd: 0.6 }) });
  assert.strictEqual(r.stopped, 'budget');
  assert.strictEqual(r.iterations, 2);
  assert.strictEqual(gs.get('B').status, 'paused');
  gs.setBudget('B', 5);
  gs.resume('B');
  r = await runGoal({ goals: gs, sessionId: 'B', runStep: async () => reply('done') });
  assert.strictEqual(r.stopped, 'done');

  gs.start('C', { text: 'g' });
  r = await runGoal({ goals: gs, sessionId: 'C', runStep: async () => ({ response: 'chatting', trail: ['aminDamon'] }) });
  assert.strictEqual(r.stopped, 'stalled');
  assert.strictEqual(r.iterations, GOAL_LIMITS.MAX_STALLS);

  gs.start('D', { text: 'g' });
  r = await runGoal({ goals: gs, sessionId: 'D', runStep: async () => { throw new Error('boom'); } });
  assert.strictEqual(r.stopped, 'error');
  assert.strictEqual(gs.get('D').status, 'paused');
  assert.match(gs.get('D').steps[0].summary, /boom/);
});

test('runGoal: stall detection follows real work, not the GOAL_STATUS marker', async () => {
  // (1) worked=true without any marker resets stalls: it never stalls, it runs until the iteration cap.
  const gs = new GoalStore();
  gs.start('A', { text: 'g' });
  let r = await runGoal({ goals: gs, sessionId: 'A', maxIterations: GOAL_LIMITS.MAX_STALLS + 3, runStep: async () => ({ response: 'worked, no marker', trail: WORKED, handoffs: successfulWork }) });
  assert.strictEqual(r.stopped, 'max_iterations');
  assert.strictEqual(r.iterations, GOAL_LIMITS.MAX_STALLS + 3);

  // Idle, worked, idle, worked ... never reaches MAX_STALLS in a row (the reset happens without a marker).
  gs.start('B', { text: 'g' });
  let n = 0;
  r = await runGoal({ goals: gs, sessionId: 'B', maxIterations: 6, runStep: async () => ({ response: 'x', trail: WORKED, handoffs: n++ % 2 ? successfulWork : [] }) });
  assert.strictEqual(r.stopped, 'max_iterations');

  // (2) worked=false with a marker present still stalls after MAX_STALLS idle iterations (well before the cap).
  gs.start('C', { text: 'g' });
  r = await runGoal({ goals: gs, sessionId: 'C', maxIterations: GOAL_LIMITS.MAX_STALLS + 5, runStep: async () => reply('continue', WORKED, { handoffs: [{ agent: 'coding', ok: false }] }) });
  assert.strictEqual(r.stopped, 'stalled');
  assert.strictEqual(r.iterations, GOAL_LIMITS.MAX_STALLS);
  assert.strictEqual(gs.get('C').status, 'paused');
});

test('runGoal: question pauses and the answer reaches the next prompt; cancel / external pause stop the loop; chats stay isolated', async () => {
  const gs = new GoalStore();
  gs.start('A', { text: 'g' });
  gs.start('B', { text: 'other' });
  let r = await runGoal({ goals: gs, sessionId: 'A', runStep: async () => ({ response: 'need key\nGOAL_QUESTION: which key?', trail: WORKED }) });
  assert.strictEqual(r.stopped, 'question');
  assert.strictEqual(gs.get('A').status, 'paused_question');
  assert.strictEqual(gs.get('A').pendingQuestion, 'which key?');
  gs.resume('A');
  let seen = '';
  r = await runGoal({ goals: gs, sessionId: 'A', answer: 'key-1', runStep: async ({ prompt }) => { seen = prompt; return reply('done'); } });
  assert.match(seen, /key-1/);
  assert.strictEqual(r.stopped, 'done');

  gs.start('C', { text: 'g' });
  r = await runGoal({ goals: gs, sessionId: 'C', runStep: async () => ({ response: 'x', cancelled: true, trail: ['aminDamon'] }) });
  assert.strictEqual(r.stopped, 'cancelled');
  assert.strictEqual(gs.get('C').status, 'cancelled');

  gs.start('E', { text: 'g' });
  r = await runGoal({ goals: gs, sessionId: 'E', runStep: async () => { gs.pause('E'); return reply('continue'); } });
  assert.strictEqual(r.status, 'paused');
  assert.strictEqual(gs.get('B').status, 'running'); // untouched
  assert.strictEqual(gs.get('B').steps.length, 0);
});

test('makeAgentRegistrar: rejects the entire invalid team, then accepts the corrected profile only in its chat', () => {
  const reg = new AgentRegistry();
  const make = makeAgentRegistrar(reg, 'A');
  const notes = make([
    { id: 'scribe', role: 'writer', prompt: 'p', tools: ['Read', 'Edit', 'mcp__x'], model: 'nope', effort: 'HIGH' },
    { id: 'coding', role: 'clash' },
    { id: 'scribe', role: 'dup' },
  ]);
  assert.deepStrictEqual(reg.dynamicIds('A'), []);
  assert.ok(notes.some((n) => /mcp__x/.test(n)));
  assert.ok(notes.some((n) => /reserved/.test(n)));
  assert.match(make([{ id: 'scribe', model: 'nope' }])[0], /unsupported model/);
  assert.deepStrictEqual(make([{ id: 'scribe', tools: ['Read', 'Edit'], effort: 'HIGH' }]), []);
  const d = reg.dynamicDef('A', 'scribe');
  assert.deepStrictEqual(d.tools, ['Read', 'Edit']);
  assert.strictEqual(d.model, null);
  assert.strictEqual(d.effort, 'high');
  assert.match(make([{ id: 'scribe' }])[0], /already registered/);
  assert.strictEqual(reg.dynamicDef('B', 'scribe'), null);
});

test('goalPromptOptions: auto-confirms passes and flags paused_question during an agent question', async () => {
  const gs = new GoalStore();
  gs.start('A', { text: 'g' });
  let during = null;
  const o = goalPromptOptions({ goals: gs, registry: new AgentRegistry(), sessionId: 'A', askUser: async () => { during = gs.get('A').status; return { q1: 'x' }; } });
  assert.strictEqual(await o.confirm('coding', 2), true);
  assert.deepStrictEqual(await o.askUser('coding', { summary: 's', questions: [] }), { q1: 'x' });
  assert.strictEqual(during, 'paused_question');
  assert.strictEqual(gs.get('A').status, 'running');
});

test('orchestrator: aminDamon creates an agent and routes to it in one reply; a file-writing custom agent gets the mandatory review', async () => {
  const reg = new AgentRegistry();
  const calls = [];
  const script = [
    { decision: 'route', target: 'scribe', task: 'write it', agents: [{ id: 'scribe', role: 'writer', prompt: 'write', tools: ['Read', 'Edit'] }] },
    { decision: 'answer', response: 'finished\nGOAL_STATUS: done' },
  ];
  const manager = {
    registry: reg,
    maybeResetForNewTask() { return false; },
    resetAgent() {},
    async sendToAgent(sid, agent) {
      calls.push(agent);
      if (agent === 'aminDamon') return JSON.stringify(script.shift());
      if (agent === 'scribe') return 'ok\nCHANGES:\n- src/a.js - new';
      if (agent === 'reviewer') return 'VERDICT: APPROVE';
      return 'x';
    },
  };
  const gs = new GoalStore();
  gs.start('S', { text: 'g' });
  const out = await runPrompt({
    manager, sessionId: 'S', prompt: 'p', emit() {}, control: new TaskControl(), projectPath: process.cwd(),
    reviewDiff: async () => '',
    ...goalPromptOptions({ goals: gs, registry: reg, sessionId: 'S' }),
  });
  assert.deepStrictEqual(calls, ['aminDamon', 'scribe', 'reviewer', 'aminDamon']);
  assert.match(out.response, /GOAL_STATUS: done/);
  assert.ok(reg.dynamicDef('S', 'scribe'));
});
