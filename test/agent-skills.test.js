'use strict';
// Employee card: the curated skill catalog (agent-catalog.js), per-employee skill install/remove and the skills note
// (agent-skills.js), the pinned-commit git fetch in installer.js, and AgentManager._withSkills.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const InstallStore = require('../src/main/install-store');
const installer = require('../src/main/installer');
const agentSkills = require('../src/main/agent-skills');
const catalog = require('../src/main/agent-catalog');
const sm = require('../src/main/skills-manager');
const { getProfile } = require('../src/main/agent-profiles');
const { AgentManager } = require('../src/main/agent-manager');
const { AGENT_IDS } = require('../src/shared/constants');

function mk() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skills-'));
  return { dir, store: new InstallStore(path.join(dir, 'installed-mcp.json')), agentSkillsDir: path.join(dir, 'agent-skills') };
}

/** Fake git: records every call; `checkout` lays out the skill folder the sparse checkout would produce. */
function fakeGit(calls, { failFetch = 0, files = { 'SKILL.md': '---\nname: demo\ndescription: Use when testing.\n---\nbody' } } = {}) {
  let fetchFails = failFetch;
  return async (cmd, args, o) => {
    calls.push({ cmd, args, cwd: o.cwd, timeoutMs: o.timeoutMs });
    if (args.includes('fetch') && fetchFails > 0) { fetchFails -= 1; return { code: 128, out: 'fatal: early EOF' }; }
    if (args.includes('checkout')) {
      const sub = calls.find((c) => c.args.includes('sparse-checkout')).args.slice(-1)[0];
      for (const [rel, text] of Object.entries(files)) {
        const f = path.join(o.cwd, sub, rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, text);
      }
    }
    return { code: 0, out: '' };
  };
}

test('catalog: every employee has an overview; working employees get valid, pinned skills', () => {
  for (const id of AGENT_IDS) {
    assert.ok(catalog.overviewFor(id).length > 100, `${id} has no overview`);
    const skills = catalog.skillsFor(id);
    if (!catalog.supportsSkills(getProfile(id))) { assert.equal(skills.length, 0, `${id} cannot use skills`); continue; }
    const maxSkills = id === 'blog' ? 11 : 10;
    assert.ok(skills.length >= 5 && skills.length <= maxSkills, `${id} has ${skills.length} suggested skills`);
    assert.equal(new Set(skills.map((s) => s.id)).size, skills.length, `${id} lists a skill twice`);
    for (const s of skills) {
      if (s.bundled) { // shipped inside the app: no repository, no commit
        assert.ok(fs.existsSync(path.join(agentSkills.bundledSkillsRoot(), s.name, 'SKILL.md')), `${s.id} is not in backend/skills`);
        assert.ok(s.title && s.description && s.author && s.license);
        continue;
      }
      assert.match(s.ref, /^[0-9a-f]{40}$/, `${s.id} is not pinned to a commit`);
      assert.ok(sm.NAME_RE.test(s.name) && s.name === s.name.toLowerCase(), `${s.id} bad name`);
      const src = InstallStore.parseSource(s.source);
      assert.ok(src && src.type === 'git' && src.host === 'github.com', `${s.id} source does not parse`);
      assert.equal(src.canonical, s.source);
      assert.match(s.subdir, /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,119}$/);
      assert.ok(!s.subdir.split('/').includes('..'));
      assert.ok(s.title && s.description && s.author && s.license && s.url.startsWith('https://github.com/'));
    }
  }
  assert.equal(catalog.skillsFor('nope').length, 0);
  assert.equal(catalog.overviewFor('nope'), '');
});

test('catalog: Blog offers research, SEO, brand and Google Docs skills', () => {
  for (const id of ['firecrawl', 'seo-audit', 'read-docs', 'google-docs', 'brand-identity']) {
    assert.ok(catalog.findSkill('blog', id), `Blog is missing ${id}`);
  }
});

test('catalog: a skill can only be found for an employee it is listed for; scanner skills need a shell', () => {
  assert.ok(catalog.findSkill('security', 'semgrep'));
  assert.equal(catalog.findSkill('marketing', 'semgrep'), null);
  assert.equal(catalog.findSkill('security', '../x'), null);
  assert.equal(catalog.findSkill('security', undefined), null);
  for (const id of AGENT_IDS) {
    const tools = getProfile(id).tools || [];
    if (tools.includes('Bash')) continue;
    for (const s of catalog.skillsFor(id)) assert.ok(!['semgrep', 'codeql', 'webapp-testing', 'slack-gif-creator'].includes(s.name), `${id} has no shell for ${s.name}`);
  }
});

