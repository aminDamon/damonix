'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sm = require('../src/main/skills-manager');

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  const mk = (rel, name, desc) => {
    const d = path.join(home, rel, name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nbody`);
    fs.writeFileSync(path.join(d, 'extra.txt'), 'x');
  };
  return { home, ctx: { home }, mk };
}

test('list reads claude, codex and legacy codex skills', () => {
  const { ctx, mk } = setup();
  mk('.claude/skills', 'a', 'A');
  mk('.claude/skills.disabled', 'b', 'B');
  mk('.agents/skills', 'c', 'C');
  mk('.codex/skills', 'd', 'D');
  mk('.codex/skills', 'c', 'dup');
  const items = sm.list(ctx);
  const by = (n) => items.filter((i) => i.name === n);
  assert.strictEqual(by('a')[0].enabled, true);
  assert.strictEqual(by('b')[0].enabled, false);
  assert.strictEqual(by('d')[0].legacy, true);
  assert.strictEqual(by('c').length, 1);
  assert.strictEqual(by('a')[0].description, 'A');
});

test('setEnabled moves between skills and skills.disabled, codex unsupported', () => {
  const { home, ctx, mk } = setup();
  mk('.claude/skills', 'a', 'A');
  sm.setEnabled({ provider: 'claude', scope: 'user', name: 'a', enabled: false }, ctx);
  assert.ok(fs.existsSync(path.join(home, '.claude/skills.disabled/a/SKILL.md')));
  sm.setEnabled({ provider: 'claude', scope: 'user', name: 'a', enabled: true }, ctx);
  assert.ok(fs.existsSync(path.join(home, '.claude/skills/a/SKILL.md')));
  assert.throws(() => sm.setEnabled({ provider: 'codex', scope: 'user', name: 'a', enabled: false }, ctx), { code: 'UNSUPPORTED' });
});

test('sync copies to .agents/skills / .claude/skills, refuses overwrite, rejects bad names', () => {
  const { home, ctx, mk } = setup();
  mk('.claude/skills', 'a', 'A');
  mk('.codex/skills', 'l', 'L');
  sm.sync({ from: 'claude', to: 'codex', scope: 'user', name: 'a' }, ctx);
  assert.ok(fs.existsSync(path.join(home, '.agents/skills/a/extra.txt')));
  assert.throws(() => sm.sync({ from: 'claude', to: 'codex', scope: 'user', name: 'a' }, ctx), { code: 'EXISTS' });
  sm.sync({ from: 'claude', to: 'codex', scope: 'user', name: 'a', overwrite: true }, ctx);
  sm.sync({ from: 'codex', to: 'claude', scope: 'user', name: 'l' }, ctx); // legacy source readable
  assert.ok(fs.existsSync(path.join(home, '.claude/skills/l/SKILL.md')));
  assert.ok(!fs.existsSync(path.join(home, '.codex/skills/a')));
  assert.throws(() => sm.sync({ from: 'claude', to: 'codex', scope: 'user', name: '../x' }, ctx), { code: 'BAD_NAME' });
  assert.throws(() => sm.sync({ from: 'claude', to: 'codex', scope: 'project', name: 'a' }, ctx), { code: 'NO_PROJECT' });
});

test('roles: only user/coding/aminDamon manage shared skills; others only private ones', () => {
  const { home, ctx, mk } = setup();
  const c = { ...ctx, agentSkillsDir: path.join(home, 'agent-skills') };
  mk('.claude/skills', 'a', 'A');
  for (const actor of ['docs', 'seo', 'reviewer']) {
    assert.throws(() => sm.create({ target: 'claude', scope: 'user', name: 'x', body: 'b' }, c, { actor }), { code: 'FORBIDDEN' });
    assert.throws(() => sm.sync({ from: 'claude', to: 'codex', scope: 'user', name: 'a' }, c, { actor }), { code: 'FORBIDDEN' });
    assert.throws(() => sm.setEnabled({ provider: 'claude', scope: 'user', name: 'a', enabled: false }, c, { actor }), { code: 'FORBIDDEN' });
  }
  assert.throws(() => sm.create({ target: 'claude', scope: 'user', name: 'x', body: 'b' }, c, { actor: 'nobody' }), { code: 'BAD_ACTOR' });
  sm.create({ target: 'claude', scope: 'user', name: 'x', description: 'X', body: 'b' }, c, { actor: 'coding' });
  sm.create({ target: 'codex', scope: 'user', name: 'y', body: 'b' }, c, { actor: 'aminDamon' });
  assert.ok(fs.existsSync(path.join(home, '.agents/skills/y/SKILL.md')));
  assert.throws(() => sm.create({ target: 'claude', scope: 'user', name: 'x', body: 'b' }, c, { actor: 'user' }), { code: 'EXISTS' });
  // private skills: any agent creates its own; only that agent (and the user) sees them
  sm.create({ target: 'agent', name: 'mine', body: 'b' }, c, { actor: 'docs' });
  assert.throws(() => sm.create({ target: 'agent', name: 'u', body: 'b' }, c, { actor: 'user' }), { code: 'BAD_ACTOR' });
  const seen = (actor) => sm.list(c, { actor }).filter((i) => i.scope === 'agent').map((i) => `${i.owner}/${i.name}`);
  assert.deepStrictEqual(seen('docs'), ['docs/mine']);
  assert.deepStrictEqual(seen('seo'), []);
  assert.deepStrictEqual(seen('user'), ['docs/mine']);
  assert.ok(!sm.list(c, { actor: 'seo' }).some((i) => i.name === 'mine'));
  assert.throws(() => sm.create({ target: 'claude', scope: 'user', name: 'NUL', body: 'b' }, c, { actor: 'user' }), { code: 'BAD_NAME' });
});

test('readHead never splits a multi-byte character at the byte limit', () => {
  const { home } = setup();
  const f = path.join(home, 'f.md');
  for (const pad of [0, 1, 2, 3]) {
    fs.writeFileSync(f, 'a'.repeat(8189 + pad) + 'سلام'.repeat(50));
    const t = sm.readHead(f);
    assert.ok(!t.includes('�'), `pad ${pad}`);
  }
  fs.writeFileSync(f, '---\nname: n\ndescription: >\n  first\n  second\n---\n');
  assert.strictEqual(sm.parseFrontmatter(sm.readHead(f)).description, 'first second');
});

test('temp skills: extract from prompt, materialize, cleanup, limits', () => {
  const { home } = setup();
  const line = (o) => JSON.stringify(o);
  const prompt = ['do it', '', '[Temporary skills]', line({ name: 'one', description: 'D', body: 'line1\nline2' }), line({ name: '../bad', body: 'x' }), 'garbage', line({ name: 'one', body: 'dup' }), '', '[Attached files]', '- a.js'].join('\n');
  const { prompt: p, skills } = sm.extractTemp(prompt);
  assert.deepStrictEqual(skills.map((s) => s.name), ['one']);
  assert.ok(!p.includes('Temporary skills') && p.includes('[Attached files]') && p.startsWith('do it'));
  const dir = path.join(home, 'tmp-task');
  const note = sm.materializeTemp(dir, skills);
  assert.ok(note.includes(path.join(dir, 'one', 'SKILL.md')));
  assert.strictEqual(sm.parseFrontmatter(fs.readFileSync(path.join(dir, 'one', 'SKILL.md'), 'utf8')).description, 'D');
  sm.cleanupTemp(dir);
  assert.ok(!fs.existsSync(dir));
  assert.deepStrictEqual(sm.extractTemp('plain').skills, []);
  const many = '\n\n[Temporary skills]\n' + Array.from({ length: 9 }, (_, i) => line({ name: 's' + i, body: 'b' })).join('\n');
  assert.strictEqual(sm.extractTemp('x' + many).skills.length, sm.TEMP_LIMITS.MAX_SKILLS);
});
