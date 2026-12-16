'use strict';
// The process-guard hook: an agent must never kill the app it runs in (seen: `taskkill //F //IM node.exe` in a mission).
const test = require('node:test');
const assert = require('node:assert');
const { verdict, namesKilled, pidsKilled, protectedPids } = require('../src/main/process-guard-hook');
const claudeRuntime = require('../src/main/providers/claude-runtime');
const fs = require('fs');

// A dev setup: terminal → npm → concurrently → (vite) + (cross-env → electron app → renderer, cmd → claude → bash → hook,
// and the agent's own dev server node 900 under its bash).
const T = new Map(Object.entries({
  10: [1, 'powershell.exe'], 20: [10, 'node.exe'], 30: [20, 'node.exe'], 40: [30, 'cmd.exe'], 41: [40, 'node.exe'], 42: [41, 'esbuild.exe'],
  50: [30, 'cmd.exe'], 60: [50, 'node.exe'], 70: [60, 'electron.exe'], 71: [70, 'electron.exe'], 80: [70, 'cmd.exe'], 81: [80, 'claude.exe'],
  82: [81, 'bash.exe'], 83: [82, 'node.exe'], 85: [70, 'cmd.exe'], 86: [85, 'claude.exe'], 900: [82, 'node.exe'], 901: [900, 'cargo.exe'],
  500: [1, 'node.exe'],
}).map(([k, [ppid, name]]) => [Number(k), { ppid, name }]));
const ENV = { DAMONIX_APP_PID: '70', DAMONIX_PROTECT_PORTS: '5173' };
const run = (command, tool = 'Bash') => verdict({ tool_name: tool, tool_input: { command } }, { env: ENV, table: () => T, selfPid: 83 });

test('killing by name is blocked for node/electron/claude/vite…, allowed for an unrelated build tool', () => {
  assert.match(run('taskkill //F //T //PID 10948 >/dev/null 2>&1; taskkill //F //IM node.exe >/dev/null 2>&1'), /by name \(node\)/);
  assert.match(run('Stop-Process -Name electron,claude -Force', 'PowerShell'), /electron, claude/);
  assert.match(run('Get-Process node | Stop-Process -Force', 'PowerShell'), /node/);
  assert.match(run('pkill -f "vite --port"'), /by name/);
  assert.match(run('killall node'), /by name/);
  assert.match(run('taskkill /F /FI "IMAGENAME eq node.exe"'), /by name/);
  assert.match(run("wmic process where name='node.exe' delete"), /by name/);
  assert.match(run('taskkill /F /IM *'), /by name/);
  assert.strictEqual(run('taskkill //F //IM cargo.exe'), null);
  assert.deepStrictEqual(namesKilled('taskkill /F /IM chrome-headless-shell.exe'), ['chrome-headless-shell']);
});

test('killing by PID: the app, its processes, agents, this agent and the dev launcher are protected; own servers are not', () => {
  const prot = protectedPids(T, { appPid: 70, selfPid: 83 });
  for (const pid of [70, 71, 80, 81, 85, 86, 82, 60, 50, 30, 20, 40, 41, 42]) assert.ok(prot.has(pid), `protected ${pid}`);
  for (const pid of [900, 901, 500]) assert.ok(!prot.has(pid), `not protected ${pid}`);
  assert.match(run('taskkill //PID 70 //F'), /PID 70 \(electron\.exe\)/);
  assert.match(run('Stop-Process -Id 41 -Force', 'PowerShell'), /PID 41/, 'vite');
  assert.match(run('taskkill /PID 86 /F'), /PID 86/, 'another agent');
  assert.match(run('kill -9 30'), /PID 30/);
  assert.strictEqual(run('taskkill //PID 900 //T //F'), null, 'the agent\'s own dev server and its tree');
  assert.strictEqual(run('taskkill /PID 500 /F'), null, 'an unrelated node process');
  // /T on a process whose tree holds a protected one.
  const T2 = new Map(T); T2.set(600, { ppid: 1, name: 'node.exe' }); T2.set(20, { ppid: 600, name: 'node.exe' });
  assert.match(verdict({ tool_name: 'Bash', tool_input: { command: 'taskkill /PID 600 /T /F' } }, { env: ENV, table: () => T2, selfPid: 83 }), /PID 600/);
  assert.deepStrictEqual(pidsKilled('taskkill /PID 1 /PID 2 /T; Stop-Process -Id 3,4').map((x) => x.pid), [1, 2, 3, 4]);
});

test('the app\'s dev port is protected; other ports, other tools and non-shell tools pass; no app PID → by-name rules only', () => {
  assert.match(run('Get-NetTCPConnection -LocalPort 5173 | % { Stop-Process -Id $_.OwningProcess }', 'PowerShell'), /port 5173/);
  assert.match(run('for /f "tokens=5" %a in (\'netstat -ano ^| findstr :5173\') do taskkill /PID %a /F'), /port 5173/);
  assert.strictEqual(run('$c = Get-NetTCPConnection -LocalPort 5179 -State Listen; Stop-Process -Id $c.OwningProcess -Force', 'PowerShell'), null);
  assert.strictEqual(run('npm run build && cargo test'), null);
  assert.strictEqual(verdict({ tool_name: 'Read', tool_input: { file_path: 'x' } }, { env: ENV }), null);
  assert.strictEqual(verdict({ tool_name: 'Bash', tool_input: { command: 'taskkill /PID 70 /F' } }, { env: {}, table: () => { throw new Error('not called'); } }), null);
});

test('claude-runtime attaches the process guard to every agent (also without the shell-write guard)', () => {
  const f = claudeRuntime.hygieneSettingsFile({ shellGuard: false });
  const hooks = JSON.parse(fs.readFileSync(f, 'utf8')).hooks.PreToolUse;
  assert.ok(hooks.some((h) => h.matcher === 'Bash|PowerShell' && /damonix-process-guard\.js/.test(h.hooks[0].command)));
  assert.ok(hooks.some((h) => h.matcher === 'Read'));
});