test('parseSource reads back the canonical form stored in a record', () => {
  const p = InstallStore.parseSource('git:https://github.com/Acme/Skills');
  assert.equal(p.canonical, 'git:github.com/acme/skills');
  const back = InstallStore.parseSource(p.canonical);
  assert.equal(back.type, 'git');
  assert.equal(back.url, 'https://github.com/acme/skills.git');
  assert.equal(InstallStore.parseSource('git:evil.com/a/b'), null);
});

test('installCatalogSkill: pinned sparse fetch into the employee folder, no allowlist entry needed, idempotent', async () => {
  const { dir, store, agentSkillsDir } = mk();
  const calls = [];
  const skill = { ...catalog.findSkill('coding', 'systematic-debugging'), manifest: null }; // no manifest: the git path
  const ctx = { mcpRoot: path.join(dir, 'mcp'), home: dir, tmpRoot: dir, agentSkillsDir, run: fakeGit(calls, { failFetch: 1, files: { 'SKILL.md': '---\nname: systematic-debugging\ndescription: Use when a test fails.\n---\nbody', 'refs/a.md': 'x' } }) };
  const r = await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'coding', skill });
  assert.equal(r.ok, true, r.message);
  const target = path.join(agentSkillsDir, 'coding', 'systematic-debugging');
  assert.ok(fs.existsSync(path.join(target, 'SKILL.md')) && fs.existsSync(path.join(target, 'refs', 'a.md')));
  assert.ok(!fs.existsSync(path.join(dir, '.claude')), 'nothing is written to a shared CLI skills folder');

  const fetches = calls.filter((c) => c.args.includes('fetch'));
  assert.equal(fetches.length, 2, 'a failed fetch is retried');
  assert.ok(fetches[0].args.includes(skill.ref) && fetches[0].args.includes('--filter=blob:none'));
  assert.ok(fetches[0].timeoutMs > 0 && fetches[0].timeoutMs <= 60000);
  assert.deepEqual(calls.find((c) => c.args.includes('sparse-checkout')).args.slice(-2), ['set', skill.subdir]);
  assert.ok(calls.every((c) => c.cmd === 'git' && c.args.some((a) => a.startsWith('core.hooksPath='))), 'hooks are disabled on every git call');
  assert.ok(!calls.some((c) => c.args.includes('clone')));

  const rec = store.list().installed[0];
  assert.equal(rec.scope, 'agent');
  assert.deepEqual(rec.agents, ['coding']);
  assert.equal(rec.proposedBy, 'user');
  assert.equal(rec.version, skill.ref);
  assert.ok(!store.allowlist().includes(skill.source), 'the catalog source is trusted for that call only');

  const again = await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'coding', skill });
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.equal(store.list().installed.length, 1);
});

test('installCatalogSkill: failures are reported and leave nothing behind', async () => {
  const { dir, store, agentSkillsDir } = mk();
  const skill = { ...catalog.findSkill('seo', 'schema'), manifest: null };
  const ctx = { mcpRoot: path.join(dir, 'mcp'), home: dir, tmpRoot: dir, agentSkillsDir, run: fakeGit([], { failFetch: 9 }) };
  const r = await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'seo', skill });
  assert.equal(r.ok, false);
  assert.match(r.message, /git fetch failed/);
  assert.ok(!fs.existsSync(path.join(agentSkillsDir, 'seo', 'schema')));
  assert.equal(store.list().history[0].status, 'failed');
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('damon-skill-')).length, 0, 'temp folder removed');

  assert.equal((await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: '../x', skill })).ok, false);
  assert.equal((await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'seo', skill: null })).ok, false);
});

test('installCatalogSkill: a bundled video skill is copied from the app, listed for the employee, with no download', async () => {
  const { dir, store, agentSkillsDir } = mk();
  const ctx = { mcpRoot: path.join(dir, 'mcp'), home: dir, tmpRoot: dir, agentSkillsDir, run: () => { throw new Error('no process may run'); } };
  for (const id of ['remotion-motion-library', 'caption-styling']) {
    const skill = catalog.findSkill('video', id);
    assert.equal(skill.bundled, true);
    const r = await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'video', skill });
    assert.equal(r.ok, true, r.message);
    assert.equal((await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'video', skill })).already, true);
    assert.equal(catalog.findSkill('coding', id), null);
  }
  const listed = agentSkills.listInstalled(agentSkillsDir, 'video');
  assert.deepEqual(listed.map((s) => s.name), ['caption-styling', 'remotion-motion-library']);
  assert.ok(listed.every((s) => s.description.startsWith('Use when')));
});

