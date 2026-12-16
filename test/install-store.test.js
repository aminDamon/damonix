const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const InstallStore = require('../src/main/install-store');
const installer = require('../src/main/installer');
const { prepareSkill } = require('../src/main/skill-proposals');
const { noteFor } = require('../src/main/agent-skills');
const claudeRuntime = require('../src/main/providers/claude-runtime');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'damon-install-test-'));
const mk = () => { const dir = tmp(); return { dir, store: new InstallStore(path.join(dir, 'installed-mcp.json')) }; };
const mcp = (over = {}) => ({ kind: 'mcp', name: 'Demo', source: 'npm:@modelcontextprotocol/server-demo', version: '1.2.3', reason: 'needed', agents: ['testing', 'reviewer'], ...over });

test('normalizeProposal validates kind/source/version/agents', () => {
  const { store } = mk();
  const p = store.normalizeProposal(mcp());
  assert.equal(p.name, 'demo');
  assert.equal(p.source, 'npm:@modelcontextprotocol/server-demo');
  assert.deepEqual(p.agents, ['testing']); // reviewer never gets MCP
  assert.equal(store.normalizeProposal(mcp({ source: 'git:https://github.com/o/r' })), null); // git MCP not supported
  assert.equal(store.normalizeProposal(mcp({ source: 'npm:Bad Name; rm -rf /' })), null);
  assert.equal(store.normalizeProposal(mcp({ version: '^1.0.0' })), null);
  assert.equal(store.normalizeProposal(mcp({ agents: [] })), null);
  assert.equal(store.normalizeProposal(mcp({ args: ['../x'] })), null);
  assert.equal(store.normalizeProposal({ kind: 'other' }), null);
  const s = store.normalizeProposal({ kind: 'skill', name: 'seo-kit', source: 'https://github.com/acme/skills.git', version: 'v1', subdir: 'a/../b' });
  assert.equal(s, null);
  const s2 = store.normalizeProposal({ kind: 'skill', name: 'seo-kit', source: 'https://github.com/Acme/skills.git', subdir: 'skills/seo' });
  assert.equal(s2.source, 'git:github.com/acme/skills');
  assert.equal(s2.scope, 'project');
});

test('allowlist: defaults, matching, wildcard one level, invalid entries', () => {
  const { store } = mk();
  assert.ok(store.allowlist().includes('npm:@modelcontextprotocol/*'));
  const src = InstallStore.parseSource('npm:@modelcontextprotocol/server-demo');
  assert.ok(InstallStore.isAllowed(src, store.allowlist()));
  assert.ok(!InstallStore.isAllowed(InstallStore.parseSource('npm:evil'), store.allowlist()));
  assert.throws(() => store.addAllow('*'));
  assert.throws(() => store.addAllow('npm:'));
  assert.deepEqual(store.addAllow('github.com/acme/*').slice(-1), ['git:github.com/acme/*']);
  assert.ok(InstallStore.isAllowed(InstallStore.parseSource('https://github.com/acme/skills'), store.allowlist()));
  assert.ok(!InstallStore.isAllowed(InstallStore.parseSource('https://github.com/acmex/skills'), store.allowlist()));
  assert.ok(!store.removeAllow('git:github.com/acme/*').includes('git:github.com/acme/*'));
});

test('lifecycle: only an approved record installs; stale records expire', async () => {
  const { dir, store } = mk();
  const rec = store.enqueue(store.normalizeProposal(mcp()), { by: 'aminDamon', sessionId: 's', taskId: 't' });
  assert.equal(rec.status, 'pending');
  const ctx = { mcpRoot: path.join(dir, 'mcp'), home: dir, nodeCommand: 'node', run: async () => ({ code: 0, out: '' }) };
  const refused = await installer.installApproved(store, rec.id, ctx);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /not approved/);
  assert.equal(store.get(rec.id).status, 'pending');
  const again = store.enqueue(store.normalizeProposal(mcp({ name: 'two' })), {});
  assert.equal(store.expireStale(), 2);
  assert.equal(store.get(again.id).status, 'expired');
});

