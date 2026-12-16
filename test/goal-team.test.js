const test = require('node:test');
const assert = require('node:assert');
const { AgentRegistry } = require('../src/main/agent-registry');
const { GoalStore, runGoal, goalPromptOptions, buildTeamPrompt } = require('../src/main/goal-store');
const { normalizeCabinetPerms, filterCabinetProposal } = require('../src/main/goal-cabinet');
const { normalizeProposal } = require('../src/main/cabinet-store');
const { runPrompt, TaskControl } = require('../src/main/orchestrator');
const { cabinetGrantPrompt } = require('../src/main/prompts');

// ---- goal-cabinet: permission validation + proposal filter ------------------------------------------------------------
test('normalizeCabinetPerms: only the four strict booleans survive; no delete, unknown keys ignored', () => {
  const { perms, notes } = normalizeCabinetPerms({ read: true, edit: 'yes', tick: true, add: false, delete: true, qa: true });
  assert.deepStrictEqual({ ...perms }, { read: true, edit: false, tick: true, add: false });
  assert.ok(!('delete' in perms) && !('qa' in perms));
  assert.ok(notes.some((n) => /delete/.test(n)) && notes.some((n) => /edit/.test(n)));
  assert.strictEqual(Object.keys(perms).length, 4);
  assert.ok(Object.isFrozen(perms));
  assert.strictEqual(normalizeCabinetPerms({ delete: true }).perms, null);
  assert.strictEqual(normalizeCabinetPerms(null).perms, null);
  assert.strictEqual(normalizeCabinetPerms([true]).perms, null);
  assert.strictEqual(normalizeCabinetPerms('read').perms, null);
});

test('filterCabinetProposal: add needs add, tick needs tick, edit needs edit, delete/removeItems never', () => {
  const add = normalizeProposal({ op: 'add', doc: { kind: 'note', title: 't', body: 'b' } });
  const del = normalizeProposal({ op: 'delete', docTitle: 'x' });
  const upd = normalizeProposal({ op: 'update', docTitle: 'x', changes: { title: 'T', addItems: [{ text: 'i', description: 'd' }], completeItems: ['a'], removeItems: ['b'] } });
  assert.strictEqual(filterCabinetProposal(add, { read: true, edit: true, tick: true, add: false }).proposal, null);
  assert.ok(filterCabinetProposal(add, { add: true }).proposal);
  const d = filterCabinetProposal(del, { read: true, edit: true, tick: true, add: true });
  assert.strictEqual(d.proposal, null);
  assert.match(d.dropped[0], /delete/);
  const onlyTick = filterCabinetProposal(upd, { tick: true });
  assert.deepStrictEqual(Object.keys(onlyTick.proposal.changes), ['completeItems']);
  assert.ok(onlyTick.dropped.some((x) => /removing/.test(x)));
  const all = filterCabinetProposal(upd, { read: true, edit: true, tick: true, add: true });
  assert.deepStrictEqual(Object.keys(all.proposal.changes).sort(), ['addItems', 'completeItems', 'title']);
  assert.strictEqual(filterCabinetProposal(upd, { read: true }).proposal, null);
  assert.strictEqual(filterCabinetProposal(upd, null).proposal, null);
});

test('registry stores validated cabinet grants only for dynamic agents; prompt mentions only granted powers', () => {
  const reg = new AgentRegistry();
  reg.register('S', { id: 'planner', role: 'p', cabinet: { read: true, add: true, delete: true } });
  reg.register('S', { id: 'plain', role: 'q' });
  assert.deepStrictEqual({ ...reg.cabinetPerms('S', 'planner') }, { read: true, edit: false, tick: false, add: true });
  assert.strictEqual(reg.cabinetPerms('S', 'plain'), null);
  assert.strictEqual(reg.cabinetPerms('S', 'coding'), null);
  assert.strictEqual(reg.cabinetPerms('OTHER', 'planner'), null);
  const p = cabinetGrantPrompt(reg.cabinetPerms('S', 'planner'));
  assert.match(p, /add:/);
  assert.ok(!/tick:/.test(p) && !/edit:/.test(p));
  assert.strictEqual(cabinetGrantPrompt(null), '');
});

