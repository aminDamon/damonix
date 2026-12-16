const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const claudeRt = require('../src/main/providers/claude-runtime');
const codexRt = require('../src/main/providers/codex-runtime');
const { AgentManager } = require('../src/main/agent-manager');
const { getProfile } = require('../src/main/agent-profiles');
const { extractFileChange, extractToolResults } = require('../src/main/file-change');
const { extractCommand } = require('../src/main/command-run');

const fx = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const run = (name) => { const p = codexRt.createParser(); return { p, events: fx(name).flatMap((o) => p.feed(o)) }; };

test('claude runtime: args for typical profiles', () => {
  const args = claudeRt.buildArgs(getProfile('reviewer'), {});
  assert.deepEqual(args.slice(0, 7), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions']);
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(args[args.indexOf('--tools') + 1], '"Read,Grep,Glob"');
  assert.ok(args.includes('--disable-slash-commands'));
  assert.ok(!args.includes('--chrome'));
  assert.ok(!claudeRt.buildArgs(getProfile('testing'), {}).includes('--chrome')); // testing drives the browser through Playwright MCP
  assert.ok(claudeRt.buildArgs({ ...getProfile('testing'), chrome: true }, {}).includes('--chrome'));
  assert.equal(claudeRt.needsMcpWait(getProfile('reviewer')), false);
  assert.equal(claudeRt.needsMcpWait(getProfile('coding')), true);
});

test('claude runtime: normalises result, init and control lines', () => {
  const r = claudeRt.parseLine({ type: 'result', result: 'hi', usage: { input_tokens: 3, cache_read_input_tokens: 5, output_tokens: 2 }, num_turns: 2, total_cost_usd: 0.5 });
  assert.deepEqual(r.usage, { input: 3, cacheWrite: 0, cacheRead: 5, output: 2, turns: 2, costUsd: 0.5 });
  assert.equal(r.text, 'hi');
  assert.equal(claudeRt.parseLine({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'a', status: 'connected' }] }).servers.length, 1);
  assert.equal(claudeRt.parseLine({ type: 'control_response', response: { request_id: 'x', response: { mcpServers: [] } } }).requestId, 'x');
  assert.equal(claudeRt.parseLine({ type: 'assistant', message: {} }).kind, 'trace');
  assert.equal(claudeRt.parseLine({ type: 'stream_event' }), null);
});

test('codex runtime (fixture): thread id, final text, usage split, estimated cost', () => {
  const { p, events } = run('codex-exec.jsonl');
  assert.equal(p.state.threadId, '0199a213-81c0-7800-8aa1-bbab2a035a53');
  const res = events.filter((e) => e.kind === 'result');
  assert.equal(res.length, 1);
  assert.equal(res[0].text, 'Done: created src/new.js');
  assert.deepEqual(res[0].usage, { input: 200, cacheWrite: 0, cacheRead: 1000, output: 80, turns: 1, costUsd: 0.0013 });
});

test('codex runtime (fixture): commands and file edits become Claude-shaped traces the trackers understand', () => {
  const { events } = run('codex-exec.jsonl');
  const blocks = events.filter((e) => e.kind === 'trace' && e.obj.type === 'assistant').flatMap((e) => e.obj.message.content);
  const cmds = blocks.map(extractCommand).filter(Boolean);
  assert.deepEqual(cmds.map((c) => c.command), ['ls src', 'false']);
  const results = events.filter((e) => e.kind === 'trace' && e.obj.type === 'user').flatMap((e) => extractToolResults(e.obj));
  assert.equal(results.find((r) => r.toolUseId === 'item_1').isError, false);
  assert.equal(results.find((r) => r.toolUseId === 'item_2').isError, true);
  const changes = blocks.map((b) => extractFileChange(b, 'C:/proj')).filter(Boolean);
  assert.deepEqual(changes.map((c) => [c.path, c.kind]), [['src/new.js', 'create'], ['src/index.js', 'modify']]); // delete is skipped
});

test('codex runtime (fixture): failed turn becomes an error result', () => {
  const { events } = run('codex-exec-failed.jsonl');
  const res = events.find((e) => e.kind === 'result');
  assert.equal(res.isError, true);
  assert.equal(res.text, 'stream disconnected');
});

