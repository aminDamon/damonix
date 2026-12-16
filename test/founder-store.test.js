const test = require('node:test');
const assert = require('node:assert');
const { FounderStore, LIMITS } = require('../src/main/founder-store');
const memory = require('../src/main/founder-memory');

const P = 'D:/proj/a';
const Q = 'D:/proj/b';
const PROMPT = 'You implement features in this React app. Keep changes small and end with a CHANGES: list.';

function memStore() {
  let data = {};
  return { get: (k) => data[k], set: (k, v) => { data = { ...data, [k]: JSON.parse(JSON.stringify(v)) }; }, raw: () => data };
}

test('mode is per project and the team never leaks to another project', () => {
  const fs = new FounderStore();
  fs.setEnabled(P, true);
  assert.strictEqual(fs.isEnabled(P), true);
  assert.strictEqual(fs.isEnabled(Q), false);
  const r = fs.applyOps(P, [{ op: 'hire', id: 'dev', title: 'Developer', role: 'builds features', department: 'Engineering', prompt: PROMPT, tools: ['Read', 'Edit'] }]);
  assert.deepStrictEqual(r.notes, []);
  assert.strictEqual(fs.employees(P).length, 1);
  assert.strictEqual(fs.employees(Q).length, 0);
  assert.strictEqual(fs.get(P).departments[0].name, 'Engineering');
});

test('hire validation: ids, reserved names, prompt, tools, limits', () => {
  const fs = new FounderStore();
  const bad = fs.applyOps(P, [
    { op: 'hire', id: 'coding', role: 'x', prompt: PROMPT },
    { op: 'hire', id: 'Bad Id', role: 'x', prompt: PROMPT },
    { op: 'hire', id: 'dev', role: 'x', prompt: 'short' },
    { op: 'hire', id: 'dev', role: 'x', prompt: PROMPT, tools: ['Agent'] },
    { op: 'nuke' },
  ]);
  assert.strictEqual(bad.notes.length, 5);
  assert.match(bad.notes[0], /reserved/);
  assert.match(bad.notes[3], /unknown tools/);
  assert.match(bad.notes[4], /unknown op/);
  assert.strictEqual(fs.employees(P).length, 0);
  // provider without Bash: dropped silently, others kept
  fs.applyOps(P, [{ op: 'hire', id: 'ops', role: 'runs scripts', prompt: PROMPT, tools: ['Read', 'Bash'] }], { tools: ['Read', 'Grep'] });
  assert.deepStrictEqual(fs.employee(P, 'ops').tools, ['Read']);
  const dup = fs.applyOps(P, [{ op: 'hire', id: 'ops', role: 'again', prompt: PROMPT }]);
  assert.match(dup.notes[0], /already works here/);
});

test('edit, move, departments add/rename/remove, fire and rehire keeps memory', () => {
  const fs = new FounderStore();
  fs.applyOps(P, [
    { op: 'hire', id: 'dev', role: 'builds', department: 'Engineering', prompt: PROMPT, tools: ['Read', 'Edit'] },
    { op: 'hire', id: 'qa', role: 'tests', department: 'Engineering', prompt: PROMPT, tools: ['Read'], reviews: true },
    { op: 'dept_add', name: 'Growth' },
    { op: 'move', id: 'qa', department: 'Quality' },
    { op: 'edit', id: 'dev', effort: 'low', prompt_append: 'Prefer hooks.' },
    { op: 'dept_rename', name: 'Engineering', to: 'Product Engineering' },
  ]);
  const st = fs.get(P);
  assert.deepStrictEqual(st.departments.map((d) => d.name), ['Product Engineering', 'Growth', 'Quality']);
  assert.strictEqual(fs.employee(P, 'dev').effort, 'low');
  assert.match(fs.employee(P, 'dev').prompt, /Prefer hooks\.$/);
  assert.strictEqual(fs.reviewerId(P), 'qa');
  // a second reviewer replaces the first one
  fs.applyOps(P, [{ op: 'edit', id: 'dev', reviews: true }]);
  assert.strictEqual(fs.reviewerId(P), 'dev');
  fs.learnEmployee(P, 'qa', [{ kind: 'pitfall', text: 'The login form breaks on Safari without the polyfill.' }]);
  // remove a department: members move to General by default
  const rm = fs.applyOps(P, [{ op: 'dept_remove', name: 'Quality' }]);
  assert.deepStrictEqual(rm.notes, []);
  assert.strictEqual(fs.get(P).departments.find((d) => d.id === fs.employee(P, 'qa').department).name, 'General');
  // close a department with its members
  const closed = fs.applyOps(P, [{ op: 'dept_remove', name: 'Product Engineering', fire_members: true }]);
  assert.deepStrictEqual(closed.changed.fired, ['dev']);
  fs.fire(P, 'qa');
  assert.strictEqual(fs.employees(P).length, 0);
  assert.strictEqual(fs.get(P).alumni.length, 2);
  fs.applyOps(P, [{ op: 'hire', id: 'qa', role: 'tests again', prompt: PROMPT }]);
  assert.strictEqual(fs.employee(P, 'qa').memory.length, 1, 'a rehire keeps what it had learned');
});

