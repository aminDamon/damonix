const test = require('node:test');
const assert = require('node:assert');
const { getProfile } = require('../src/main/agent-profiles');
const { buildArgs } = require('../src/main/providers/claude-runtime');

test('marketing has no Bash (its env carries the email bridge token) and uses the email MCP instead', () => {
  const p = getProfile('marketing');
  assert.ok(Array.isArray(p.tools), 'marketing must keep a tool allowlist, never the CLI default set');
  assert.ok(!p.tools.includes('Bash'), 'Bash would let the agent read/exfiltrate DAMON_EMAIL_TOKEN');
  assert.equal(p.emailMcp, true);
  const args = buildArgs(p, { serversFile: () => null, emailConfig: () => 'C:/tmp/email.json' });
  assert.ok(args.includes('"C:/tmp/email.json"'));
  assert.ok(!args.join(' ').includes('Bash'));
});

test('video: loads MCP servers (invideo), keeps its explicit tool allowlist, no Chrome', () => {
  const p = getProfile('video');
  assert.strictEqual(p.mcp, 'servers');
  assert.deepStrictEqual(p.tools, ['Read', 'Write', 'Bash', 'Edit', 'Glob']);
  assert.strictEqual(p.chrome, false);
});

test('video: runs Opus 5.5 at high effort by default and the CLI gets both flags', () => {
  const p = getProfile('video');
  assert.strictEqual(p.model, 'claude-opus-5-5');
  assert.strictEqual(p.effort, 'high');
  const args = buildArgs(p, { serversFile: () => null });
  assert.strictEqual(args[args.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.strictEqual(args[args.indexOf('--effort') + 1], 'high');
  const { AUTO_PICK, MODEL_CATALOG } = require('../src/shared/constants');
  assert.deepStrictEqual(AUTO_PICK.claude.floor.video, ['claude-opus-5-5', 'claude-fable-5-2']);
  for (const id of ['claude-opus-5-5', 'claude-fable-5-2']) assert.ok(MODEL_CATALOG.claude.some((m) => m.id === id), id);
});

test('anthropic runtime: list prices for Opus 5.5 ($4/$20, cache read $0.20) and Fable 5.2 ($8/$40, cache read $0.20)', () => {
  const { cost } = require('../src/main/providers/anthropic-runtime');
  const u = (o) => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, ...o });
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(cost('claude-opus-5-5', u({ input: 1e6, output: 1e6 })), 24);
  near(cost('claude-opus-5-5', u({ cacheRead: 1e6 })), 0.2);
  near(cost('claude-fable-5-2', u({ input: 1e6, output: 1e6 })), 48);
  near(cost('claude-fable-5-2', u({ cacheRead: 1e6 })), 0.2);
  near(cost('claude-sonnet-5', u({ input: 1e6, output: 1e6, cacheRead: 1e6 })), 12.2); // default 10% cache read
});

