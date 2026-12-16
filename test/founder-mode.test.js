const test = require('node:test');
const assert = require('node:assert');
const { runPrompt, TaskControl } = require('../src/main/orchestrator');
const { AgentRegistry } = require('../src/main/agent-registry');
const { FounderStore } = require('../src/main/founder-store');
const { createFounderRuntime } = require('../src/main/founder-runtime');
const { FOUNDER_DIRECTOR_PROMPT, employeeRules } = require('../src/main/founder-prompts');
const { AgentManager } = require('../src/main/agent-manager');

const P = process.cwd();
const PROMPT = 'You implement features in this repo. Keep changes small and focused, end with a CHANGES: list.';

/** Fake manager with a real registry: aminDamon replies come from `script`, employees from `replies[agent]`. */
function setup(script, replies = {}) {
  const founders = new FounderStore();
  founders.setEnabled(P, true);
  const calls = [];
  const manager = {
    registry: new AgentRegistry(),
    calls,
    async sendToAgent(sessionId, agent, msg) {
      calls.push({ agent, msg });
      if (agent === 'aminDamon') { const n = script.shift(); return typeof n === 'string' ? n : JSON.stringify(n); }
      const r = replies[agent];
      return typeof r === 'function' ? r(msg) : r ?? `done ${agent}`;
    },
    resetAgent() {},
    maybeResetForNewTask() { return false; },
  };
  const runtime = createFounderRuntime({
    founders: () => founders, manager,
    agentCatalog: { anySkill: (n) => (n === 'brainstorming' ? { name: n } : null), overviewFor: () => '' },
    agentSkills: {}, skillsRoot: () => require('os').tmpdir(),
    installSkill: async () => ({ ok: true }),
    proposeMcp: async () => ({ notes: ['approved'], installed: true }),
    providerTools: () => ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write'],
  });
  const opts = (extra = {}) => ({
    manager, sessionId: 'S', prompt: 'build the login page', emit: () => {}, notify: () => {}, control: new TaskControl(), projectPath: P,
    confirm: async () => true, founder: runtime.hooks({ sessionId: 'S', taskId: null, projectPath: P }), ...extra,
  });
  return { founders, manager, calls, runtime, opts };
}

const hireDev = { op: 'hire', id: 'dev', title: 'Frontend developer', role: 'builds UI', department: 'Engineering', prompt: PROMPT, tools: ['Read', 'Edit'] };
const hireRev = { op: 'hire', id: 'rev', title: 'Code reviewer', role: 'reviews changes', department: 'Quality', prompt: 'You review every change for bugs and regressions. Never edit files.', tools: ['Read', 'Grep'], reviews: true };

test('aminDamon starts alone, hires and routes to the new employee in one reply', async () => {
  const { founders, calls, opts } = setup([
    { decision: 'route', target: 'dev', task: '', staff: [hireDev, hireRev], learn: [{ kind: 'goal', text: 'The project needs a login page first.' }] },
    { decision: 'answer', response: 'Login page is ready.' },
  ], { dev: 'Built it.\nCHANGES:\n- src/login.jsx — new page\nTRIVIAL: yes\nLEARNED: [fact] The UI uses Tailwind with a dark theme by default.' });
  const result = await runPrompt(opts());
  assert.deepStrictEqual(calls.map((c) => c.agent), ['aminDamon', 'dev', 'aminDamon']);
  assert.match(calls[0].msg, /FOUNDER MODE[\s\S]*nobody yet/);
  assert.match(result.response, /Login page is ready[\s\S]*Hired \*\*dev\*\*/);
  // the employee's lesson was learned and stripped from what aminDamon sees
  assert.doesNotMatch(calls[2].msg, /LEARNED/);
  assert.strictEqual(founders.employee(P, 'dev').memory[0].kind, 'fact');
  assert.strictEqual(founders.employee(P, 'dev').stats.tasks, 1);
  assert.strictEqual(founders.get(P).director.memory.length, 1);
});