test('installApproved: allowlist is re-checked; MCP install records a server for the granted agents only', async () => {
  const { dir, store } = mk();
  const ctx = {
    mcpRoot: path.join(dir, 'mcp'), home: dir, nodeCommand: 'node',
    run: async (cmd, args, o) => { // fake npm: lay out the package
      assert.ok(args.includes('--ignore-scripts'));
      const pkgDir = path.join(o.cwd, 'node_modules', '@modelcontextprotocol', 'server-demo');
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@modelcontextprotocol/server-demo', version: '1.2.3', bin: { demo: 'cli.js' } }));
      fs.writeFileSync(path.join(pkgDir, 'cli.js'), '// server');
      return { code: 0, out: '' };
    },
  };
  const notAllowed = store.enqueue(store.normalizeProposal(mcp({ source: 'npm:evil-pkg', name: 'evil' })), {});
  store.approve(notAllowed.id);
  const r0 = await installer.installApproved(store, notAllowed.id, ctx);
  assert.equal(r0.ok, false);
  assert.match(r0.message, /allowlist/);
  assert.equal(store.get(notAllowed.id).status, 'failed');

  const rec = store.enqueue(store.normalizeProposal(mcp()), {});
  store.approve(rec.id);
  const r = await installer.installApproved(store, rec.id, ctx);
  assert.equal(r.ok, true, r.message);
  assert.equal(store.get(rec.id).status, 'installed');
  const servers = store.mcpServersFor('testing');
  assert.deepEqual(Object.keys(servers), ['inst_demo']);
  assert.equal(servers.inst_demo.env.ELECTRON_RUN_AS_NODE, '1');
  assert.deepEqual(store.mcpServersFor('coding'), {});
  assert.deepEqual(store.mcpServersFor('reviewer'), {});
  const l = store.list();
  assert.equal(l.installed.length, 1);
  assert.equal(l.history.length, 1);
});

test('skill install copies SKILL.md, never overwrites, skips symlink-free filters', async () => {
  const { dir, store } = mk();
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  store.addAllow('npm:skill-pack');
  const ctx = {
    mcpRoot: path.join(dir, 'mcp'), home: dir, tmpRoot: dir,
    run: async (cmd, args, o) => {
      const pkgDir = path.join(o.cwd, 'node_modules', 'skill-pack');
      fs.mkdirSync(path.join(pkgDir, 'skills', 'kit'), { recursive: true });
      fs.writeFileSync(path.join(pkgDir, 'skills', 'kit', 'SKILL.md'), '---\nname: kit\n---\nhi');
      return { code: 0, out: '' };
    },
  };
  const rec = store.enqueue(store.normalizeProposal({ kind: 'skill', name: 'kit', source: 'npm:skill-pack', scope: 'project' }), { projectPath: project });
  store.approve(rec.id);
  const r = await installer.installApproved(store, rec.id, ctx);
  assert.equal(r.ok, true, r.message);
  assert.ok(fs.existsSync(path.join(project, '.claude', 'skills', 'kit', 'SKILL.md')));
  const rec2 = store.enqueue(store.normalizeProposal({ kind: 'skill', name: 'kit', source: 'npm:skill-pack', scope: 'project' }), { projectPath: project });
  store.approve(rec2.id);
  const r2 = await installer.installApproved(store, rec2.id, ctx);
  assert.equal(r2.ok, false);
  assert.match(r2.message, /already exists/);
});