// ---- runGoal iteration 0: the team ------------------------------------------------------------------------------------
const makeGoal = (agents = []) => {
  const goals = new GoalStore();
  goals.start('S', { text: 'build it' });
  if (agents.length) goals.saveAgents('S', agents, { ready: true });
  return goals;
};
const DONE = { response: 'ok\nGOAL_STATUS: done', trail: ['aminDamon', 'helper'] };

test('goal without a team: iteration 0 creates it before any task work', async () => {
  const goals = makeGoal();
  const registry = new AgentRegistry();
  const opts = goalPromptOptions({ goals, registry, sessionId: 'S' });
  const prompts = [];
  const r = await runGoal({
    goals, sessionId: 'S', registry,
    runStep: async ({ prompt, iteration }) => {
      prompts.push({ prompt, iteration });
      if (iteration === 0) { opts.registerAgents([{ id: 'helper', role: 'h', prompt: 'p', tools: ['Read'], cabinet: { tick: true } }]); return { response: 'Team ready', trail: ['aminDamon'] }; }
      return DONE;
    },
  });
  assert.strictEqual(r.stopped, 'done');
  assert.deepStrictEqual(prompts.map((p) => p.iteration), [0, 1]);
  assert.match(prompts[0].prompt, /ITERATION 0/);
  assert.strictEqual(r.iterations, 1); // iteration 0 is not counted
  assert.match(goals.get('S').steps[0].summary, /Team created: helper/);
  assert.deepStrictEqual({ ...registry.cabinetPerms('S', 'helper') }, { read: false, edit: false, tick: true, add: false });
});

test('team creation retries once (with the problems) and succeeds', async () => {
  const goals = makeGoal();
  const registry = new AgentRegistry();
  const opts = goalPromptOptions({ goals, registry, sessionId: 'S' });
  const prompts = [];
  const r = await runGoal({
    goals, sessionId: 'S', registry,
    runStep: async ({ prompt, iteration }) => {
      prompts.push(prompt);
      if (iteration === 0 && prompts.length === 1) { opts.registerAgents([{ id: 'coding', role: 'clash' }]); return { response: 'oops' }; }
      if (iteration === 0) { opts.registerAgents([{ id: 'builder', role: 'b' }]); return { response: 'ok' }; }
      return DONE;
    },
  });
  assert.strictEqual(r.stopped, 'done');
  assert.strictEqual(prompts.length, 3);
  assert.match(prompts[1], /RETRY/);
  assert.match(prompts[1], /reserved/); // the failure note of attempt 1 is handed back
});

test('team creation failing twice pauses the goal with reason "team" and never starts the task', async () => {
  const goals = makeGoal();
  const registry = new AgentRegistry();
  const iterations = [];
  const events = [];
  const r = await runGoal({ goals, sessionId: 'S', registry, emit: (e) => events.push(e.event), runStep: async ({ iteration }) => { iterations.push(iteration); return { response: 'no agents here' }; } });
  assert.deepStrictEqual(iterations, [0, 0]);
  assert.strictEqual(r.stopped, 'team');
  const g = goals.get('S');
  assert.strictEqual(g.status, 'paused');
  assert.strictEqual(g.pauseReason, 'team');
  assert.ok(events.includes('team_failed'));
  assert.ok(g.history.some((h) => h.type === 'stop' && h.reason === 'team'));
});

test('a paused goal that already has agents skips iteration 0 (they are re-registered from goal.agents)', async () => {
  const goals = makeGoal([{ id: 'helper', role: 'h', prompt: '', tools: [], model: null, effort: null }]);
  const registry = new AgentRegistry();
  const iterations = [];
  const r = await runGoal({ goals, sessionId: 'S', registry, runStep: async ({ iteration }) => { iterations.push(iteration); return DONE; } });
  assert.deepStrictEqual(iterations, [1]);
  assert.strictEqual(r.stopped, 'done');
  assert.ok(registry.dynamicDef('S', 'helper'));
});