test('built-in agents are not routable in founder mode; aminDamon is asked again', async () => {
  const { calls, opts } = setup([
    { decision: 'route', target: 'coding', task: 'x' },
    { decision: 'answer', response: 'I will hire someone first.' },
  ]);
  const result = await runPrompt(opts());
  assert.deepStrictEqual(calls.map((c) => c.agent), ['aminDamon', 'aminDamon']);
  assert.match(calls[1].msg, /not on your staff[\s\S]*no employees yet/);
  assert.strictEqual(result.response, 'I will hire someone first.');
});

test('a plain-text reply of aminDamon is the answer (no fallback to a built-in agent)', async () => {
  const { calls, opts } = setup(['This project is a React app.']);
  const result = await runPrompt(opts());
  assert.deepStrictEqual(calls.map((c) => c.agent), ['aminDamon']);
  assert.strictEqual(result.response, 'This project is a React app.');
});

test('the reviewer employee runs the mandatory review and its verdict feeds the stats', async () => {
  const { founders, calls, opts } = setup([
    { decision: 'route', target: 'dev', task: 'add login', staff: [hireDev, hireRev] },
    { decision: 'answer', response: 'done' },
  ], {
    dev: 'Implemented.\nCHANGES:\n- src/login.jsx — form, validation and API call\n- src/api.js — new login endpoint',
    rev: '- [MAJOR] src/api.js:3 — no error handling — add try/catch\nVERDICT: CHANGES_REQUESTED',
  });
  await runPrompt(opts());
  assert.deepStrictEqual(calls.map((c) => c.agent), ['aminDamon', 'dev', 'rev', 'aminDamon']);
  assert.match(calls[3].msg, /Independent review by rev/);
  assert.strictEqual(founders.employee(P, 'dev').stats.changesRequested, 1);
});

test('company rule: a file-writing employee gets no work until a reviewer is on staff', async () => {
  const { calls, opts } = setup([
    { decision: 'route', target: 'dev', task: 'add login', staff: [hireDev] },
    { decision: 'route', target: 'dev', task: 'add login', staff: [hireRev] },
    { decision: 'answer', response: 'done' },
  ], { dev: 'Implemented.\nCHANGES:\n- src/login.jsx — form, validation and API call\n- src/api.js — endpoint' });
  await runPrompt(opts());
  assert.deepStrictEqual(calls.map((c) => c.agent), ['aminDamon', 'aminDamon', 'dev', 'rev', 'aminDamon']);
  assert.match(calls[1].msg, /RULE: "dev" can change files[\s\S]*reviews/);
});

test('founder mode: five hand-offs run without asking the user, the sixth asks', async () => {
  const asked = [];
  const hireReader = { op: 'hire', id: 'reader', role: 'reads', prompt: 'You read files and summarise them for aminDamon in two sentences.', tools: ['Read'] };
  const routes = Array.from({ length: 6 }, () => ({ decision: 'route', target: 'reader', task: 'read' }));
  routes[0].staff = [hireReader];
  const { calls, opts } = setup([...routes, { decision: 'answer', response: 'done' }]);
  await runPrompt(opts({ confirm: async (agent) => { asked.push(agent); return true; } }));
  assert.deepStrictEqual(asked, ['reader']);
  assert.strictEqual(calls.filter((c) => c.agent === 'reader').length, 6);
});

test('staff problems, coaching and firing are reported back; a fired employee is no longer routable', async () => {
  const { founders, calls, opts, manager } = setup([
    { decision: 'answer', response: 'Team set up.', staff: [hireDev, { op: 'hire', id: 'coding', role: 'x', prompt: PROMPT }], coach: { dev: [{ kind: 'preference', text: 'The user wants Persian UI text everywhere.' }] } },
  ]);
  const r1 = await runPrompt(opts());
  assert.match(r1.response, /Hired \*\*dev\*\*[\s\S]*Coached \*\*dev\*\*/);
  assert.strictEqual(founders.employee(P, 'dev').memory.length, 1);
  assert.ok(manager.registry.dynamicDef('S', 'dev')?.founder);
  // second task: problems of the previous op list are not carried over; fire dev, then try to route to it
  calls.length = 0;
  const { opts: o2 } = { opts };
  const script2 = [{ decision: 'route', target: 'dev', task: 'x', staff: [{ op: 'fire', id: 'dev', reason: 'not needed' }] }, { decision: 'answer', response: 'ok' }];
  manager.sendToAgent = async (sid, agent, msg) => { calls.push({ agent, msg }); return JSON.stringify(script2.shift()); };
  await runPrompt(o2());
  assert.deepStrictEqual(calls.map((c) => c.agent), ['aminDamon', 'aminDamon']);
  assert.strictEqual(manager.registry.dynamicDef('S', 'dev'), null);
  assert.match(calls[1].msg, /not on your staff/);
});