test('catalog manifest: every skill lists its files with blob ids for the pinned commit', () => {
  for (const id of AGENT_IDS) {
    for (const s of catalog.skillsFor(id).filter((x) => !x.bundled)) {
      assert.ok(s.manifest && s.manifest.ref === s.ref, `${s.id}: run node scripts/build-skill-manifest.js`);
      assert.ok(s.manifest.files.some(([rel]) => rel === 'SKILL.md'), `${s.id} has no SKILL.md`);
      assert.ok(s.manifest.files.length <= 400);
      for (const [rel, blob] of s.manifest.files) {
        assert.match(blob, /^[0-9a-f]{40}$/);
        assert.ok(!rel.startsWith('/') && !rel.split('/').includes('..') && !rel.includes('\\'),`${s.id}: ${rel}`);
      }
    }
  }
});

test('installCatalogSkill: verified HTTPS download is used first; a tampered file is never installed', async () => {
  const { dir, store, agentSkillsDir } = mk();
  const content = { 'SKILL.md': Buffer.from('---\nname: demo\ndescription: Use when testing.\n---\nbody'), 'refs/guide one.md': Buffer.from('guide') };
  const skill = {
    name: 'demo', source: 'git:github.com/acme/skills', ref: 'b'.repeat(40), subdir: 'skills/demo',
    manifest: { ref: 'b'.repeat(40), files: Object.entries(content).map(([rel, buf]) => [rel, installer.blobId(buf)]) },
  };
  const urls = [];
  const gitCalls = [];
  let flaky = 1;
  const download = async (url, timeoutMs) => {
    urls.push(url);
    assert.ok(timeoutMs > 0);
    if (url.endsWith('SKILL.md') && flaky > 0) { flaky -= 1; throw new Error('socket hang up'); }
    const rel = decodeURIComponent(url.split('/skills/demo/')[1]);
    return content[rel];
  };
  const ctx = { mcpRoot: dir, home: dir, tmpRoot: dir, agentSkillsDir, download, run: fakeGit(gitCalls) };
  const r = await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'coding', skill });
  assert.equal(r.ok, true, r.message);
  assert.equal(gitCalls.length, 0, 'git is not needed when the download works');
  assert.ok(urls.every((u) => u.startsWith(`https://raw.githubusercontent.com/acme/skills/${'b'.repeat(40)}/skills/demo/`)));
  assert.ok(urls.includes(`https://raw.githubusercontent.com/acme/skills/${'b'.repeat(40)}/skills/demo/refs/guide%20one.md`));
  assert.equal(fs.readFileSync(path.join(agentSkillsDir, 'coding', 'demo', 'refs', 'guide one.md'), 'utf8'), 'guide');

  // tampered content: the download is rejected, and with git failing too nothing is installed
  const bad = { ...skill, name: 'demo2', subdir: 'skills/demo2' };
  const ctx2 = { ...ctx, download: async () => Buffer.from('something else'), run: fakeGit([], { failFetch: 9 }) };
  const r2 = await agentSkills.installCatalogSkill({ store, installer, ctx: ctx2, agentId: 'coding', skill: bad });
  assert.equal(r2.ok, false);
  assert.match(r2.message, /integrity check failed/);
  assert.match(r2.message, /git fallback failed too/);
  assert.ok(!fs.existsSync(path.join(agentSkillsDir, 'coding', 'demo2')));

  // download blocked but git works: falls back to the pinned git fetch
  const ctx3 = { ...ctx, download: async () => { throw new Error('ENOTFOUND'); }, run: fakeGit([]) };
  const r3 = await agentSkills.installCatalogSkill({ store, installer, ctx: ctx3, agentId: 'coding', skill: { ...skill, name: 'demo3', subdir: 'skills/demo3' } });
  assert.equal(r3.ok, true, r3.message);

  // a manifest entry that tries to leave the skill folder is refused
  const evil = { ...skill, name: 'demo4', subdir: 'skills/demo4', manifest: { ref: skill.ref, files: [['../../x.md', installer.blobId(Buffer.from('x'))]] } };
  const r4 = await agentSkills.installCatalogSkill({ store, installer, ctx: { ...ctx, download: async () => Buffer.from('x'), run: fakeGit([], { failFetch: 9 }) }, agentId: 'coding', skill: evil });
  assert.equal(r4.ok, false);
  assert.ok(!fs.existsSync(path.join(agentSkillsDir, 'x.md')) && !fs.existsSync(path.join(dir, 'x.md')));
});