test('without a registry (or requireTeam:false) there is no team step', async () => {
  const goals = makeGoal();
  const iterations = [];
  await runGoal({ goals, sessionId: 'S', runStep: async ({ iteration }) => { iterations.push(iteration); return DONE; } });
  assert.deepStrictEqual(iterations, [1]);
  const g2 = makeGoal();
  const it2 = [];
  await runGoal({ goals: g2, sessionId: 'S', registry: new AgentRegistry(), requireTeam: false, runStep: async ({ iteration }) => { it2.push(iteration); return DONE; } });
  assert.deepStrictEqual(it2, [1]);
});

test('buildTeamPrompt carries the goal and, on retry, the problems', () => {
  const p = buildTeamPrompt({ text: 'G', budgetUsd: 2 }, { attempt: 2, problems: ['x broke'] });
  assert.match(p, /GOAL: G/);
  assert.match(p, /\$2\.00/);
  assert.match(p, /RETRY/);
  assert.match(p, /x broke/);
});

// ---- orchestrator: restricted routing + cabinet auto-apply ------------------------------------------------------------
function teamManager(replies, agentReplies = {}) {
  const registry = new AgentRegistry();
  registry.register('S', { id: 'helper', role: 'helps', cabinet: { read: true, tick: true, add: true } });
  const calls = [];
  const msgs = [];
  return {
    registry, calls, msgs,
    async sendToAgent(sessionId, agent, msg) {
      calls.push(agent);
      msgs.push([agent, msg]);
      if (agent === 'aminDamon') { const n = replies.shift(); return typeof n === 'string' ? n : JSON.stringify(n); }
      return agentReplies[agent] || `done ${agent}`;
    },
    maybeResetForNewTask() { return false; },
  };
}
const goRun = (manager, extra) => runPrompt({ manager, sessionId: 'S', prompt: 'hi', emit: () => {}, notify: () => {}, control: new TaskControl(), projectPath: process.cwd(), confirm: async () => true, ...extra });

test('goal mode: routing to a built-in agent other than reviewer/docs is refused and re-asked; team agents work', async () => {
  const m = teamManager([{ decision: 'route', target: 'coding', task: 't' }, { decision: 'route', target: 'helper', task: 't' }, { decision: 'answer', response: 'finished' }]);
  const out = await goRun(m, { restrictBuiltins: true });
  assert.strictEqual(out.response, 'finished');
  assert.ok(!m.calls.includes('coding'));
  assert.ok(m.calls.includes('helper'));
  assert.match(m.msgs.find(([a], i) => a === 'aminDamon' && i > 0)[1], /may not route to "coding"/);
});

test('goal mode: reviewer and docs stay routable', async () => {
  const m = teamManager([{ decision: 'route', target: 'reviewer', task: 't' }, { decision: 'route', target: 'docs', task: 't' }, { decision: 'answer', response: 'fin' }]);
  await goRun(m, { restrictBuiltins: true });
  assert.ok(m.calls.includes('reviewer') && m.calls.includes('docs'));
});

test('without restrictBuiltins nothing changes: coding is routable', async () => {
  const m = teamManager([{ decision: 'route', target: 'coding', task: 't' }, { decision: 'answer', response: 'fin' }]);
  await goRun(m, {});
  assert.ok(m.calls.includes('coding'));
});

test('goal mode: a granted agent\'s cabinet proposals are auto-applied (permitted part only), audited, no approval dialog', async () => {
  const proposals = [
    'CABINET_PROPOSE: {"op":"add","reason":"r","doc":{"kind":"checklist","title":"Plan","items":[{"text":"a","description":"d"}]}}',
    'CABINET_PROPOSE: {"op":"delete","docTitle":"Old","reason":"r"}',
    'CABINET_PROPOSE: {"op":"update","docTitle":"Plan","reason":"r","changes":{"completeItems":["a"],"removeItems":["b"]}}',
  ].join('\n');
  const m = teamManager([{ decision: 'route', target: 'helper', task: 't' }, { decision: 'answer', response: 'fin' }], { helper: `work done\n${proposals}` });
  const applied = [];
  const denied = [];
  let approvalAsked = 0;
  const grant = (agent) => m.registry.cabinetPerms('S', agent);
  const out = await goRun(m, {
    restrictBuiltins: true,
    cabinetGrant: grant,
    cabinetIndex: async () => 'Cabinet documents: INDEX',
    applyCabinetAuto: async (agent, ps) => { applied.push(...ps.map((p) => `${agent}:${p.op}`)); return ['📌 auto']; },
    auditCabinetDenied: (agent, dropped) => denied.push(...dropped),
    proposeCabinet: async () => { approvalAsked++; return []; },
  });
  assert.deepStrictEqual(applied, ['helper:add', 'helper:update']);
  assert.strictEqual(approvalAsked, 0);
  assert.ok(denied.some((d) => /delete/.test(d)) && denied.some((d) => /removing/.test(d)));
  assert.match(out.response, /auto/);
  assert.match(out.response, /refused/);
  const helperMsg = m.msgs.find(([a]) => a === 'helper')[1];
  assert.match(helperMsg, /INDEX/); // read grant: the cabinet index reaches the agent
});