test('editing an employee re-registers it with the new prompt (its process restarts)', async () => {
  const { opts, manager } = setup([{ decision: 'answer', response: 'ok', staff: [hireDev] }]);
  await runPrompt(opts());
  const resets = [];
  manager.resetAgent = (sid, id) => resets.push(id);
  const script = [{ decision: 'answer', response: 'ok', staff: [{ op: 'edit', id: 'dev', prompt_append: 'Always write tests.' }] }];
  manager.sendToAgent = async () => JSON.stringify(script.shift());
  await runPrompt(opts());
  assert.match(manager.registry.dynamicDef('S', 'dev').prompt, /Always write tests\./);
  assert.deepStrictEqual(resets, ['dev']);
});

test('prompts: director prompt documents every op; employee rules ask for LEARNED lines', () => {
  for (const op of require('../src/main/founder-store').OPS) assert.match(FOUNDER_DIRECTOR_PROMPT, new RegExp(`"op":"${op}"`));
  const rules = employeeRules({ id: 'rev', title: 'Reviewer', department: 'Quality', reviews: true, writes: false });
  assert.match(rules, /LEARNED: \[kind\]/);
  assert.match(rules, /VERDICT: APPROVE/);
  assert.doesNotMatch(rules, /CHANGES: list/);
});

test('AgentManager: aminDamon gets the founder prompt and read-only tools only in founder projects', () => {
  const m = new AgentManager();
  m.sessions.set('F', { projectPath: 'D:/founder', main: {}, extra: new Map() });
  m.sessions.set('C', { projectPath: 'D:/classic', main: {}, extra: new Map() });
  m.isFounderProject = (p) => p === 'D:/founder';
  assert.strictEqual(m._promptFor('F', 'aminDamon'), FOUNDER_DIRECTOR_PROMPT);
  assert.notStrictEqual(m._promptFor('C', 'aminDamon'), FOUNDER_DIRECTOR_PROMPT);
  assert.deepStrictEqual(m._profileFor('F', 'aminDamon').tools, ['Read', 'Grep', 'Glob']);
  assert.deepStrictEqual(m._profileFor('C', 'aminDamon').tools, []);
  // employee memory note is sent once and again only when it changes
  m.agentMemoryNote = () => 'MEM-A';
  const a = {};
  assert.match(m._withMemory(a, 'dev', 'task', 'F'), /^MEM-A/);
  assert.strictEqual(m._withMemory(a, 'dev', 'task', 'F'), 'task');
  m.agentMemoryNote = () => 'MEM-B';
  assert.match(m._withMemory(a, 'dev', 'task', 'F'), /^MEM-B/);
});

test('explain: one-off turn in a throw-away chat, cached until the employee learns more', async () => {
  const { founders, runtime, manager } = setup([]);
  founders.applyOps(P, [hireDev]);
  const sessions = [];
  manager.createSession = async (sid) => sessions.push(sid);
  manager.killSession = () => {};
  let n = 0;
  manager.sendToAgent = async (sid, agent, msg) => { n++; assert.strictEqual(agent, 'explainer'); assert.match(msg, /Persian/); return `I am dev #${n}`; };
  const first = await runtime.explain(P, 'dev', 'fa');
  assert.strictEqual(first.text, 'I am dev #1');
  assert.strictEqual((await runtime.explain(P, 'dev', 'fa')).cached, true);
  founders.learnEmployee(P, 'dev', ['The checkout flow lives in src/checkout and uses Zibal.']);
  assert.strictEqual((await runtime.explain(P, 'dev', 'fa')).text, 'I am dev #2');
  assert.ok(sessions.every((s) => s.startsWith('founder-tmp:')));
  assert.strictEqual(manager.registry.dynamicIds(sessions[0]).length, 0, 'the throw-away chat is cleaned up');
});

