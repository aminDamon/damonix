const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const InstallStore = require('../src/main/install-store');
const installer = require('../src/main/installer');
const { probeStdio, expandEnv } = require('../src/main/mcp-probe');
const { McpSecrets } = require('../src/main/mcp-secrets');
const { AgentManager } = require('../src/main/agent-manager');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'damon-mcp-test-'));
const mk = () => { const dir = tmp(); return { dir, store: new InstallStore(path.join(dir, 'installed-mcp.json')) }; };

// A tiny stdio MCP server: answers initialize and tools/list; with REQUIRE_TOKEN it exits when TOKEN is unset.
const FAKE_SERVER = `
if (process.env.REQUIRE_TOKEN && !process.env.TOKEN) { console.error('TOKEN is required'); process.exit(3); }
let buf = '';
process.stdout.write('starting up (not json)\\n');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } }) + '\\n');
    if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'search' }, { name: 'create_issue' }] } }) + '\\n');
  }
});`;
const fakeServerFile = () => { const f = path.join(tmp(), 'server.js'); fs.writeFileSync(f, FAKE_SERVER); return f; };

const fakeCrypto = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`enc:${s}`),
  decryptString: (b) => { const s = b.toString(); if (!s.startsWith('enc:')) throw new Error('bad'); return s.slice(4); },
});

test('remote sources: https only, no credentials/fragment; allowlist is per host', () => {
  const src = InstallStore.parseSource('url:https://mcp.linear.app/mcp');
  assert.deepEqual([src.type, src.host, src.url, src.canonical], ['url', 'mcp.linear.app', 'https://mcp.linear.app/mcp', 'url:https://mcp.linear.app/mcp']);
  assert.equal(InstallStore.parseSource('url:http://mcp.linear.app/mcp'), null);
  assert.equal(InstallStore.parseSource('url:https://user:pw@mcp.linear.app/mcp'), null);
  assert.equal(InstallStore.parseSource('url:https://mcp.linear.app/mcp#x'), null);
  assert.equal(InstallStore.parseSource('url:file:///etc/passwd'), null);
  assert.equal(InstallStore.cleanAllowEntry('url:https://mcp.linear.app/mcp'), 'url:mcp.linear.app');
  assert.equal(InstallStore.cleanAllowEntry('url:mcp.linear.app'), 'url:mcp.linear.app');
  assert.equal(InstallStore.cleanAllowEntry('url:*'), '');
  assert.equal(InstallStore.allowEntryFor(src), 'url:mcp.linear.app');
  assert.ok(InstallStore.isAllowed(src, ['url:mcp.linear.app']));
  assert.ok(!InstallStore.isAllowed(src, ['url:linear.app', 'npm:@modelcontextprotocol/*']));
  // a git source is still never an MCP server; a bare npm name is unchanged
  assert.equal(InstallStore.parseSource('npm:@playwright/mcp').type, 'npm');
});

test('normalizeProposal: remote MCP servers and env key names', () => {
  const { store } = mk();
  const r = store.normalizeProposal({ kind: 'mcp', name: 'Linear', source: 'https://mcp.linear.app/mcp', version: '1.0.0', agents: ['coding'] });
  assert.equal(r.source, 'url:https://mcp.linear.app/mcp');
  assert.equal(r.remote, true);
  assert.equal(r.version, ''); // hosted: no version pin
  assert.equal(store.normalizeProposal({ kind: 'skill', name: 'x', source: 'url:https://mcp.linear.app/mcp' }), null);
  assert.equal(store.normalizeProposal({ kind: 'mcp', name: 'g', source: 'https://github.com/o/r', agents: ['coding'] }), null);
  const n = store.normalizeProposal({ kind: 'mcp', name: 'gh', source: 'npm:@modelcontextprotocol/server-github', agents: ['coding'],
    env: ['github_personal_access_token', 'PATH', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'bad name', 'API_KEY', 'API_KEY'] });
  assert.deepEqual(n.envKeys, ['GITHUB_PERSONAL_ACCESS_TOKEN', 'API_KEY']);
});