test('skills, mcp and user actions become effects / action items', () => {
  const fs = new FounderStore();
  fs.applyOps(P, [{ op: 'hire', id: 'dev', role: 'builds', prompt: PROMPT, tools: ['Read', 'Edit'] }, { op: 'hire', id: 'mute', role: 'thinks', prompt: PROMPT, tools: [] }]);
  const r = fs.applyOps(P, [
    { op: 'skill_add', id: 'dev', skill: 'api-design' },
    { op: 'skill_add', id: 'dev', skill: 'nope' },
    { op: 'skill_write', id: 'dev', name: 'api-style', description: 'How we write REST handlers in this repo.', body: '# API style\n\n'.padEnd(120, 'x') },
    { op: 'skill_write', id: 'mute', name: 'x-y', description: 'whatever whatever whatever', body: 'y'.repeat(100) },
    { op: 'mcp_add', id: 'dev', name: 'github', source: 'npm:@modelcontextprotocol/server-github', user_action: 'Create a GitHub token' },
    { op: 'ask_user', text: 'Please add the STRIPE_KEY to .env.local' },
    { op: 'ask_user', text: 'Please add the STRIPE_KEY to .env.local' },
  ], { catalog: (n) => (n === 'api-design' ? { name: n } : null) });
  assert.deepStrictEqual(r.effects.map((e) => e.type), ['skill_install', 'skill_write', 'mcp_propose']);
  assert.strictEqual(r.notes.length, 2);
  assert.strictEqual(fs.get(P).actions.filter((a) => a.status === 'open').length, 1, 'duplicate requests are merged');
  fs.recordSkill(P, 'dev', 'api-design', true);
  assert.deepStrictEqual(fs.employee(P, 'dev').skills, ['api-design']);
  const a = fs.get(P).actions[0];
  fs.closeAction(P, a.id, 'done', 'added');
  assert.match(fs.directorContext(P), /DONE: Please add the STRIPE_KEY/);
  fs.markActionsSeen(P);
  assert.doesNotMatch(fs.directorContext(P), /DONE:/);
});

test('training: lessons are deduplicated, reinforced, capped and recalled by rank', () => {
  const fs = new FounderStore();
  fs.setEnabled(P, true);
  fs.learnDirector(P, [{ kind: 'preference', text: 'The user wants answers in Persian and short summaries.' }]);
  const again = fs.learnDirector(P, [{ kind: 'preference', text: 'The user wants answers in Persian and short summaries please.' }]);
  assert.strictEqual(again.reinforced, 1);
  const d = fs.get(P).director;
  assert.strictEqual(d.memory.length, 1);
  assert.strictEqual(d.memory[0].weight, 2);
  for (let i = 0; i < LIMITS.DIRECTOR_MEMORY + 10; i++) fs.learnDirector(P, [{ kind: 'fact', text: `alpha${i} beta${i} gamma${i} delta${i} epsilon${i}` }]);
  const mem = fs.get(P).director.memory;
  assert.strictEqual(mem.length, LIMITS.DIRECTOR_MEMORY);
  assert.ok(mem.some((m) => m.kind === 'preference'), 'the reinforced preference outranks plain facts');
  assert.match(fs.directorContext(P), /WHAT YOU HAVE LEARNED[\s\S]*Persian/);
});

test('LEARNED lines are extracted from replies', () => {
  const r = memory.extractLearned('Done the fix.\nLEARNED: [pitfall] npm test needs NODE_ENV=test here\n- LEARNED: The user prefers tabs over spaces in this repo\nCHANGES:\n- a.js');
  assert.strictEqual(r.lessons.length, 2);
  assert.strictEqual(r.lessons[0].kind, 'pitfall');
  assert.doesNotMatch(r.text, /LEARNED/);
  assert.match(r.text, /CHANGES:/);
  assert.strictEqual(memory.extractLearned('nothing here').text, 'nothing here');
});