test('reflect: the consolidation reply replaces the memory and the brief', async () => {
  const { founders, runtime, manager } = setup([]);
  founders.learnDirector(P, ['The project is a Next.js shop for Persian users', 'Payments go through the Zibal gateway', 'The user prefers short answers', 'Deploy runs on a VPS with pm2']);
  manager.createSession = async () => {};
  manager.killSession = () => {};
  manager.sendToAgent = async () => '```json\n{"brief":"A Next.js shop for Persian users with Zibal payments, deployed on a VPS with pm2.","director":[{"kind":"preference","text":"The user prefers short answers"}]}\n```';
  const r = await runtime.reflect(P);
  assert.strictEqual(r.ok, true);
  assert.match(founders.get(P).director.brief, /Zibal/);
  assert.strictEqual(founders.get(P).director.memory.length, 1);
});

test('free model choice: aminDamon picks any model (incl. Opus/Fable) and any effort per task for an employee', async () => {
  const { opts, manager } = setup([
    { decision: 'route', target: 'dev', task: 'hard refactor', model: 'claude-fable-5-2', effort: 'xhigh', upgrade_reason: 'multi-file refactor of the auth flow that failed review once', staff: [{ ...hireDev, model: 'claude-haiku-5-5' }, hireRev] },
    { decision: 'answer', response: 'ok' },
  ]);
  const picks = [];
  manager.getProvider = () => 'claude';
  manager.setModelChoice = (sid, a, m) => picks.push(['model', a, m]);
  manager.setEffortChoice = (sid, a, e) => picks.push(['effort', a, e]);
  await runPrompt(opts());
  // applied for this task, then back to the hire default when the task ends (the upgrade lasts for one task)
  assert.deepStrictEqual(picks, [['model', 'dev', 'claude-fable-5-2'], ['effort', 'dev', 'xhigh'], ['model', 'dev', null], ['effort', 'dev', null]]);
});

test('cost policy: an Opus/Fable or high-effort route pick without an upgrade_reason is refused and aminDamon is told', async () => {
  const { calls, opts, manager } = setup([
    { decision: 'route', target: 'dev', task: 'small tweak', model: 'claude-opus-5-5', effort: 'high', staff: [hireDev, hireRev] },
    { decision: 'answer', response: 'ok' },
  ]);
  const picks = [];
  manager.getProvider = () => 'claude';
  manager.setModelChoice = (sid, a, m) => picks.push(['model', a, m]);
  manager.setEffortChoice = (sid, a, e) => picks.push(['effort', a, e]);
  await runPrompt(opts());
  assert.deepStrictEqual(picks, []);
  const amin = calls.filter((c) => c.agent === 'aminDamon');
  assert.match(amin[1].msg, /model "claude-opus-5-5" was NOT applied/);
  assert.match(amin[1].msg, /effort "high" was NOT applied/);
  assert.match(FOUNDER_DIRECTOR_PROMPT, /upgrade_reason/);
});

test('cost policy: a user-picked model survives the end of a task; only route picks of the LAST task using them are released', () => {
  const m = new AgentManager();
  const founders = new FounderStore();
  founders.setEnabled(P, true);
  founders.applyOps(P, [hireDev, { ...hireDev, id: 'ux' }]);
  const runtime = createFounderRuntime({
    founders: () => founders, manager: m, agentCatalog: { anySkill: () => null, overviewFor: () => '' }, agentSkills: {},
    skillsRoot: () => require('os').tmpdir(), installSkill: async () => ({ ok: true }), proposeMcp: async () => ({ notes: [] }), providerTools: () => ['Read', 'Edit'],
  });
  const a = runtime.hooks({ sessionId: 'S', taskId: 'A', projectPath: P });
  const b = runtime.hooks({ sessionId: 'S', taskId: 'B', projectPath: P });
  a.sync();
  m.setModelChoice('S', 'ux', 'claude-haiku-5-5'); // the user's own pick in the model picker
  m.setModelChoice('S', 'dev', 'claude-opus-5-5'); a.routePicked('dev'); b.routePicked('dev');
  a.done();
  assert.strictEqual(m.getModelChoice('S', 'dev'), 'claude-opus-5-5', 'task B still runs with the upgrade');
  b.done();
  assert.strictEqual(m.getModelChoice('S', 'dev'), null, 'back to the hire default after the last task');
  assert.strictEqual(m.getModelChoice('S', 'ux'), 'claude-haiku-5-5', 'the user pick is never touched');
});