test('video: scope is marketing/videos/ (kit + per-video folders), no Agent/PowerShell/MultiEdit, comment describes all three engines', () => {
  const p = getProfile('video');
  for (const t of ['Agent', 'PowerShell', 'MultiEdit']) assert.ok(!p.tools.includes(t), t);
  const src = require('node:fs').readFileSync(require.resolve('../src/main/agent-profiles'), 'utf8');
  const comment = src.slice(src.indexOf('// Video producer'), src.indexOf('  video:'));
  for (const w of ['invideo', 'Remotion', 'FFmpeg', 'marketing/videos/_kit', 'check:quality']) assert.ok(comment.includes(w), w);
  assert.doesNotMatch(comment, /Output only under marketing\/videos\/\./); // old wording: scope is not just the legacy output folder
  const { SYSTEM_PROMPTS } = require('../src/main/prompts');
  assert.match(SYSTEM_PROMPTS.video, /Write ONLY inside marketing\/videos\//);
  assert.match(SYSTEM_PROMPTS.video, /Never write outside marketing\/videos\//);
});

test('only marketing gets the email MCP config', () => {
  for (const a of ['coding', 'blog', 'seo', 'github', 'analyze']) assert.ok(!getProfile(a).emailMcp, a);
  const args = buildArgs(getProfile('blog'), { serversFile: () => null, emailConfig: () => 'X' });
  assert.ok(!args.includes('"X"'));
});

test('only video has the stock media MCP, and its config is attached only when a file is offered', () => {
  const { buildArgs } = require('../src/main/providers/claude-runtime');
  assert.equal(getProfile('video').mediaMcp, true);
  for (const a of ['coding', 'blog', 'seo', 'marketing', 'testing']) assert.ok(!getProfile(a).mediaMcp, a);
  assert.ok(buildArgs(getProfile('video'), { mediaConfig: () => 'C:/tmp/media.json' }).includes('"C:/tmp/media.json"'));
  assert.ok(!buildArgs(getProfile('video'), { mediaConfig: () => null }).includes('--mcp-config'));
});

test('seo and marketing have umamiMcp: true', () => {
  assert.equal(getProfile('seo').umamiMcp, true);
  assert.equal(getProfile('marketing').umamiMcp, true);
  for (const a of ['coding', 'blog', 'github', 'analyze', 'testing']) assert.ok(!getProfile(a).umamiMcp, a);
});

test('Umami MCP config is injected when credentials exist, skipped (no file) when they do not', () => {
  const withUmami = buildArgs(getProfile('seo'), { serversFile: () => null, umamiConfig: () => 'C:/tmp/umami.json' });
  assert.ok(withUmami.includes('"C:/tmp/umami.json"'));
  const withoutUmami = buildArgs(getProfile('seo'), { serversFile: () => null, umamiConfig: () => null });
  assert.ok(!withoutUmami.join(' ').includes('umami.json'));
  // coding never asks for it regardless of what the helper would return
  const codingArgs = buildArgs(getProfile('coding'), { serversFile: () => null, umamiConfig: () => 'C:/tmp/umami.json' });
  assert.ok(!codingArgs.join(' ').includes('umami.json'));
});

test('coding, testing, security, github: explicit tool allowlists without Agent to prevent hidden subagent spawning', () => {
  for (const agent of ['coding', 'testing', 'security', 'github']) {
    const p = getProfile(agent);
    assert.ok(Array.isArray(p.tools), `${agent} must have explicit tools array`);
    assert.ok(!p.tools.includes('Agent'), `${agent} must not have Agent tool (prevents hidden subagent spawning)`);
    // Each should have the tools they need for their job
    if (agent === 'github') {
      assert.ok(p.tools.includes('Edit'), `${agent} needs Edit for conflict resolution`);
      assert.ok(p.tools.includes('Bash') || p.tools.includes('PowerShell'), `${agent} needs shell for git/gh`);
    } else {
      assert.ok(p.tools.includes('Read'), `${agent} needs Read`);
      assert.ok(p.tools.includes('Write') || p.tools.includes('Edit'), `${agent} needs file writers`);
    }
  }
});

test('token saving: coding does not load every MCP server, and the heavy agents have an explicit effort', () => {
  assert.notEqual(getProfile('coding').mcp, 'all', 'coding is the most-used agent: connector schemas would be paid on every turn');
  for (const agent of ['coding', 'testing', 'security']) assert.ok(getProfile(agent).effort, `${agent} needs an explicit effort`);
});

test('hygiene: output caps are defaults (user env wins) and the settings file wires the Read guard hook', () => {
  const rt = require('../src/main/providers/claude-runtime');
  assert.ok(Number(rt.HYGIENE_ENV.BASH_MAX_OUTPUT_LENGTH) < 30000);
  assert.ok(Number(rt.HYGIENE_ENV.MAX_MCP_OUTPUT_TOKENS) < 25000);
  const f = rt.hygieneSettingsFile();
  assert.ok(f, 'settings file is generated');
  const s = JSON.parse(require('fs').readFileSync(f, 'utf8'));
  assert.equal(s.hooks.PreToolUse[0].matcher, 'Read');
  const args = buildArgs(getProfile('coding'), { serversFile: () => null, settingsFile: () => f });
  assert.equal(args[args.indexOf('--settings') + 1], `"${f}"`);
  assert.ok(!buildArgs(getProfile('coding'), { serversFile: () => null }).includes('--settings'));
});

test('read guard: blocks only a full Read of a large text file', () => {
  const { verdict } = require('../src/main/read-guard-hook');
  const big = 200 * 1024;
  const read = (tool_input) => ({ tool_name: 'Read', tool_input });
  assert.match(verdict(read({ file_path: 'C:/p/big.js' }), big), /blocked/);
  assert.equal(verdict(read({ file_path: 'C:/p/big.js', limit: 200 }), big), null);
  assert.equal(verdict(read({ file_path: 'C:/p/small.js' }), 4096), null);
  assert.equal(verdict(read({ file_path: 'C:/p/shot.PNG' }), big), null);
  assert.equal(verdict({ tool_name: 'Grep', tool_input: { file_path: 'x' } }, big), null);
  assert.equal(verdict(read({ file_path: 'C:/p/big.js' }), big, 512), null);
});

test('read guard: the hook process exits 2 on a big file and 0 (fail open) otherwise', () => {
  const { spawnSync } = require('node:child_process');
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const hook = path.join(__dirname, '..', 'src', 'main', 'read-guard-hook.js');
  const bigFile = path.join(os.tmpdir(), `damon-read-guard-test-${process.pid}.txt`);
  fs.writeFileSync(bigFile, 'x'.repeat(100 * 1024));
  try {
    const run = (input) => spawnSync(process.execPath, [hook], { input, encoding: 'utf8' });
    const blocked = run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: bigFile } }));
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, /offset \+ limit/);
    assert.equal(run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: bigFile, limit: 100 } })).status, 0);
    assert.equal(run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: bigFile + '.missing' } })).status, 0);
    assert.equal(run('not json').status, 0);
  } finally { fs.unlinkSync(bigFile); }
});