test('remote install: registered via the provider, granted under its own name, honest outcome until logged in', async () => {
  const { dir, store } = mk();
  store.addAllow('url:mcp.linear.app');
  const rec = store.enqueue(store.normalizeProposal({ kind: 'mcp', name: 'linear', source: 'url:https://mcp.linear.app/mcp', agents: ['coding'] }), {});
  store.approve(rec.id);
  const seen = [];
  const r = await installer.installApproved(store, rec.id, { mcpRoot: path.join(dir, 'mcp'), home: dir, registerRemote: async (x, src) => { seen.push([x.name, src.url]); return { ok: true, auth: 'needs-auth' }; } });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(seen, [['linear', 'https://mcp.linear.app/mcp']]);
  assert.deepEqual(store.mcpServersFor('coding'), { linear: { type: 'http', url: 'https://mcp.linear.app/mcp' } });
  assert.equal(r.record.result.health.ok, false);
  assert.match(installer.mcpOutcome(r.record, 'coding'), /NOT usable yet: the user must log in/);
  assert.match(installer.plan(r.record, { home: dir }).command, /claude mcp add --transport http --scope user linear https:\/\/mcp\.linear\.app\/mcp/);
  // login done -> the check turns it green
  const h = await installer.checkHealth(store.get(rec.id), { checkRemote: async () => ({ state: 'connected' }) });
  const next = store.setHealth(rec.id, { health: h, auth: h.auth });
  assert.match(installer.mcpOutcome(next), /connected and logged in/);

  // without a provider CLI a remote record fails instead of pretending
  const rec2 = store.enqueue(store.normalizeProposal({ kind: 'mcp', name: 'linear2', source: 'url:https://mcp.linear.app/mcp', agents: ['coding'] }), {});
  store.approve(rec2.id);
  const r2 = await installer.installApproved(store, rec2.id, { mcpRoot: path.join(dir, 'mcp'), home: dir });
  assert.equal(r2.ok, false);
  assert.equal(store.get(rec2.id).status, 'failed');
});