test('cost policy: a cheap route pick needs no reason', async () => {
  const { opts, manager } = setup([
    { decision: 'route', target: 'dev', task: 'tiny copy fix', model: 'claude-haiku-5-5', effort: 'low', staff: [hireDev, hireRev] },
    { decision: 'answer', response: 'ok' },
  ]);
  const picks = [];
  manager.getProvider = () => 'claude';
  manager.setModelChoice = (sid, a, m) => picks.push(['model', a, m]);
  manager.setEffortChoice = (sid, a, e) => picks.push(['effort', a, e]);
  await runPrompt(opts());
  assert.deepStrictEqual(picks.slice(0, 2), [['model', 'dev', 'claude-haiku-5-5'], ['effort', 'dev', 'low']]);
  // only aminDamon's own route picks are released; nothing else is touched
  assert.deepStrictEqual(picks.slice(2), [['model', 'dev', null], ['effort', 'dev', null]]);
});

test('model/effort are kept by default: a route without them picks nothing, and the director is told so', async () => {
  const { calls, opts, manager } = setup([
    { decision: 'route', target: 'dev', task: 'small tweak', staff: [hireDev, hireRev] },
    { decision: 'answer', response: 'ok' },
  ]);
  const picks = [];
  manager.getProvider = () => 'claude';
  manager.setModelChoice = (sid, a, m) => picks.push(['model', a, m]);
  manager.setEffortChoice = (sid, a, e) => picks.push(['effort', a, e]);
  await runPrompt(opts());
  assert.deepStrictEqual(picks, []);
  assert.doesNotMatch(FOUNDER_DIRECTOR_PROMPT, /on EVERY route/);
  assert.match(FOUNDER_DIRECTOR_PROMPT, /KEEP THE CURRENT SETTING BY DEFAULT/);
  assert.doesNotMatch(calls[0].msg, /on EVERY route/);
});

test('the company block shows what each employee runs now; a new hire default replaces an older per-route pick', () => {
  const m = new AgentManager();
  const founders = new FounderStore();
  founders.setEnabled(P, true);
  founders.applyOps(P, [{ ...hireDev, model: 'claude-haiku-5-5', effort: 'low' }]);
  const runtime = createFounderRuntime({
    founders: () => founders, manager: m, agentCatalog: { anySkill: () => null, overviewFor: () => '' }, agentSkills: {},
    skillsRoot: () => require('os').tmpdir(), installSkill: async () => ({ ok: true }), proposeMcp: async () => ({ notes: [] }), providerTools: () => ['Read', 'Edit'],
  });
  const hooks = runtime.hooks({ sessionId: 'S', taskId: null, projectPath: P });
  hooks.sync();
  m.setModelChoice('S', 'dev', 'claude-opus-5-5');
  m.setEffortChoice('S', 'dev', 'high');
  assert.match(hooks.context(), /- dev: claude-opus-5-5 \/ high \(hire default: claude-haiku-5-5 \/ low\)/);
  founders.applyOps(P, [{ op: 'edit', id: 'dev', model: 'claude-sonnet-5' }]);
  hooks.sync();
  assert.strictEqual(m.effectiveModel('S', 'dev'), 'claude-sonnet-5');
  assert.strictEqual(m.effectiveEffort('S', 'dev'), 'high', 'an untouched default keeps the pick');
});