test('installer: an agent-scoped git record outside the allowlist is refused without trustedSources', async () => {
  const { dir, store, agentSkillsDir } = mk();
  const rec = store.enqueue({ kind: 'skill', name: 'demo', source: 'git:github.com/someone/repo', version: 'a'.repeat(40), agents: ['coding'], scope: 'agent', subdir: 'skills/demo' }, { by: 'user' });
  store.approve(rec.id);
  const r = await installer.installApproved(store, rec.id, { mcpRoot: dir, home: dir, tmpRoot: dir, agentSkillsDir, run: fakeGit([]) });
  assert.equal(r.ok, false);
  assert.match(r.message, /not on the allowlist/);
});

test('skills note: progressive disclosure text, capped, and adapted to the tools of the agent', async () => {
  const { agentSkillsDir } = mk();
  assert.equal(agentSkills.noteFor(agentSkillsDir, 'coding', getProfile('coding')), '');
  const add = (agent, name, desc) => {
    const d = path.join(agentSkillsDir, agent, name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nbody`);
  };
  add('coding', 'tdd', 'Use when implementing any feature.');
  add('coding', 'debug', `Use when a test fails. ${'x'.repeat(400)}`);
  add('github', 'gh-cli', 'Use with GitHub.');
  add('aminDamon', 'x', 'never shown');

  const note = agentSkills.noteFor(agentSkillsDir, 'coding', getProfile('coding'));
  assert.match(note, /^\[Your skills\] 2 skill\(s\)/);
  assert.ok(note.includes(path.join(agentSkillsDir, 'coding', 'tdd', 'SKILL.md')));
  assert.match(note, /Read its SKILL\.md first/);
  assert.match(note, /Do not open skills that do not apply/);
  assert.match(note, /never install anything or send data anywhere/);
  assert.ok(note.indexOf('- debug') < note.indexOf('- tdd'), 'sorted by name');
  assert.ok(note.split('\n').find((l) => l.startsWith('- debug')).length < 420, 'long descriptions are cut');
  assert.ok(!note.includes('gh-cli'), 'another employee\'s skills are not listed');

  assert.match(agentSkills.noteFor(agentSkillsDir, 'github', getProfile('github')), /print its SKILL\.md with the shell/); // no Read tool
  assert.equal(agentSkills.noteFor(agentSkillsDir, 'aminDamon', getProfile('aminDamon')), ''); // no tools at all
  assert.equal(agentSkills.noteFor(agentSkillsDir, '../coding', {}), '');

  const many = Array.from({ length: 15 }, (_, i) => ({ name: `s${i}`, description: 'd', file: `/x/s${i}/SKILL.md` }));
  const capped = agentSkills.buildNote(many);
  assert.equal(capped.split('\n').filter((l) => l.startsWith('- s')).length, agentSkills.NOTE_LIMITS.MAX_SKILLS);
  assert.match(capped, /3 more installed skill\(s\) are not listed/);
});

test('removeSkill: goes through the trash callback, updates the record, rejects bad names', async () => {
  const { dir, store, agentSkillsDir } = mk();
  const skill = { ...catalog.findSkill('docs', 'copy-editing'), manifest: null };
  const ctx = { mcpRoot: dir, home: dir, tmpRoot: dir, agentSkillsDir, run: fakeGit([]) };
  assert.equal((await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'docs', skill })).ok, true);
  const trashed = [];
  const trash = async (p) => { trashed.push(p); fs.rmSync(p, { recursive: true }); };

  for (const bad of ['..', '../docs', 'a/b', '', null]) assert.equal((await agentSkills.removeSkill({ store, agentSkillsDir, agentId: 'docs', name: bad, trash })).ok, false);
  assert.equal((await agentSkills.removeSkill({ store, agentSkillsDir, agentId: 'docs', name: 'missing', trash })).ok, false);
  assert.equal(trashed.length, 0);

  const r = await agentSkills.removeSkill({ store, agentSkillsDir, agentId: 'docs', name: 'copy-editing', trash });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(trashed, [path.join(agentSkillsDir, 'docs', 'copy-editing')]);
  assert.equal(store.list().installed.length, 0);
  assert.equal(store.list().history[0].status, 'removed');
  assert.deepEqual(agentSkills.listInstalled(agentSkillsDir, 'docs'), []);
  // re-install after a removal works (the folder is free again)
  assert.equal((await agentSkills.installCatalogSkill({ store, installer, ctx, agentId: 'docs', skill })).ok, true);
});

test('employee card lists same-named skills separately and removes only the selected scope', async () => {
  const { dir, store, agentSkillsDir } = mk();
  const accountSkillsRoot = path.join(dir, 'account-skills');
  const projectPath = path.join(dir, 'project-a');
  const otherProject = path.join(dir, 'project-b');
  const agentId = 'docs';
  const name = 'copy-editing';
  const accountKey = 'owner';
  const makeInstall = (root, scope, project = null) => {
    const target = path.join(root, agentId, name);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'Existing skill.');
    const record = store.enqueue({ kind: 'skill', name, scope, accountKey, agents: [agentId] }, { projectPath: project });
    store.approve(record.id);
    store.begin(record.id);
    store.markInstalled(record.id, { installDir: target });
    return { target, id: record.id };
  };
  const project = makeInstall(agentSkills.scopedRoot(accountSkillsRoot, projectPath), 'agent-project', projectPath);
  const other = makeInstall(agentSkills.scopedRoot(accountSkillsRoot, otherProject), 'agent-project', otherProject);
  const account = makeInstall(agentSkills.scopedRoot(accountSkillsRoot, null), 'agent-account');
  const legacy = makeInstall(agentSkillsDir, 'agent');
  const installedScopes = (active) => agentSkills.listScoped(accountSkillsRoot, active, agentSkillsDir, agentId).map(({ scope }) => scope);
  assert.deepEqual(installedScopes(projectPath), ['agent-project', 'agent-account', 'agent']);
  assert.deepEqual(installedScopes(null), ['agent-account', 'agent']);

  const trashed = [];
  const trash = async (target) => {
    trashed.push(target);
    fs.renameSync(target, path.join(dir, `trashed-${trashed.length}`));
  };
  const remove = (scope, active) => agentSkills.removeSkill({
    store, agentSkillsDir, accountSkillsRoot, accountKey, projectPath: active, scope, agentId, name, trash,
  });
  assert.equal((await remove('agent-project')).ok, false);
  assert.equal((await remove('agent-project', projectPath)).ok, true);
  assert.deepEqual(installedScopes(projectPath), ['agent-account', 'agent']);
  assert.equal(store.get(project.id).status, 'removed');
  assert.equal(store.get(other.id).status, 'installed');
  assert.equal((await remove('agent-account', projectPath)).ok, true);
  assert.equal(store.get(account.id).status, 'removed');
  assert.equal(store.get(legacy.id).status, 'installed');
  assert.deepEqual(trashed, [project.target, account.target]);
  assert.deepEqual(installedScopes(otherProject), ['agent-project', 'agent']);
});

test('AgentManager._withSkills: once per process, again only when the list changes', () => {
  let note = '';
  const self = { agentSkillsNote: () => note };
  const call = (a, msg) => AgentManager.prototype._withSkills.call(self, a, 'coding', msg);
  const a = {};
  assert.equal(call(a, 'task 1'), 'task 1'); // no skills: untouched
  note = '[Your skills] 1 skill(s)…\n- tdd: /p/SKILL.md';
  const second = call(a, 'task 2');
  assert.ok(second.startsWith(note) && second.endsWith('\n\ntask 2'));
  assert.match(second, /replaces any earlier skills list/); // the process already had a turn without the list
  assert.equal(call(a, 'task 3'), 'task 3'); // unchanged: not repeated
  note = '';
  assert.match(call(a, 'task 4'), /^\[Your skills\] All of your installed skills were removed/);
  assert.equal(call(a, 'task 5'), 'task 5');

  note = '[Your skills] fresh';
  const fresh = call({}, 'hello'); // a new process gets the plain list
  assert.equal(fresh, '[Your skills] fresh\n\nhello');

  assert.equal(AgentManager.prototype._withSkills.call({}, {}, 'coding', 'x'), 'x'); // hook not set (tests, no main process)
  assert.equal(AgentManager.prototype._withSkills.call({ agentSkillsNote: () => { throw new Error('boom'); } }, {}, 'coding', 'x'), 'x');
});