test('npm install with keys: health check runs, secrets reach only the env, outcome names the missing key', async () => {
  const { dir, store } = mk();
  const ctx = {
    mcpRoot: path.join(dir, 'mcp'), home: dir, nodeCommand: 'node',
    run: async (cmd, args, o) => {
      const pkgDir = path.join(o.cwd, 'node_modules', '@modelcontextprotocol', 'server-github');
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@modelcontextprotocol/server-github', version: '1.0.0', bin: { 'server-github': 'cli.js' } }));
      fs.writeFileSync(path.join(pkgDir, 'cli.js'), '// server');
      return { code: 0, out: '' };
    },
    probe: async () => ({ ok: false, error: 'the server exited (code 1): GITHUB_PERSONAL_ACCESS_TOKEN not set' }),
  };
  const rec = store.enqueue(store.normalizeProposal({ kind: 'mcp', name: 'github', source: 'npm:@modelcontextprotocol/server-github', version: '1.0.0', agents: ['coding'], env: ['GITHUB_PERSONAL_ACCESS_TOKEN'] }), {});
  store.approve(rec.id);
  const r = await installer.installApproved(store, rec.id, ctx);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.record.result.health.ok, false);
  const out = installer.mcpOutcome(r.record, 'coding');
  assert.match(out, /does NOT start correctly/);
  assert.match(out, /GITHUB_PERSONAL_ACCESS_TOKEN.*Keys/);

  const servers = store.mcpServersFor('coding');
  const varName = InstallStore.secretVar('github', 'GITHUB_PERSONAL_ACCESS_TOKEN');
  assert.equal(varName, 'DAMON_MCP_GITHUB_GITHUB_PERSONAL_ACCESS_TOKEN');
  assert.equal(servers.inst_github.env.GITHUB_PERSONAL_ACCESS_TOKEN, `\${${varName}}`); // a reference, never the value
  assert.deepEqual(store.mcpEnvFor('coding', () => ({ GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_x', OTHER: 'no' })), { [varName]: 'ghp_x' });
  assert.deepEqual(store.mcpEnvFor('analyze', () => ({ GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_x' })), {});

  const ok = store.setHealth(rec.id, { health: { ok: true, tools: ['search_repositories', 'create_issue'], at: 1 } });
  assert.match(installer.mcpOutcome(ok, 'coding'), /installed and working for coding: 2 tools \(search_repositories, create_issue\)/);
});

test('probeStdio: real handshake lists tools; a crash or a missing key is reported, never "ok"', async () => {
  const script = fakeServerFile();
  const good = await probeStdio({ command: process.execPath, args: [script], env: {} }, { baseEnv: process.env, timeoutMs: 15000 });
  assert.deepEqual(good, { ok: true, tools: ['search', 'create_issue'] });

  const server = { command: process.execPath, args: [script], env: { REQUIRE_TOKEN: '1', TOKEN: '${DAMON_MCP_X_TOKEN}' } };
  const bad = await probeStdio(server, { baseEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, timeoutMs: 15000 });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /exited \(code 3\).*TOKEN is required.*not set: TOKEN/);

  const withKey = await probeStdio(server, { vars: { DAMON_MCP_X_TOKEN: 'v' }, baseEnv: process.env, timeoutMs: 15000 });
  assert.equal(withKey.ok, true);

  assert.deepEqual(expandEnv({ A: '${X}', B: 'plain', C: '${MISSING}' }, { X: '1' }), { env: { A: '1', B: 'plain' }, missing: ['C'] });
  const none = await probeStdio({ command: path.join(tmp(), 'does-not-exist') }, { timeoutMs: 5000 });
  assert.equal(none.ok, false);
});

test('McpSecrets: encrypted at rest, write-only keys list, clearing, refuses without OS key store', () => {
  const file = path.join(tmp(), 'mcp-secrets.json');
  const s = new McpSecrets(file, fakeCrypto());
  assert.deepEqual(s.set('github', { GITHUB_TOKEN: ' ghp_1 ', EXTRA: 'x' }, ['GITHUB_TOKEN']), ['GITHUB_TOKEN']);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('ghp_1')); // stored as ciphertext (base64)
  assert.deepEqual(s.get('github'), { GITHUB_TOKEN: 'ghp_1' });
  assert.deepEqual(s.keys('github'), ['GITHUB_TOKEN']);
  s.set('github', { GITHUB_TOKEN: '' }, ['GITHUB_TOKEN']);
  assert.deepEqual(s.keys('github'), []);
  assert.deepEqual(s.get('nothing'), {});
  const off = new McpSecrets(path.join(tmp(), 'x.json'), fakeCrypto(false));
  assert.throws(() => off.set('a', { K1: 'v' }), /Secure storage/);
});

test('refreshAgentTools kills only the default-slot process and keeps the resume id', async () => {
  let forgot = false;
  const proc = { pid: 0, killed: true }; // already gone: killTree is a no-op
  const fake = {
    sessions: new Map([['s1', { main: { agents: { dev: { proc, alive: true } }, chains: {} } }]]),
    _forgetResume: () => { forgot = true; },
  };
  assert.equal(AgentManager.prototype.refreshAgentTools.call(fake, 's1', 'dev'), true);
  await fake.sessions.get('s1').main.chains.dev;
  assert.equal(fake.sessions.get('s1').main.agents.dev, undefined);
  assert.equal(forgot, false);
  assert.equal(AgentManager.prototype.refreshAgentTools.call(fake, 's1', 'dev'), false); // nothing running
  assert.deepEqual(AgentManager.prototype.mainAgents.call({ sessions: new Map([['a', { main: { agents: { x: {}, y: {} } } }]]) }), [{ sessionId: 'a', agent: 'x' }, { sessionId: 'a', agent: 'y' }]);
});