test('free model choice: the per-task pick wins over the hire default; unknown models are refused at hire', () => {
  const m = new AgentManager();
  m.registry.register('S', { id: 'dev', role: 'r', tools: ['Read'], model: 'claude-haiku-5-5', effort: 'low', founder: true });
  m.registry.register('S', { id: 'goalie', role: 'r', tools: ['Read'], model: 'claude-haiku-5-5' });
  m.setModelChoice('S', 'dev', 'claude-opus-5-5');
  m.setModelChoice('S', 'goalie', 'claude-opus-5-5');
  m.setEffortChoice('S', 'dev', 'max');
  assert.strictEqual(m._chosenModel('S', 'dev'), 'claude-opus-5-5');
  assert.strictEqual(m._chosenEffort('S', 'dev'), 'max');
  assert.strictEqual(m._chosenModel('S', 'goalie'), 'claude-haiku-5-5', 'goal agents keep their fixed model');
  const fs = new FounderStore();
  const r = fs.applyOps(P, [{ ...hireDev, model: 'gpt-nope' }], { models: ['claude-haiku-5-5', 'claude-opus-5-5'] });
  assert.match(r.notes[0], /not available/);
});

test('review loop: the fix is re-reviewed automatically (fresh, with the previous verdict); a manual re-review of the same changes does not run again', async () => {
  const resets = [];
  const { founders, calls, opts, manager } = setup([
    { decision: 'route', target: 'dev', task: 'add login', staff: [hireDev, hireRev] },
    { decision: 'route', target: 'dev', task: 'fix the finding' },
    { decision: 'route', target: 'rev', task: 're-review the fix' },
    { decision: 'answer', response: 'done' },
  ], {
    dev: 'Implemented.\nCHANGES:\n- src/login.jsx — form, validation and API call\n- src/api.js — endpoint with error handling',
    rev: (msg) => (/Previous review/.test(msg) ? 'All good.\nVERDICT: APPROVE' : '- [MAJOR] src/api.js:3 — no error handling\nVERDICT: CHANGES_REQUESTED'),
  });
  manager.resetAgent = (sid, agent) => resets.push(agent);
  await runPrompt(opts());
  const s = founders.employee(P, 'dev').stats;
  assert.strictEqual(s.changesRequested, 1);
  assert.strictEqual(s.approved, 1);
  const revCalls = calls.filter((c) => c.agent === 'rev');
  assert.strictEqual(revCalls.length, 2, 'first review + automatic re-review; the manual route did not run a third one');
  assert.match(revCalls[1].msg, /Previous review:[\s\S]*\[MAJOR\][\s\S]*RE-REVIEW of a fix/);
  assert.strictEqual(resets.filter((a) => a === 'rev').length, 2, 'every review starts from a fresh context');
  const amin = calls.filter((c) => c.agent === 'aminDamon');
  assert.match(amin[amin.length - 1].msg, /already reviewed \(round 2\/2\)/);
});

test('review loop: only MINOR/NIT findings count as APPROVE; a second BLOCKER/MAJOR verdict closes the loop and returns control', async () => {
  const minor = setup([
    { decision: 'route', target: 'dev', task: 'add login', staff: [hireDev, hireRev] },
    { decision: 'answer', response: 'done' },
  ], {
    dev: 'Implemented.\nCHANGES:\n- src/login.jsx — form, validation and API call',
    rev: '- [MINOR] src/login.jsx:9 — label could be clearer\n- [NIT] naming\nVERDICT: CHANGES_REQUESTED',
  });
  await runPrompt(minor.opts());
  assert.strictEqual(minor.founders.employee(P, 'dev').stats.approved, 1);
  assert.match(minor.calls.filter((c) => c.agent === 'aminDamon')[1].msg, /counted as APPROVE[\s\S]*Do NOT route rework/);

  const hard = setup([
    { decision: 'route', target: 'dev', task: 'add login', staff: [hireDev, hireRev] },
    { decision: 'route', target: 'dev', task: 'fix it' },
    { decision: 'route', target: 'dev', task: 'fix it again' }, // refused: the review limit is reached
    { decision: 'answer', response: 'Open findings: error handling. Continue?' },
  ], {
    dev: 'Implemented.\nCHANGES:\n- src/api.js — endpoint',
    rev: '- [BLOCKER] src/api.js:3 — crashes on empty body\nVERDICT: CHANGES_REQUESTED',
  });
  const result = await runPrompt(hard.opts());
  assert.strictEqual(hard.calls.filter((c) => c.agent === 'dev').length, 2, 'the third fix was not routed');
  assert.strictEqual(hard.calls.filter((c) => c.agent === 'rev').length, 2);
  const amin = hard.calls.filter((c) => c.agent === 'aminDamon');
  assert.match(amin[2].msg, /REVIEW LIMIT REACHED/);
  assert.match(amin[3].msg, /review limit of this request[\s\S]*You may not route any further/);
  assert.match(result.response, /Open findings/);
});