test('chat skill approval selects a validated source, employee and scope', async () => {
  const { dir, store } = mk();
  const projectPath = path.join(dir, 'project-a');
  const anotherProject = path.join(dir, 'project-b');
  fs.mkdirSync(projectPath);
  fs.mkdirSync(anotherProject);
  for (const source of ['npm:skill-pack', 'npm:another-pack']) store.addAllow(source);
  let downloads = 0;
  const ctx = {
    home: dir, tmpRoot: dir, accountKey: 'owner', accountSkillsRoot: path.join(dir, 'scoped'),
    agentSkillsDir: path.join(dir, 'legacy'),
    run: async (_cmd, args, { cwd }) => {
      downloads++;
      const pkg = args.at(-1).split('@')[0];
      const folder = path.join(cwd, 'node_modules', pkg);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: kit\ndescription: Test skill\n---\n');
      return { code: 0, out: '' };
    },
  };
  const raw = { name: 'kit', agents: ['blog', 'docs'], sources: [
    { source: 'npm:skill-pack', version: '1.0.0' }, { source: 'npm:another-pack', version: '2.0.0' },
  ] };
  const prepare = (over = {}) => prepareSkill({ raw, store, ctx, projectPath, targets: ['blog', 'docs'], responsible: [], ...over });
  const enqueue = (proposal) => store.enqueue({ ...proposal, accountKey: ctx.accountKey }, { projectPath });
  const { proposal } = prepare();
  assert.equal(proposal.scope, 'agent-project');
  assert.equal(proposal.choices.length, 8);
  const record = enqueue(proposal);
  assert.equal(prepare().proposal, undefined);
  assert.equal((await installer.installApproved(store, record.id, ctx)).ok, false);
  assert.throws(() => store.approve(record.id), /valid skill/);
  assert.throws(() => store.approveSkillChoice(record.id, 'unoffered-id'), /valid skill/);
  assert.equal(downloads, 0);
  const blog = proposal.choices.find(({ install }) => install.scope === 'agent-project' && install.agents[0] === 'blog' && install.version === '2.0.0');
  const approved = store.approveSkillChoice(record.id, blog.id);
  assert.equal(approved.source, 'npm:another-pack');
  assert.equal((await installer.installApproved(store, record.id, ctx)).ok, true);
  const note = (agent, project, root = ctx.accountSkillsRoot) => noteFor(ctx.agentSkillsDir, agent, { tools: ['Read'] }, { accountRoot: root, projectPath: project });
  assert.match(note('blog', projectPath), /Test skill/);
  assert.equal(note('blog', anotherProject), '');
  assert.equal(note('docs', projectPath), '');
  assert.equal(note('blog', projectPath, path.join(dir, 'other-account')), '');
  const { proposal: accountProposal } = prepare();
  const accountChoice = accountProposal.choices.find(({ install }) => install.scope === 'agent-account' && install.agents[0] === 'docs');
  const accountRecord = enqueue(accountProposal);
  assert.equal(store.approveSkillChoice(accountRecord.id, accountChoice.id).projectPath, null);
  assert.equal((await installer.installApproved(store, accountRecord.id, ctx)).ok, true);
  assert.match(note('docs', anotherProject), /Test skill/);
});

test('automatic skill proposals skip installed, pending and previously declined skills for the same work', () => {
  const { dir, store } = mk();
  const projectPath = path.join(dir, 'project');
  fs.mkdirSync(projectPath);
  const ctx = { home: dir, agentSkillsDir: path.join(dir, 'legacy'), accountSkillsRoot: path.join(dir, 'scoped'), providerId: 'claude', profileFor: () => ({ skills: true }) };
  const raw = { name: 'read-docs', agents: ['docs'] };
  const gap = { agent: 'blog', reason: 'Verify API behavior', manualWork: 'Read release notes manually' };
  const prepare = (over = {}) => prepareSkill({ raw, gap, store, ctx, projectPath, targets: ['blog', 'docs'], responsible: [], ...over });
  const { proposal } = prepare();
  assert.deepEqual(proposal.agents, ['blog']);
  assert.equal(proposal.manualWork, gap.manualWork);
  assert.ok(proposal.choices.every((choice) => choice.allowlisted));
  const record = store.enqueue(proposal, { projectPath });
  assert.equal(prepare().proposal, undefined);
  store.reject(record.id);
  assert.equal(prepare().proposal, undefined);
  assert.ok(prepare({ gap: null }).proposal);
  const projectSkill = path.join(projectPath, '.claude', 'skills', raw.name);
  fs.mkdirSync(projectSkill, { recursive: true });
  fs.writeFileSync(path.join(projectSkill, 'SKILL.md'), 'An existing skill.');
  assert.equal(prepare({ gap: { ...gap, agent: 'docs' } }).proposal, undefined);
  assert.equal(prepare({ raw: { name: 'untrusted', source: 'npm:untrusted-pack', version: '1.0.0' } }).proposal, undefined);
});