test('figma on demand: only the listed agents can get it; a Figma process is non-strict with the other connectors denied', () => {
  for (const a of ['flow', 'coding', 'docs', 'analyze', 'testing', 'marketing']) assert.equal(getProfile(a).figma, 'on-demand', a);
  for (const a of ['aminDamon', 'asking', 'idea', 'seo', 'security', 'reviewer', 'github', 'blog', 'video']) assert.ok(!getProfile(a).figma, a);
  const off = buildArgs({ ...getProfile('flow'), figma: false }, { figmaDeny: () => ['mcp__x'] });
  assert.ok(off.includes('--strict-mcp-config'));
  assert.ok(!off.includes('--disallowedTools'));
  const on = buildArgs({ ...getProfile('flow'), figma: true }, { figmaDeny: () => ['mcp__claude_ai_Claude_Docs', 'mcp__vps'] });
  assert.ok(!on.includes('--strict-mcp-config'), 'the claude.ai Figma connector only loads without --strict-mcp-config');
  assert.equal(on[on.indexOf('--disallowedTools') + 1], '"mcp__claude_ai_Claude_Docs,mcp__vps"');
  const servers = buildArgs({ ...getProfile('coding'), figma: true }, { serversFile: () => 'C:/tmp/s.json', figmaDeny: () => [] });
  assert.ok(!servers.includes('"C:/tmp/s.json"'), 'non-strict: user servers load natively, the generated servers file would duplicate them');
  assert.ok(require('../src/main/providers/claude-runtime').needsMcpWait({ ...getProfile('flow'), figma: true }));
});

test('artifacts on: non-strict, "Artifact" added to the --tools allowlist, other connectors denied; off stays strict', () => {
  const employee = { model: null, tools: ['Read', 'Write'], mcp: 'none', chrome: false, figma: false };
  const off = buildArgs({ ...employee, artifacts: false }, { figmaDeny: () => ['mcp__x'] });
  assert.ok(off.includes('--strict-mcp-config'));
  assert.equal(off[off.indexOf('--tools') + 1], '"Read,Write"');
  const on = buildArgs({ ...employee, artifacts: true }, { figmaDeny: () => ['mcp__claude_ai_Figma'] });
  assert.ok(!on.includes('--strict-mcp-config'), 'claude-artifacts is skipped under --strict-mcp-config');
  assert.equal(on[on.indexOf('--tools') + 1], '"Read,Write,Artifact"', 'the CLI skips the server when a --tools list lacks Artifact');
  assert.equal(on[on.indexOf('--disallowedTools') + 1], '"mcp__claude_ai_Figma"');
  assert.ok(require('../src/main/providers/claude-runtime').needsMcpWait({ ...employee, artifacts: true }));
});

test('figma env override: DAMON_FIGMA_<AGENT>=1 always on, 0 never', () => {
  process.env.DAMON_FIGMA_FLOW = '1';
  try { assert.equal(getProfile('flow').figma, true); process.env.DAMON_FIGMA_FLOW = '0'; assert.equal(getProfile('flow').figma, false); }
  finally { delete process.env.DAMON_FIGMA_FLOW; }
});