test('founderVerdict: severity decides, not the verdict word alone', () => {
  const { founderVerdict } = require('../src/main/orchestrator');
  assert.deepStrictEqual(founderVerdict('- [MAJOR] a.js:1 — bug\nVERDICT: CHANGES_REQUESTED'), { approved: false, normalized: false });
  assert.deepStrictEqual(founderVerdict('- [MINOR] a.js:1 — nicer name\nVERDICT: CHANGES_REQUESTED'), { approved: true, normalized: true });
  assert.deepStrictEqual(founderVerdict('BLOCKER: none\nMAJOR: none\nVERDICT: CHANGES_REQUESTED'), { approved: true, normalized: true });
  assert.deepStrictEqual(founderVerdict('Major refactor looks fine.\nVERDICT: APPROVE'), { approved: true, normalized: false });
  assert.deepStrictEqual(founderVerdict('1. **BLOCKER** a.js:2 — data loss\nVERDICT: APPROVE'), { approved: false, normalized: false });
  assert.deepStrictEqual(founderVerdict('no verdict line, no findings'), { approved: true, normalized: false });
});

test('proactive management: a second rework during a task is flagged to aminDamon on his next turn', async () => {
  const { founders, calls, opts } = setup([
    { decision: 'route', target: 'dev', task: 'add login', staff: [hireDev, hireRev] },
    { decision: 'answer', response: 'done' },
  ], {
    dev: 'Implemented.\nCHANGES:\n- src/login.jsx — form, validation and API call\n- src/api.js — endpoint',
    rev: '- [MAJOR] src/api.js:3 — no error handling\nVERDICT: CHANGES_REQUESTED',
  });
  founders.applyOps(P, [hireDev, hireRev]);
  founders.recordReview(P, 'dev', false); // one earlier rework: this task's review makes it two
  await runPrompt(opts());
  assert.match(calls[calls.length - 1].msg, /MANAGEMENT ATTENTION \(new in this task\)[\s\S]*dev: 2 of its last 2 reviewed changes/);
  assert.match(require('../src/main/founder-prompts').FOUNDER_DIRECTOR_PROMPT, /PROACTIVE MANAGEMENT[\s\S]*SPLIT it/);
});

test('proactive management: an employee reporting a missing tool is flagged to aminDamon in the same task', async () => {
  const { calls, opts } = setup([
    { decision: 'route', target: 'reader', task: 'run the tests', staff: [{ op: 'hire', id: 'reader', role: 'tests', prompt: 'You check the test suite of this repo and report the result to aminDamon.', tools: ['Read'] }] },
    { decision: 'answer', response: 'done' },
  ], { reader: 'I read the tests but I cannot run them: the Bash tool is not available to me.' });
  await runPrompt(opts());
  assert.match(calls[2].msg, /MANAGEMENT ATTENTION \(new in this task\)[\s\S]*reader reported it could not do part of the job[\s\S]*its tools: Read/);
});

test('proactive equipment: a hire without skills gets fitting catalog suggestions on aminDamon\'s next turn', async () => {
  const founders = new FounderStore();
  founders.setEnabled(P, true);
  const calls = [];
  const script = [{ decision: 'answer', response: 'hired', staff: [hireRev, { ...hireDev, id: 'dev2' }, { op: 'skill_add', id: 'dev2', skill: 'brainstorming' }] }];
  const manager = {
    registry: new AgentRegistry(), resetAgent() {}, maybeResetForNewTask() { return false; },
    async sendToAgent(sid, agent, msg) { calls.push({ agent, msg }); return JSON.stringify(script.shift() || { decision: 'answer', response: 'ok' }); },
  };
  const runtime = createFounderRuntime({
    founders: () => founders, manager, agentCatalog: require('../src/main/agent-catalog'), agentSkills: {}, skillsRoot: () => require('os').tmpdir(),
    installSkill: async () => ({ ok: true }), providerTools: () => ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write'],
  });
  const hooks = runtime.hooks({ sessionId: 'S', taskId: null, projectPath: P });
  const r = await hooks.applyDecision(script[0]);
  const hint = r.notes.find((n) => /^rev has no skills yet/.test(n));
  assert.ok(hint, 'the reviewer gets suggestions');
  assert.match(hint, /differential-review|receiving-code-review|sharp-edges|verification/);
  assert.ok(!r.notes.some((n) => /^dev2 has no skills/.test(n)), 'an employee given a skill in the same reply gets no nudge');
});