test('Codex resume separates this turn from verified thread totals, including cached input', () => {
  const parser = codexRt.createParser();
  const previous = { input_tokens: 25000, cached_input_tokens: 5000, output_tokens: 250 };
  const current = { input_tokens: 27500, cached_input_tokens: 6500, output_tokens: 350 };
  const turn = { input_tokens: 2500, cached_input_tokens: 1500, output_tokens: 100 };
  const usage = (reported, before, after) =>
    parser.feed({ type: 'turn.completed', usage: reported }, before, after)[0].usage;
  const expected = usage(turn);
  assert.equal(expected.input, 1000);
  assert.deepEqual(usage(current, previous, current), expected);
  assert.deepEqual(usage(turn, previous, current), expected); // CLI already emitted a delta
  assert.deepEqual(usage(turn, previous, turn), expected); // counter reset
  assert.deepEqual(usage(turn, previous, undefined), expected); // rollout unavailable
});

test('Codex context reads the model and latest request, independently of cumulative token usage', (t) => {
  const { readCodexContext } = require('../src/main/providers/codex-context');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-codex-context-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const now = new Date();
  const stamp = now.getTime().toString(16).padStart(12, '0');
  const id = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-000000000000`;
  const dir = path.join(home, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  const rollout = path.join(dir, `rollout-test-${id}.jsonl`);
  fs.writeFileSync(rollout, [
    { type: 'turn_context', payload: { model: 'gpt-6.2-sol' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 236547 }, last_token_usage: { total_tokens: 33892 }, model_context_window: 475000 } } },
  ].map(JSON.stringify).join('\n'));
  assert.deepEqual(readCodexContext(id, home), { context: 33892, window: 475000, model: 'gpt-6.2-sol' });
  const timestamp = now.toISOString();
  const totalUsage = { input_tokens: 230000, output_tokens: 6900 };
  const append = (...rows) => fs.appendFileSync(rollout, '\n' + rows.map(JSON.stringify).join('\n'));
  append(
    { type: 'event_msg', payload: { type: 'task_started' } },
    { type: 'compacted', timestamp, payload: {} },
    { type: 'turn_context', payload: { model: 'gpt-6.2-sol' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 6100 }, total_token_usage: totalUsage, model_context_window: 475000 } } },
  );
  assert.deepEqual(readCodexContext(id, home), { context: 6100, window: 475000, model: 'gpt-6.2-sol', compactedAt: timestamp, totalUsage });
  append({ type: 'event_msg', payload: { type: 'task_started' } }, { type: 'turn_context', payload: { model: 'another-model' } });
  assert.deepEqual(readCodexContext(id, home), { context: 6100, window: 475000, model: 'another-model', totalUsage });
  const manager = new AgentManager({ getProvider: () => 'codex' });
  const session = manager._newSession('s', process.cwd());
  manager.sessions.get('s').main.agents.coding = { runtime: 'codex', alive: true, ctxTokens: 33892, contextWindow: 475000 };
  assert.equal(Math.round(manager.getContextEstimate('s', 'coding')), 7);
  assert.equal(manager.maybeResetForNewTask('s', 'coding'), false);
  const args = codexRt.buildArgs({ ...getProfile('coding'), codexCompactTokens: 75000 }, 'coding', id);
  assert.ok(args.includes('model_auto_compact_token_limit=75000'));
});

test('Codex tracker compares against the pre-turn copy, including existing local edits', (t) => {
  const { captureCodexFileDiff } = require('../src/main/providers/codex-file-diff');
  const { FileChangeTracker } = require('../src/main/file-change');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-codex-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  const file = path.join(dir, 'sample.txt');
  git('init');
  fs.writeFileSync(file, 'original\n');
  git('add', 'sample.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial');
  fs.writeFileSync(file, 'original\nexisting local line\n');
  const diff = captureCodexFileDiff(dir);
  fs.writeFileSync(file, 'replacement\nexisting local line\nextra line\n');
  const parser = codexRt.createParser();
  parser.state.fileDiff = true;
  const changes = [];
  const tracker = new FileChangeTracker((change) => changes.push(change));
  const context = { sessionId: 's', taskId: 't', agent: 'coding' };
  const feed = (kind) => parser.feed({ type: 'item.completed', item: { id: kind, type: 'file_change', status: 'completed', changes: [{ path: file, kind }] } }).forEach(({ obj }) => {
    if (obj.type === 'assistant') tracker.add(context, extractFileChange(obj.message.content[0], dir, diff));
    else tracker.resolve(extractToolResults(obj), 'coding');
  });
  feed('update');
  const updated = changes.at(-1);
  assert.deepEqual([updated.additions, updated.deletions, updated.status], [2, 1, 'done']);
  assert.doesNotMatch(updated.diff, /^\+existing local line/m);
  const reported = { type: 'tool_use', id: 'reported', name: 'Edit', input: { file_path: file, codexFileKind: 'reported' } };
  assert.equal(extractFileChange(reported, dir, diff), null);
  fs.appendFileSync(file, 'reported-only line\n');
  assert.equal(extractFileChange(reported, dir, diff).additions, 1);
  fs.unlinkSync(file);
  feed('delete');
  assert.equal(changes.at(-1).kind, 'delete');
  assert.equal(changes.at(-1).deletions, 5);
});

test('codex runtime: args map effort and sandbox, resume uses the thread id, no MCP/Chrome flags', () => {
  const first = codexRt.buildArgs(getProfile('reviewer'), 'reviewer', null);
  assert.deepEqual(first.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.ok(first.includes('sandbox_mode=read-only'));
  assert.ok(first.includes('model_reasoning_effort=medium'));
  assert.equal(first[first.length - 1], '-');
  assert.ok(!first.includes('--chrome') && !first.some((a) => /mcp/i.test(a)));
  const resumed = codexRt.buildArgs(getProfile('coding'), 'coding', 'thread-1');
  assert.deepEqual(resumed.slice(0, 3), ['exec', 'resume', 'thread-1']);
  assert.ok(resumed.includes('sandbox_mode=workspace-write'));
  assert.ok(resumed.includes('model_reasoning_effort=medium')); // coding's profile effort (token saving) applies on Codex too
  assert.ok(!codexRt.buildArgs({ ...getProfile('coding'), effort: null }, 'coding', 'thread-1').some((a) => a.startsWith('model_reasoning_effort')));
});

test('codex runtime: CLAUDE.md fallback, lean agents load no project doc, writers get network, tool-limit note', () => {
  const coding = codexRt.buildArgs(getProfile('coding'), 'coding', null);
  assert.ok(coding.includes("project_doc_fallback_filenames=['CLAUDE.md']"));
  assert.ok(coding.includes('sandbox_workspace_write.network_access=true')); // writers can install/build/render
  assert.ok(!codexRt.buildArgs(getProfile('reviewer'), 'reviewer', null).some((a) => a.startsWith('sandbox_workspace_write')));
  assert.ok(codexRt.buildArgs(getProfile('seo'), 'seo', null).includes('project_doc_max_bytes=0'));
  const gh = codexRt.buildArgs(getProfile('github'), 'github', null);
  assert.ok(gh.includes('sandbox_workspace_write.network_access=true'));
  assert.equal(codexRt.toolLimitNote(getProfile('coding')), ''); // unrestricted tools -> no note
  assert.match(codexRt.toolLimitNote(getProfile('reviewer')), /do NOT create or modify files/);
  assert.match(codexRt.toolLimitNote(getProfile('marketing')), /read-only inspection/);
  // Founder director: only his own process is read-only; he must never call the session read-only.
  const director = codexRt.toolLimitNote({ tools: ['Read', 'Grep', 'Glob'], founder: true });
  assert.match(director, /NOT a read-only session/);
  assert.doesNotMatch(director, /do NOT create or modify files/);
  // ...and the note goes in at developer level, replacing Codex's "sandbox is read-only" block (which outranks user text).
  const dArgs = codexRt.buildArgs({ tools: ['Read', 'Grep', 'Glob'], founder: true }, 'aminDamon', null);
  assert.ok(dArgs.includes('sandbox_mode=read-only'));
  assert.ok(dArgs.includes('include_permissions_instructions=false'));
  assert.ok(dArgs.some((a) => a.startsWith('developer_instructions="') && a.includes('NOT a read-only session')));
  assert.ok(!codexRt.buildArgs(getProfile('coding'), 'coding', null).includes('include_permissions_instructions=false'));
});

test('manager selects Codex for coding, testing and analysis', () => {
  const m = new AgentManager({ getProvider: () => 'codex' });
  m._newSession('s', 'C:/proj');
  assert.equal(m._spawn('testing', process.cwd(), 's').runtime, 'codex');
  assert.equal(m._spawn('analyze', process.cwd(), 's').runtime, 'codex');
  const st = m._spawn('coding', process.cwd(), 's', null);
  assert.equal(st.runtime, 'codex');
  assert.equal(typeof st.startTurn, 'function');
  assert.equal(st.needsMcp, false);
  assert.equal(new AgentManager().getProvider(), 'claude');
});

test('codex agent: a turn runs the codex binary and the next turn resumes the thread', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakecodex-'));
  const log = path.join(dir, 'args.log');
  const script = path.join(dir, 'fake.js');
  fs.writeFileSync(script, [
    "const fs = require('fs');",
    `fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n');`,
    "let inp = '';",
    "process.stdin.on('data', (d) => { inp += d; }).on('end', () => {",
    "  const out = (o) => console.log(JSON.stringify(o));",
    "  out({ type: 'thread.started', thread_id: 'T1' });",
    "  out({ type: 'turn.started' });",
    "  out({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'echo:' + inp.trim().slice(-5) } });",
    "  out({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 } });",
    '});',
  ].join('\n'));
  const saved = new Map();
  const m = new AgentManager({
    codexBin: script,
    getProvider: () => 'codex',
    getResumeId: (_sid, key) => saved.get(key),
    persistResumeId: (_sid, key, thread) => saved.set(key, thread),
    forgetResumeId: (_sid, key) => saved.delete(key),
  });
  m._newSession('s', dir);
  const usage = [];
  m.on('usage', (u) => usage.push(u));
  const r1 = await m.sendToAgent('s', 'reviewer', 'hello');
  assert.match(r1, /^echo:/);
  await m.sendToAgent('s', 'reviewer', 'again');
  m.killSession('s');
  m._newSession('s', dir);
  await m.sendToAgent('s', 'reviewer', 'again');
  m.resetAgent('s', 'reviewer');
  await m.sendToAgent('s', 'reviewer', 'hello');
  await m.sendToAgent('s', 'testing', 'hello');
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(calls[0].startsWith('exec --json'));
  assert.ok(calls[1].startsWith('exec resume T1 --json'));
  assert.ok(calls[2].startsWith('exec resume T1 --json'));
  assert.ok(calls[3].startsWith('exec --json'));
  for (const call of calls.slice(0, 4)) assert.ok(call.includes('model_auto_compact_token_limit=120000'));
  assert.ok(calls[4].includes('model_auto_compact_token_limit=75000'));
  assert.match(calls[4], /mcp_servers\.damon_playwright=/);
  assert.equal(usage.length, 5);
  assert.equal(usage[0].input, 10);
  m.stopAll();
});

