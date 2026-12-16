'use strict';
/**
 * Founder mode cost policy (measured: founder chats cost ~3x classic ones):
 *   1. employees get the token / tool-discipline rules and (with Edit + a shell) the shell-write guard hook;
 *   2. hire defaults are capped (no Opus/Fable, effort <= medium) and missing Claude defaults are filled by role;
 *   3. process-heavy catalog skills are refused and taken off existing employees (moved, not deleted);
 *   5. an employee's "area" (files from CHANGES, commands from VERIFY:) is remembered and shown to it; a slowdown is flagged.
 * (4, the review loop, is covered in founder-mode.test.js.)
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FounderStore, HEAVY_SKILLS, POLICY_REV, STORE_KEY } = require('../src/main/founder-store');
const { createFounderRuntime } = require('../src/main/founder-runtime');
const { employeeRules, FOUNDER_DIRECTOR_PROMPT } = require('../src/main/founder-prompts');
const { AgentManager } = require('../src/main/agent-manager');
const claudeRuntime = require('../src/main/providers/claude-runtime');

const P = 'D:/proj/policy';
const PROMPT = 'You implement features in this repo. Keep changes small and focused, end with a CHANGES: list.';
const CLAUDE_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];
const hire = (extra = {}) => ({ op: 'hire', id: 'dev', role: 'builds UI', prompt: PROMPT, tools: ['Read', 'Edit', 'Write', 'Bash'], ...extra });

function memStore(initial = {}) {
  let data = JSON.parse(JSON.stringify(initial));
  return { get: (k) => data[k], set: (k, v) => { data = { ...data, [k]: JSON.parse(JSON.stringify(v)) }; }, raw: () => data };
}

// ---- 1. employee rules + shell guard ---------------------------------------------------------------------------------
test('employee rules carry token hygiene, tool discipline and the lean verification rule', () => {
  const writer = employeeRules({ id: 'dev', title: 'Dev', writes: true, shell: true });
  assert.match(writer, /TOKEN HYGIENE/);
  assert.match(writer, /TOOL DISCIPLINE/);
  assert.match(writer, /Change files ONLY with Edit/);
  assert.match(writer, /no sed -i/);
  assert.match(writer, /ONE narrowest check/);
  assert.match(writer, /VERIFY: <the exact command/);
  assert.match(writer, /CHANGES:/);
  const reader = employeeRules({ id: 'res', title: 'Research', writes: false, shell: false });
  assert.match(reader, /TOKEN HYGIENE/);
  assert.doesNotMatch(reader, /Change files ONLY/);
  assert.doesNotMatch(reader, /VERIFY:/);
  const rv = employeeRules({ id: 'qa', title: 'QA', reviews: true });
  assert.match(rv, /Review ONLY the changes you are given/);
  assert.match(rv, /re-review, check only\s+whether the earlier BLOCKER\/MAJOR/);
});

test('the founder store hands the shell flag to the employee rules', () => {
  const s = new FounderStore();
  s.applyOps(P, [hire(), { ...hire(), id: 'writer', tools: ['Read', 'Edit'] }]);
  const defs = s.registryDefs(P);
  assert.match(defs.find((d) => d.id === 'dev').prompt, /The shell is ONLY for running things/);
  assert.doesNotMatch(defs.find((d) => d.id === 'writer').prompt, /The shell is ONLY for running things/);
});

test('shell-write guard: only founder employees with Edit/Write AND a shell get it; the settings file wires both hooks', () => {
  const m = new AgentManager();
  m.registry.register('S', { id: 'dev', role: 'dev', tools: ['Read', 'Edit', 'Bash'], founder: true });
  m.registry.register('S', { id: 'res', role: 'research', tools: ['Read', 'Bash'], founder: true });
  m.registry.register('S', { id: 'goal', role: 'goal agent', tools: ['Read', 'Edit', 'Bash'] });
  assert.strictEqual(m._profileFor('S', 'dev').shellGuard, true);
  assert.ok(!m._profileFor('S', 'res').shellGuard, 'no edit tool: nothing to steer it to');
  assert.ok(!m._profileFor('S', 'goal').shellGuard, 'goal-mode agents are not founder employees');
  const f = claudeRuntime.hygieneSettingsFile({ shellGuard: true });
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepStrictEqual(s.hooks.PreToolUse.map((h) => h.matcher), ['Read', 'Bash|PowerShell', 'Bash|PowerShell']); // read guard, shell-write guard, process guard
  assert.ok(fs.existsSync(path.join(os.tmpdir(), 'damonix-shell-write-guard.js')));
  assert.notStrictEqual(f, claudeRuntime.hygieneSettingsFile(), 'the plain variant has no shell-write guard');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(claudeRuntime.hygieneSettingsFile(), 'utf8')).hooks.PreToolUse.map((h) => h.matcher), ['Read', 'Bash|PowerShell']); // read guard + process guard (every agent)
});

test('Codex employees (no Edit tool, no hooks): the first message restates apply_patch-only edits and sliced reads', () => {
  const codex = require('../src/main/providers/codex-runtime');
  const m = new AgentManager();
  m.registry.register('S', { id: 'dev', role: 'dev', tools: ['Read', 'Edit', 'Bash'], founder: true });
  m.registry.register('S', { id: 'res', role: 'research', tools: ['Read', 'Bash'], founder: true });
  m.registry.register('S', { id: 'goal', role: 'goal agent', tools: ['Read', 'Edit', 'Bash'] });
  assert.match(codex.toolLimitNote(m._profileFor('S', 'dev')), /ONLY with apply_patch[\s\S]*never cat a whole file/);
  assert.match(codex.toolLimitNote(m._profileFor('S', 'res')), /do NOT create or modify files/);
  assert.doesNotMatch(codex.toolLimitNote(m._profileFor('S', 'res')), /apply_patch/);
  assert.strictEqual(codex.toolLimitNote(m._profileFor('S', 'goal')), '', 'goal agents are unchanged');
  assert.match(employeeRules({ id: 'dev', title: 'Dev', writes: true, shell: true }), /on Codex: apply_patch/);
});

// ---- 2. model / effort ------------------------------------------------------------------------------------------------
test('hire defaults: filled by role on Claude, and capped (no Opus/Fable, effort <= medium)', () => {
  const s = new FounderStore();
  const r = s.applyOps(P, [
    hire(),
    { op: 'hire', id: 'qa', role: 'reviews', prompt: PROMPT, tools: ['Read', 'Grep'], reviews: true },
    { op: 'hire', id: 'res', role: 'researches', prompt: PROMPT, tools: ['Read', 'WebSearch'] },
    { op: 'hire', id: 'arch', role: 'architecture', prompt: PROMPT, tools: ['Read', 'Edit'], model: 'claude-opus-5-5', effort: 'high' },
  ], { models: CLAUDE_MODELS });
  const e = (id) => s.employee(P, id);
  assert.deepStrictEqual([e('dev').model, e('dev').effort], ['claude-sonnet-5-5', 'medium']);
  assert.deepStrictEqual([e('qa').model, e('qa').effort], ['claude-sonnet-5', 'medium']);
  assert.deepStrictEqual([e('res').model, e('res').effort], ['claude-sonnet-5', 'low']);
  assert.deepStrictEqual([e('arch').model, e('arch').effort], ['claude-sonnet-5-5', 'medium']);
  assert.ok(r.notes.some((n) => /arch: hire default capped[\s\S]*upgrade_reason/.test(n)));
  // an edit cannot raise the default either
  const r2 = s.applyOps(P, [{ op: 'edit', id: 'dev', model: 'claude-fable-5-2', effort: 'max' }], { models: CLAUDE_MODELS });
  assert.deepStrictEqual([e('dev').model, e('dev').effort], ['claude-sonnet-5-5', 'medium']);
  assert.ok(r2.notes.some((n) => /dev: hire default capped/.test(n)));
});

test('hire defaults on a provider without Claude models: no model is invented, effort still capped', () => {
  const s = new FounderStore();
  s.applyOps(P, [hire({ effort: 'xhigh' })], { models: ['gpt-6.2-sol'] });
  assert.strictEqual(s.employee(P, 'dev').model, null);
  assert.strictEqual(s.employee(P, 'dev').effort, 'medium');
});

test('existing companies are moved to the policy once, without the user doing anything', () => {
  const stored = {
    [STORE_KEY]: {
      [P]: {
        projectPath: P, enabled: true, departments: [], alumni: [], actions: [], autoTasks: [], log: [],
        director: { brief: '', memory: [], tasks: 3, lastReflectTask: 0, reflections: 0, rev: 0 },
        employees: [
          { id: 'backend', title: 'Backend', role: 'api', department: 'general', prompt: PROMPT, tools: ['Read', 'Edit', 'Bash'], model: 'claude-opus-5-5', effort: 'high', reviews: false, skills: [], mcp: [], memory: [], stats: { tasks: 3, ok: 3, failed: 0, approved: 0, changesRequested: 0 }, rev: 1 },
          { id: 'cheap', title: 'Cheap', role: 'x', department: 'general', prompt: PROMPT, tools: ['Read'], model: 'claude-haiku-5-5', effort: 'low', reviews: false, skills: [], mcp: [], memory: [], stats: { tasks: 0, ok: 0, failed: 0, approved: 0, changesRequested: 0 }, rev: 1 },
        ],
      },
    },
  };
  const store = memStore(stored);
  const s = new FounderStore({ store });
  assert.deepStrictEqual([s.employee(P, 'backend').model, s.employee(P, 'backend').effort], ['claude-sonnet-5-5', 'medium']);
  assert.deepStrictEqual([s.employee(P, 'cheap').model, s.employee(P, 'cheap').effort], ['claude-haiku-5-5', 'low'], 'cheap settings are left alone');
  assert.strictEqual(store.raw()[STORE_KEY][P].policyRev, POLICY_REV, 'persisted, so it runs once');
  assert.match(s.get(P).log[0].text, /Cost policy applied[\s\S]*backend/);
});

test('an employee without a model runs its role default on Claude (not the CLI default), and nothing on Codex', () => {
  const m = new AgentManager();
  m.registry.register('S', { id: 'dev', role: 'dev', tools: ['Read', 'Edit'], founder: true });
  m.registry.register('S', { id: 'qa', role: 'qa', tools: ['Read'], founder: true, reviews: true });
  m.getProvider = () => 'claude';
  assert.strictEqual(m.effectiveModel('S', 'dev'), 'claude-sonnet-5-5');
  assert.strictEqual(m.effectiveEffort('S', 'dev'), 'medium');
  assert.strictEqual(m.effectiveModel('S', 'qa'), 'claude-sonnet-5');
  m.setModelChoice('S', 'dev', 'claude-haiku-5-5');
  assert.strictEqual(m.effectiveModel('S', 'dev'), 'claude-haiku-5-5', 'a pick still wins');
  m.getProvider = () => 'codex';
  assert.strictEqual(m._chosenModel('S', 'qa'), null);
});

test('director prompt explains the caps, the upgrade_reason and the one-task lifetime of an upgrade', () => {
  assert.match(FOUNDER_DIRECTOR_PROMPT, /HIRE DEFAULTS ARE CAPPED/);
  assert.match(FOUNDER_DIRECTOR_PROMPT, /MUST carry "upgrade_reason"/);
  assert.match(FOUNDER_DIRECTOR_PROMPT, /lasts for the current user request only/);
  assert.match(FOUNDER_DIRECTOR_PROMPT, /Never give Bash INSTEAD of Edit\/Write/);
  assert.doesNotMatch(FOUNDER_DIRECTOR_PROMPT, /On EVERY hire, look at the catalog skills/);
});

// ---- 3. skills ----------------------------------------------------------------------------------------------------------
test('process-heavy catalog skills are refused with a pointer to a repo playbook', () => {
  const s = new FounderStore();
  s.applyOps(P, [hire()]);
  const r = s.applyOps(P, [
    { op: 'skill_add', id: 'dev', skill: 'verification-before-completion' },
    { op: 'skill_add', id: 'dev', skill: 'react-best-practices' },
  ], { catalog: (n) => ({ name: n }) });
  assert.deepStrictEqual(r.effects.map((e) => e.skill), ['react-best-practices']);
  assert.match(r.notes[0], /process-heavy[\s\S]*skill_write/);
  for (const n of ['test-driven-development', 'systematic-debugging', 'webapp-testing', 'receiving-code-review']) assert.ok(HEAVY_SKILLS.has(n), n);
});

test('heavy skills already installed are moved to .retired (never deleted) and dropped from the employee', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'founder-skills-'));
  const s = new FounderStore();
  s.setEnabled(P, true);
  s.applyOps(P, [hire()]);
  s.recordSkill(P, 'dev', 'systematic-debugging', true);
  s.recordSkill(P, 'dev', 'react-best-practices', true);
  for (const n of ['systematic-debugging', 'react-best-practices']) {
    fs.mkdirSync(path.join(root, 'dev', n), { recursive: true });
    fs.writeFileSync(path.join(root, 'dev', n, 'SKILL.md'), `# ${n}`);
  }
  const m = new AgentManager();
  const rt = createFounderRuntime({
    founders: () => s, manager: m, agentCatalog: { anySkill: () => null, overviewFor: () => '' }, agentSkills: {},
    skillsRoot: () => root, installSkill: async () => ({ ok: true }), proposeMcp: async () => ({ notes: [] }), providerTools: () => ['Read', 'Edit', 'Bash'],
  });
  rt.syncSession('S', P);
  assert.deepStrictEqual(s.employee(P, 'dev').skills, ['react-best-practices']);
  assert.ok(!fs.existsSync(path.join(root, 'dev', 'systematic-debugging')));
  assert.ok(fs.existsSync(path.join(root, 'dev', 'react-best-practices', 'SKILL.md')));
  const retired = fs.readdirSync(path.join(root, '.retired', 'dev'));
  assert.strictEqual(retired.length, 1);
  assert.match(retired[0], /^systematic-debugging-\d+$/);
  assert.ok(fs.existsSync(path.join(root, '.retired', 'dev', retired[0], 'SKILL.md')));
  assert.match(s.get(P).log[0].text, /process-heavy skill “systematic-debugging” off dev/);
  fs.rmSync(root, { recursive: true, force: true });
});

// ---- 5. area map + slowdown -------------------------------------------------------------------------------------------
test('area map: CHANGES files and VERIFY commands of a reply are remembered and shown to the employee', () => {
  const s = new FounderStore();
  s.setEnabled(P, true);
  s.applyOps(P, [hire()]);
  const m = new AgentManager();
  const rt = createFounderRuntime({
    founders: () => s, manager: m, agentCatalog: { anySkill: () => null, overviewFor: () => '' }, agentSkills: {},
    skillsRoot: () => os.tmpdir(), installSkill: async () => ({ ok: true }), proposeMcp: async () => ({ notes: [] }), providerTools: () => ['Read', 'Edit', 'Bash'],
  });
  rt.syncSession('S', P);
  const hooks = rt.hooks({ sessionId: 'S', taskId: 't1', projectPath: P });
  hooks.observe('dev', 'Fixed it.\nVERIFY: npx vitest run src/login.test.tsx\nCHANGES:\n- src/login.tsx — validation\n- src/api.ts — error handling\nLEARNED: [fact] Forms use zod.');
  hooks.observe('dev', 'Again.\nVERIFY: `npx tsc -p apps/web --noEmit`\nCHANGES:\n- src/api.ts — retry');
  const area = s.employee(P, 'dev').area;
  assert.deepStrictEqual(area.files.map((f) => f.path), ['src/api.ts', 'src/login.tsx'], 'most used first');
  assert.deepStrictEqual(area.verify.map((v) => v.cmd).sort(), ['npx tsc -p apps/web --noEmit', 'npx vitest run src/login.test.tsx']);
  const note = s.employeeMemoryNote(P, 'dev');
  assert.match(note, /Forms use zod/);
  assert.match(note, /Your area[\s\S]*- src\/api\.ts[\s\S]*- src\/login\.tsx/);
  assert.match(note, /How you checked this area before[\s\S]*npx tsc/);
  // a fired and rehired employee keeps its area
  s.applyOps(P, [{ op: 'fire', id: 'dev' }]);
  s.applyOps(P, [hire()]);
  assert.strictEqual(s.employee(P, 'dev').area.files[0].path, 'src/api.ts');
});

test('area map is capped and a note exists even before any lesson', () => {
  const s = new FounderStore();
  s.applyOps(P, [hire()]);
  assert.strictEqual(s.employeeMemoryNote(P, 'dev'), '');
  s.recordArea(P, 'dev', { files: Array.from({ length: 40 }, (_, i) => `src/f${i}.ts`), verify: ['a', 'b', 'c', 'd', 'e', 'f'] });
  const area = s.employee(P, 'dev').area;
  assert.strictEqual(area.files.length, 20);
  assert.strictEqual(area.verify.length, 4);
  assert.match(s.employeeMemoryNote(P, 'dev'), /Your area/);
});

test('slowdown flag: recent hand-offs clearly heavier than earlier ones are flagged; small or steady work is not', () => {
  const s = new FounderStore();
  s.setEnabled(P, true);
  s.applyOps(P, [hire(), { ...hire(), id: 'steady' }, { ...hire(), id: 'small' }]);
  for (const t of [10, 12, 9, 40, 45, 50]) s.recordTurns(P, 'dev', t);
  for (const t of [30, 32, 28, 31, 30, 29]) s.recordTurns(P, 'steady', t);
  for (const t of [2, 3, 2, 8, 9, 10]) s.recordTurns(P, 'small', t);
  s.recordTurns(P, 'dev', 0); // ignored
  const flags = s.healthFlags(P).filter((f) => f.signal === 'slow');
  assert.deepStrictEqual(flags.map((f) => f.id), ['dev']);
  assert.match(flags[0].text, /~45 turns each \(earlier ~10\)[\s\S]*skill_write playbook/);
  // very heavy on its own (>= 50 turns) is flagged even without a rise
  for (const t of [60, 60, 60, 60, 60, 60]) s.recordTurns(P, 'steady', t);
  assert.ok(s.healthFlags(P).some((f) => f.id === 'steady' && f.signal === 'slow'));
});