test('founder director prompt documents the cabinet field (checklists the user asks for)', () => {
  assert.match(FOUNDER_DIRECTOR_PROMPT, /CABINET[\s\S]*"cabinet":\[\{"op":"add"/);
  assert.match(FOUNDER_DIRECTOR_PROMPT, /"cabinet": \[/); // listed in the reply format
});

test('founder: a "cabinet" array in aminDamon\'s answer reaches the approval flow', async () => {
  const proposed = [];
  const { opts } = setup([
    { decision: 'answer', response: 'چک‌لیست آماده شد.', cabinet: [{ op: 'add', reason: 'plan', doc: { kind: 'checklist', title: 'Fix messenger', items: [{ text: 'Auth on media URLs', description: 'Add a signed token to every media GET.', priority: 'high' }] } }] },
  ]);
  await runPrompt(opts({ prompt: 'یک چک‌لیست بساز و به کابینت اضافه کن', proposeCabinet: async (agent, list) => { proposed.push({ agent, list }); return ['📌 approved']; } }));
  assert.strictEqual(proposed.length, 1);
  assert.strictEqual(proposed[0].agent, 'aminDamon');
  assert.strictEqual(proposed[0].list[0].doc.title, 'Fix messenger');
});

test('founder: two JSON objects plus prose in one reply -> the LAST decision wins, no raw text leaks', async () => {
  const first = { decision: 'answer', response: 'WRONG first', learn: [{ kind: 'decision', text: 'Stale first lesson that must not be stored.' }] };
  const last = { decision: 'answer', response: 'Final plan.', learn: [{ kind: 'direction', text: 'Corrected lesson from the final object.' }] };
  const { founders, opts } = setup([`${JSON.stringify(first)}\n\nHmm, let me redo this properly.\n\n${JSON.stringify(last)}`]);
  const result = await runPrompt(opts());
  assert.match(result.response, /^Final plan\./);
  assert.doesNotMatch(result.response, /WRONG first|Hmm|"decision"/);
  const mem = founders.get(P).director.memory.map((m) => m.text);
  assert.deepStrictEqual(mem, ['Corrected lesson from the final object.']);
});

test('founder: aminDamon can tick, untick, edit, remove items and delete docs through "cabinet" (user approves)', async () => {
  const proposed = [];
  const cabinet = [
    { op: 'update', docId: 'abcd1234', reason: 'progress', changes: { completeItems: ['Auth on media URLs'], uncompleteItems: ['WS reconnect'], editItems: [{ item: 'ef567890', priority: 'high' }], removeItems: ['old step'] } },
    { op: 'delete', docId: 'Old plan', reason: 'obsolete' },
  ];
  const { opts } = setup([{ decision: 'answer', response: 'ok', cabinet }]);
  await runPrompt(opts({ prompt: 'تیک اولی رو بزن', proposeCabinet: async (agent, list) => { proposed.push(...list); return []; } }));
  assert.deepStrictEqual(proposed.map((p) => p.op), ['update', 'delete']);
  const c = proposed[0].changes;
  assert.deepStrictEqual([c.completeItems, c.uncompleteItems, c.removeItems], [['Auth on media URLs'], ['WS reconnect'], ['old step']]);
  assert.deepStrictEqual(c.editItems, [{ item: 'ef567890', priority: 'high' }]);
  assert.match(FOUNDER_DIRECTOR_PROMPT, /uncompleteItems[\s\S]*editItems[\s\S]*"op":"delete"/);
});
