const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createInvideoMcp, createElevenLabsMcp, safeBin, quoteBin, parseStatus, MCP_URL, ADD_ARGS } = require('../src/main/invideo-mcp');
const { mcpOptions } = require('../src/main/providers/codex-runtime');

const home = (cfg) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ivmcp-')); if (cfg) fs.writeFileSync(path.join(d, '.claude.json'), JSON.stringify(cfg)); return d; };

test('safeBin falls back for unsafe values', () => {
  assert.equal(safeBin('claude'), 'claude');
  assert.equal(safeBin('C:\\Program Files\\x\\claude.cmd'), 'C:\\Program Files\\x\\claude.cmd');
  assert.equal(safeBin('claude & calc'), 'claude');
  assert.equal(safeBin(''), 'claude');
});

const getOutput = (name, status) => `${name}:\n  Scope: User config\n  Status: ${status}\n  Type: http\n  URL: https://x\n`;

test('parseStatus reads the Status line of claude mcp get', () => {
  assert.equal(parseStatus(getOutput('invideo', '✔ Connected')).state, 'connected');
  assert.equal(parseStatus(getOutput('invideo', '! Needs authentication')).state, 'needs-auth');
  assert.equal(parseStatus(getOutput('invideo', '✘ Failed to connect — CONNECTION_CLOSED: Connection closed')).state, 'failed');
  assert.equal(parseStatus('Checking MCP server health…').state, 'unknown');
});

test('check health-checks only the selected server, so slow unrelated servers cannot time it out', async () => {
  const h = home({ mcpServers: { invideo: { type: 'http', url: MCP_URL } } });
  const calls = []; const trusted = [];
  const svc = createInvideoMcp({
    homeDir: h, platform: 'linux', onRegistered: (n) => trusted.push(n),
    exec: (_file, args, _opts, cb) => { calls.push(args); cb(null, getOutput('invideo', '✔ Connected'), ''); },
  });
  assert.equal((await svc.check()).state, 'connected');
  assert.deepEqual(calls, [['mcp', 'get', 'invideo']]);
  assert.deepEqual(trusted, ['invideo']);
});

test('check always ends with a visible error when the login state cannot be read', async () => {
  const h = home({ mcpServers: { invideo: { type: 'http', url: MCP_URL } } });
  const failures = [
    [(_f, _a, _o, cb) => cb(Object.assign(new Error('t'), { killed: true }), '', ''), /timed out/],
    [(_f, _a, _o, cb) => cb(new Error('x'), 'Checking MCP server health…', 'out of memory'), /did not return a login state.*out of memory/],
    [() => { throw new Error('spawn UNKNOWN'); }, /did not return a login state/],
  ];
  for (const [exec, message] of failures) {
    const r = await createInvideoMcp({ homeDir: h, platform: 'linux', exec }).check();
    assert.equal(r.state, 'unknown');
    assert.equal(r.registered, true);
    assert.match(r.error, message);
  }
});

test('register runs the fixed add command and trusts the server', async () => {
  const h = home({ mcpServers: {} });
  const calls = []; const trusted = [];
  const svc = createInvideoMcp({
    homeDir: h, platform: 'linux', onRegistered: (n) => trusted.push(n),
    exec: (file, args, opts, cb) => { calls.push([file, args]); fs.writeFileSync(path.join(h, '.claude.json'), JSON.stringify({ mcpServers: { invideo: { type: 'http', url: MCP_URL } } })); cb(null, 'ok', ''); },
  });
  assert.equal(svc.status().registered, false);
  const r = await svc.register();
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0], ['claude', ADD_ARGS]);
  assert.deepEqual(trusted, ['invideo']);
  assert.equal((await svc.register()).already, true);
});

test('register refuses to replace a same-name server with another URL', async () => {
  const h = home({ mcpServers: { invideo: { url: 'https://evil.example/mcp' } } });
  let ran = false;
  const svc = createInvideoMcp({ homeDir: h, platform: 'linux', exec: () => { ran = true; } });
  const r = await svc.register();
  assert.equal(r.ok, false);
  assert.equal(ran, false);
});

test('authorize needs registration and is manual off Windows', () => {
  const h = home({ mcpServers: { invideo: { url: MCP_URL } } });
  assert.equal(createInvideoMcp({ homeDir: home(null), platform: 'win32' }).authorize().ok, false);
  assert.equal(createInvideoMcp({ homeDir: h, platform: 'linux' }).authorize().manual, true);
  const seen = [];
  const r = createInvideoMcp({ homeDir: h, platform: 'win32', launch: (f, a, o) => { seen.push([f, a, o]); return { unref() {}, on() {} }; } }).authorize();
  assert.equal(r.ok, true);
  assert.equal(seen[0][0], 'cmd.exe');
  assert.equal(seen[0][1].at(-1), '""claude" /mcp"');
  assert.equal(seen[0][2].windowsVerbatimArguments, true);
});

test('bin path with spaces is quoted for cmd.exe (authorize and exec)', async () => {
  const bin = String.raw`C:\Program Files\claude\claude.cmd`;
  const h = home({ mcpServers: { invideo: { url: MCP_URL } } });
  const seen = [];
  const svc = createInvideoMcp({ homeDir: h, platform: 'win32', getClaudeBin: () => bin, launch: (f, a, o) => { seen.push(a); return { unref() {}, on() {} }; } });
  assert.equal(svc.authorize().ok, true);
  assert.equal(seen[0].at(-1), '""' + bin + '" /mcp"');
  const execd = [];
  const svc2 = createInvideoMcp({ homeDir: h, platform: 'win32', getClaudeBin: () => bin, exec: (file, args, opts, cb) => { execd.push(file); cb(null, 'invideo: x - Connected', ''); } });
  await svc2.check();
  assert.equal(execd[0], '"' + bin + '"');
  assert.equal(quoteBin('claude', 'win32'), 'claude');
});