test('codex agent: after a full restart, a CLI that reports thread totals is metered per turn', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakecodex-totals-'));
  const savedHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  t.after(() => {
    if (savedHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const now = new Date();
  const stamp = now.getTime().toString(16).padStart(12, '0');
  const id = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-000000000000`;
  const sessions = path.join(dir, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  fs.mkdirSync(sessions, { recursive: true });
  const rollout = path.join(sessions, `rollout-test-${id}.jsonl`);
  const script = path.join(dir, 'fake.js');
  // Each turn adds 1000 input (400 cached) and 50 output; stdout and the rollout both carry the thread totals.
  fs.writeFileSync(script, [
    "const fs = require('fs');",
    `const file = ${JSON.stringify(rollout)};`,
    "const n = (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\"token_count\"').length - 1 : 0) + 1;",
    'const total = { input_tokens: 1000 * n, cached_input_tokens: 400 * n, output_tokens: 50 * n };',
    "process.stdin.resume().on('end', () => {",
    "  const row = (payload) => JSON.stringify({ type: 'event_msg', payload }) + '\\n';",
    "  fs.appendFileSync(file, row({ type: 'task_started' }) + row({ type: 'token_count', info: { total_token_usage: total, last_token_usage: { total_tokens: 1050 } } }));",
    '  const out = (o) => console.log(JSON.stringify(o));',
    `  out({ type: 'thread.started', thread_id: ${JSON.stringify(id)} });`,
    "  out({ type: 'turn.completed', usage: total });",
    '});',
  ].join('\n'));
  const saved = new Map();
  const usage = [];
  const appRun = async (turns) => {
    const m = new AgentManager({
      codexBin: script,
      getProvider: () => 'codex',
      getResumeId: (_sid, key) => saved.get(key),
      persistResumeId: (_sid, key, thread) => saved.set(key, thread),
    });
    m._newSession('s', dir);
    m.on('usage', (u) => usage.push(u));
    for (let i = 0; i < turns; i++) await m.sendToAgent('s', 'reviewer', 'go');
    m.stopAll();
  };
  await appRun(1);
  await appRun(2); // new manager: only the persisted thread id and the rollout survive
  assert.deepEqual(usage.map((u) => [u.input, u.cacheRead, u.output]), [[600, 400, 50], [600, 400, 50], [600, 400, 50]]);
});

test('playwright MCP: only testing gets it, as an extra --mcp-config next to --strict-mcp-config', () => {
  const { AGENT_PROFILES } = require('../src/main/agent-profiles');
  for (const a of Object.keys(AGENT_PROFILES)) assert.equal(!!getProfile(a).playwrightMcp, a === 'testing', a);
  const args = claudeRt.buildArgs(getProfile('testing'), { playwrightConfig: () => 'C:/tmp/pw.json' });
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(args[args.indexOf('--mcp-config') + 1], '"C:/tmp/pw.json"');
  assert.ok(!claudeRt.buildArgs(getProfile('coding'), { playwrightConfig: () => 'C:/tmp/pw.json' }).includes('"C:/tmp/pw.json"'));
  assert.ok(!claudeRt.buildArgs(getProfile('testing'), { playwrightConfig: () => null }).includes('--mcp-config'));
  assert.equal(claudeRt.needsMcpWait({ mcp: 'none', chrome: false, playwrightMcp: true }), true);
});

test('playwright MCP: the user\'s own "playwright" server wins, otherwise headless npx over stdio; written under a distinct key', () => {
  const { PLAYWRIGHT_MCP_KEY, playwrightServer } = require('../src/main/agent-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-pw-'));
  const broken = path.join(dir, 'broken.json');
  const other = path.join(dir, 'other.json');
  const mine = path.join(dir, 'mine.json');
  fs.writeFileSync(broken, '{not json');
  fs.writeFileSync(other, JSON.stringify({ mcpServers: { fetch: { command: 'x' } } }));
  fs.writeFileSync(mine, JSON.stringify({ mcpServers: { playwright: { command: 'node', args: ['my-playwright.js', '--browser', 'firefox'] } } }));
  try {
    assert.deepEqual(playwrightServer([broken, other, mine], 'win32'), { command: 'node', args: ['my-playwright.js', '--browser', 'firefox'] });
    assert.deepEqual(playwrightServer([broken, other, path.join(dir, 'missing.json')], 'linux'), { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless'] });
    assert.deepEqual(playwrightServer([], 'win32'), { command: 'cmd', args: ['/c', 'npx', '-y', '@playwright/mcp@latest', '--headless'] });
    assert.notEqual(PLAYWRIGHT_MCP_KEY, 'playwright');
    const m = new AgentManager();
    const f = m._playwrightConfigFile();
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers), [PLAYWRIGHT_MCP_KEY]);
    assert.equal(m._playwrightConfigFile(), f); // cached
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