test('shared skills only suppress proposals when the destination can use them', () => {
  const { dir, store } = mk();
  const projectPath = path.join(dir, 'project');
  const ctx = { home: dir, agentSkillsDir: path.join(dir, 'legacy'), accountSkillsRoot: path.join(dir, 'scoped') };
  const name = 'read-docs';
  const claudeProjectSkill = path.join(projectPath, '.claude', 'skills', name);
  const createSkill = (folder) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'SKILL.md'), 'Existing skill.');
  };
  createSkill(claudeProjectSkill);
  const proposalFor = (providerId, profile) => prepareSkill({
    raw: { name }, gap: { agent: 'blog', reason: 'Verify docs' }, store, projectPath, targets: ['blog'], responsible: [],
    ctx: { ...ctx, providerId, profileFor: () => profile },
  }).proposal;
  assert.ok(proposalFor('codex', { tools: ['Read'] }));
  assert.ok(proposalFor('anthropic', { tools: ['Read'] }));
  assert.ok(proposalFor('claude', { tools: ['Read'], skills: false }));
  assert.ok(proposalFor('claude', { tools: ['Read'], skills: true, project: false }));
  assert.equal(proposalFor('claude', { tools: ['Read'], skills: true, project: true }), undefined);

  createSkill(path.join(projectPath, '.agents', 'skills', name));
  assert.equal(proposalFor('codex', { tools: ['Read'] }), undefined);
  createSkill(path.join(dir, '.claude', 'skills', name));
  assert.equal(proposalFor('claude', { tools: ['Read'], skills: true, project: false }), undefined);
  createSkill(path.join(ctx.agentSkillsDir, 'docs', name));
  assert.ok(proposalFor('anthropic', { tools: ['Read'] }));
  createSkill(path.join(ctx.agentSkillsDir, 'blog', name));
  assert.equal(proposalFor('anthropic', { tools: ['Read'] }), undefined);
});

test('skill deduplication finds a declined proposal outside the visible history', () => {
  const { dir, store } = mk();
  const projectPath = path.join(dir, 'project');
  fs.mkdirSync(projectPath);
  const ctx = { home: dir, agentSkillsDir: path.join(dir, 'legacy'), accountSkillsRoot: path.join(dir, 'scoped'), accountKey: 'owner' };
  const propose = () => prepareSkill({
    raw: { name: 'read-docs' }, gap: { agent: 'blog', reason: 'Verify docs' }, store, ctx, projectPath, targets: ['blog'], responsible: [],
  }).proposal;
  const original = store.enqueue({ ...propose(), accountKey: ctx.accountKey }, { projectPath });
  store.reject(original.id);
  for (let index = 0; index < 105; index++) {
    const unrelated = store.enqueue(store.normalizeProposal(mcp({ name: `unrelated-${index}` })));
    store.reject(unrelated.id);
  }
  assert.equal(store.list(ctx.accountKey).history.length, 100);
  assert.ok(!store.list(ctx.accountKey).history.some((r) => r.id === original.id));
  assert.equal(propose(), undefined);
});

test('scrubbedEnv drops app secrets', () => {
  process.env.DAMON_EMAIL_TOKEN = 'secret';
  process.env.ANTHROPIC_API_KEY = 'secret';
  const env = installer.scrubbedEnv();
  assert.equal(env.DAMON_EMAIL_TOKEN, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.npm_config_ignore_scripts, 'true');
});

test('claude-runtime attaches installed configs for every mcp mode', () => {
  const has = (args, f) => args.some((a, i) => a === '--mcp-config' && args[i + 1] === `"${f}"`);
  const none = claudeRuntime.buildArgs({ mcp: 'none' }, { mcpConfigs: ['/x/inst.json'] });
  assert.ok(none.includes('--strict-mcp-config') && has(none, '/x/inst.json'));
  const all = claudeRuntime.buildArgs({ mcp: 'all' }, { mcpConfigs: ['/a.json', '/x/inst.json'] });
  assert.ok(!all.includes('--strict-mcp-config') && has(all, '/a.json') && has(all, '/x/inst.json'));
  assert.ok(!claudeRuntime.buildArgs({ mcp: 'none' }, {}).includes('--mcp-config'));
});