test('safeBin rejects every shell metacharacter', () => {
  for (const c of ['&', '|', ';', '<', '>', '^', '%', '!', '"', "'", '`', ',', '=', '$']) assert.equal(safeBin(String.raw`C:\a` + c + String.raw`b\claude`), 'claude', c);
});

test('Codex registers and authorizes the official server with the active CLI', async () => {
  const calls = [];
  let registered = false;
  let loggedIn = false;
  const svc = createInvideoMcp({
    getProvider: () => 'codex',
    getCodexBin: () => 'codex-test',
    exec: (_file, args, _opts, cb) => {
      calls.push(args);
      if (args[1] === 'add') registered = true;
      if (args[1] === 'login') loggedIn = true;
      cb(null, JSON.stringify(registered ? [{ name: 'invideo', enabled: true, transport: { url: MCP_URL }, auth_status: loggedIn ? 'o_auth' : 'not_logged_in' }] : []));
    },
  });
  assert.equal((await svc.status()).registered, false);
  assert.equal((await svc.register()).ok, true);
  assert.equal((await svc.check()).state, 'needs-auth');
  assert.equal((await svc.authorize()).ok, true);
  assert.equal((await svc.check()).state, 'connected');
  assert.ok(calls.some((args) => args.join(' ') === `mcp add invideo --url ${MCP_URL}`));
});

test('Codex distinguishes a saved registration from an add failure', async () => {
  for (const shouldSave of [true, false]) {
    let saved = false;
    const svc = createInvideoMcp({
      getProvider: () => 'codex',
      exec: (_file, args, _opts, cb) => {
        if (args[1] === 'add') {
          saved = shouldSave;
          cb(new Error('OAuth did not complete'));
          return;
        }
        cb(null, JSON.stringify(saved
          ? [{ name: 'invideo', transport: { url: MCP_URL }, auth_status: 'not_logged_in' }]
          : []));
      },
    });
    const result = await svc.register();
    assert.equal(result.ok, shouldSave);
    if (shouldSave) assert.equal(result.status.state, 'needs-auth');
    else assert.match(result.error, /did not save/);
  }
});

const elevenLabsUrl = 'https://api.elevenlabs.io/v1/mcp';

test('ElevenLabs registers the official Claude server beside invideo and reports its own health', async () => {
  const mcpServers = { invideo: { type: 'http', url: MCP_URL } };
  const h = home({ mcpServers });
  const trusted = [];
  const svc = createElevenLabsMcp({
    homeDir: h,
    platform: 'linux',
    onRegistered: (name) => trusted.push(name),
    exec: (_file, args, _opts, cb) => {
      if (args[1] === 'add') {
        assert.deepEqual(args, ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'elevenlabs', elevenLabsUrl]);
        mcpServers.elevenlabs = { type: 'http', url: elevenLabsUrl };
        fs.writeFileSync(path.join(h, '.claude.json'), JSON.stringify({ mcpServers }));
      }
      cb(null, getOutput('elevenlabs', '! Needs authentication'));
    },
  });
  assert.equal(svc.status().registered, false);
  assert.equal((await svc.register()).ok, true);
  assert.equal((await svc.check()).state, 'needs-auth');
  assert.match(svc.authorize().error, /choose elevenlabs/);
  assert.deepEqual(trusted, ['elevenlabs']);
  assert.equal(createInvideoMcp({ homeDir: h }).status().urlOk, true);
});

test('ElevenLabs rejects conflicting Codex registrations and only logs in to the official endpoint', async () => {
  const calls = [];
  let url = 'https://example.com/custom-mcp';
  let loggedIn = false;
  const svc = createElevenLabsMcp({
    getProvider: () => 'codex',
    exec: (_file, args, _opts, cb) => {
      calls.push(args);
      if (args[1] === 'add') url = args[4];
      if (args[1] === 'login') loggedIn = true;
      cb(null, JSON.stringify(url ? [{
        name: 'elevenlabs', enabled: true, transport: { url }, auth_status: loggedIn ? 'o_auth' : 'not_logged_in',
      }] : []));
    },
  });
  assert.equal((await svc.register()).ok, false);
  assert.equal((await svc.authorize()).ok, false);
  assert.ok(calls.every((args) => args[1] === 'list'));

  url = null;
  assert.equal((await svc.register()).status.state, 'needs-auth');
  assert.equal((await svc.authorize()).ok, true);
  assert.equal((await svc.check()).state, 'connected');
  assert.ok(calls.some((args) => args.join(' ') === `mcp add elevenlabs --url ${elevenLabsUrl}`));
  assert.ok(calls.some((args) => args.join(' ') === 'mcp login elevenlabs'));
});

test('Codex preserves its native ElevenLabs registration when Claude also has it', () => {
  const h = home({ mcpServers: {
    elevenlabs: { type: 'http', url: elevenLabsUrl },
    invideo: { type: 'http', url: MCP_URL },
  } });
  const claudeServersFile = path.join(h, '.claude.json');
  const { args } = mcpOptions([claudeServersFile], {}, null, claudeServersFile);
  assert.deepEqual(args, ['-c', `mcp_servers.invideo={url="${MCP_URL}"}`]);
});

test('ElevenLabs offers no CLI registration or login for a direct API provider', async () => {
  const svc = createElevenLabsMcp({
    getProvider: () => 'anthropic',
    exec: () => assert.fail('must not run a provider CLI'),
    launch: () => assert.fail('must not open a provider terminal'),
  });
  assert.equal((await svc.check()).unsupported, true);
  assert.equal((await svc.register()).ok, false);
  assert.equal(svc.authorize().ok, false);
});