test('goal mode: an agent without a grant still goes through user approval (and gets no cabinet index)', async () => {
  const m = teamManager([{ decision: 'route', target: 'reviewer', task: 't' }, { decision: 'answer', response: 'fin' }], { reviewer: 'ok\nCABINET_PROPOSE: {"op":"add","reason":"r","doc":{"kind":"note","title":"N","body":"b"}}' });
  let approvals = 0;
  let autos = 0;
  await goRun(m, {
    restrictBuiltins: true,
    cabinetGrant: (a) => m.registry.cabinetPerms('S', a),
    cabinetIndex: async () => 'IDX',
    applyCabinetAuto: async () => { autos++; return []; },
    proposeCabinet: async () => { approvals++; return []; },
  });
  assert.strictEqual(approvals, 1);
  assert.strictEqual(autos, 0);
  assert.ok(!m.msgs.find(([a]) => a === 'reviewer')[1].includes('IDX'));
});

test('goalPromptOptions: the grant is live only while the goal runs; applies are audited in the goal history', async () => {
  const goals = makeGoal();
  const registry = new AgentRegistry();
  registry.register('S', { id: 'helper', role: 'h', cabinet: { add: true } });
  const applied = [];
  const o = goalPromptOptions({ goals, registry, sessionId: 'S', cabinet: { apply: async (agent, p) => { applied.push(p.op); return { ok: true, message: 'added “Plan”' }; }, index: async () => '', onChanged: () => {} } });
  assert.strictEqual(o.restrictBuiltins, true);
  assert.ok(o.cabinetGrant('helper').add);
  assert.strictEqual(o.cabinetGrant('coding'), null);
  const notes = await o.applyCabinetAuto('helper', [{ op: 'add', doc: { kind: 'note', title: 'Plan' } }], o.cabinetGrant('helper'));
  assert.deepStrictEqual(applied, ['add']);
  assert.match(notes[0], /auto/);
  const audit = goals.get('S').history.filter((h) => h.type === 'cabinet');
  assert.strictEqual(audit.length, 1);
  assert.strictEqual(audit[0].agent, 'helper');
  assert.strictEqual(audit[0].ok, true);
  assert.deepStrictEqual(audit[0].perms, { read: false, edit: false, tick: false, add: true });
  goals.pause('S', 'user');
  assert.strictEqual(o.cabinetGrant('helper'), null); // paused goal: back to the normal approval flow
  goals.cancel('S');
  assert.strictEqual(o.cabinetGrant('helper'), null);
});

test('pausing between cabinet proposals preserves the committed audit and prevents the second write', async () => {
  const goals = makeGoal();
  const registry = new AgentRegistry();
  registry.register('S', { id: 'helper', cabinet: { add: true } });
  const titles = [];
  const options = goalPromptOptions({ goals, registry, sessionId: 'S', cabinet: {
    async apply(_agent, proposal, canApply) {
      assert.ok(canApply());
      titles.push(proposal.doc.title);
      goals.pause('S');
      return { ok: true, message: proposal.doc.title };
    },
  } });
  const proposals = ['first', 'second'].map(title => ({ op: 'add', doc: { kind: 'note', title } }));
  await options.applyCabinetAuto('helper', proposals, options.cabinetGrant('helper'));
  assert.deepStrictEqual(titles, ['first']);
  assert.deepStrictEqual(goals.get('S').history.filter(h => h.type === 'cabinet').map(h => h.ok), [true]);
});