test('reflection is due after a few tasks and swaps in consolidated memory', () => {
  const fs = new FounderStore();
  fs.setEnabled(P, true);
  fs.applyOps(P, [{ op: 'hire', id: 'dev', role: 'builds', prompt: PROMPT }]);
  fs.learnDirector(P, ['The project is a Persian e-commerce shop built with Next.js', 'Payments go through Zibal gateway', 'User wants mobile-first design', 'Deploys run on a VPS with pm2']);
  for (let i = 0; i < 5; i++) assert.strictEqual(fs.recordTask(P), false);
  assert.strictEqual(fs.recordTask(P), true);
  assert.strictEqual(fs.applyReflection(P, { brief: 'A Persian Next.js e-commerce shop, Zibal payments, deployed on a VPS with pm2; mobile-first.', director: [{ kind: 'preference', text: 'User wants mobile-first design' }], employees: { dev: [] } }), true);
  const st = fs.get(P);
  assert.match(st.director.brief, /Zibal/);
  assert.strictEqual(st.director.memory.length, 1);
  assert.strictEqual(fs.reflectionDue(P), false);
});

test('persistence round-trip and explain cache', () => {
  const s = memStore();
  const a = new FounderStore({ store: s });
  a.setEnabled(P, true);
  a.applyOps(P, [{ op: 'hire', id: 'dev', role: 'builds', prompt: PROMPT }]);
  a.setExplain(P, 'dev', { text: 'I build things.', lang: 'en' });
  const b = new FounderStore({ store: s });
  assert.strictEqual(b.isEnabled(P), true);
  assert.strictEqual(b.employee(P, 'dev').explain.text, 'I build things.');
  assert.ok(b.grantKey(P, 'dev').length <= 40);
  assert.notStrictEqual(b.grantKey(P, 'dev'), b.grantKey(Q, 'dev'));
  assert.strictEqual(b.registryDefs(P)[0].id, 'dev');
});

test('3D avatars: aminDamon picks from fixed templates; invalid choices are refused; a missing avatar gets a role default', () => {
  const fs = new FounderStore();
  const r = fs.applyOps(P, [
    { op: 'hire', id: 'dev', role: 'backend developer', prompt: PROMPT, avatar: { template: 'engineer', skin: 'tan', hair: 'blonde', hairStyle: 'bun', outfit: 'navy', accessories: ['glasses', 'headphones'] } },
    { op: 'hire', id: 'bad', role: 'x', prompt: PROMPT, avatar: { template: 'wizard' } },
    { op: 'hire', id: 'qa', title: 'QA reviewer', role: 'tests every change', prompt: PROMPT },
  ]);
  assert.strictEqual(r.notes.length, 1);
  assert.match(r.notes[0], /template "wizard" is not available/);
  assert.deepStrictEqual(fs.employee(P, 'dev').avatar.accessories, ['glasses', 'headphones']);
  assert.strictEqual(fs.employee(P, 'qa').avatar.template, 'reviewer');
  fs.applyOps(P, [{ op: 'edit', id: 'qa', avatar: { template: 'analyst', outfit: 'crimson' } }]);
  assert.strictEqual(fs.employee(P, 'qa').avatar.template, 'analyst');
  assert.match(require('../src/main/founder-prompts').FOUNDER_DIRECTOR_PROMPT, /3D AVATARS[\s\S]*engineer[\s\S]*porcelain/);
});

test('performance review: rework, failures and idleness raise MANAGEMENT ATTENTION flags', () => {
  const fs = new FounderStore();
  fs.setEnabled(P, true);
  fs.applyOps(P, [{ op: 'hire', id: 'dev', role: 'builds', prompt: PROMPT }, { op: 'hire', id: 'growth', role: 'seo work', prompt: PROMPT }]);
  assert.deepStrictEqual(fs.healthFlags(P), []);
  fs.recordReview(P, 'dev', false);
  fs.recordReview(P, 'dev', false);
  fs.recordWork(P, 'dev', { ok: false });
  fs.recordWork(P, 'dev', { ok: false });
  const signals = fs.healthFlags(P).map((f) => `${f.id}:${f.signal}`);
  assert.deepStrictEqual(signals, ['dev:rework', 'dev:failing']);
  assert.match(fs.directorContext(P), /MANAGEMENT ATTENTION[\s\S]*SPLIT|MANAGEMENT ATTENTION[\s\S]*split the role/);
  for (let i = 0; i < 12; i++) fs.recordTask(P);
  assert.ok(fs.healthFlags(P).some((f) => f.id === 'growth' && f.signal === 'idle'));
});
