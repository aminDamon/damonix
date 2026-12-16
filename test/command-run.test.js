const test = require('node:test');
const assert = require('node:assert');
const { extractCommand, CommandTracker } = require('../src/main/command-run');
const { makeBashTool } = require('../src/main/anthropic-tools/bash-tool');

test('extractCommand only accepts shell tool_use blocks', () => {
  assert.strictEqual(extractCommand({ type: 'tool_use', name: 'Edit', id: 'a', input: { command: 'x' } }), null);
  assert.strictEqual(extractCommand({ type: 'tool_use', name: 'Bash', id: 'a', input: {} }), null);
  const c = extractCommand({ type: 'tool_use', name: 'Bash', id: 'a', input: { command: 'npm test', description: 'run' } });
  assert.strictEqual(c.command, 'npm test');
});

test('a shell command can be stopped without stopping another running command', { timeout: 10000 }, async () => {
  const commands = new Map();
  const shell = makeBashTool(process.cwd(), commands);
  const stopped = shell.Bash({ command: 'node -e "setInterval(() => {}, 1000)"' }, 'stop');
  const other = shell.Bash({ command: 'node -e "console.log(123)"' }, 'keep');
  assert.equal(await commands.get('stop')(), true);
  assert.deepEqual(await stopped, { ok: false, text: 'Cancelled by the user.' });
  assert.deepEqual(await other, { ok: true, text: '123\n' });
  assert.equal(commands.size, 0);
});

test('tracker: running -> done/failed with output, clearTask', () => {
  const ev = [];
  const t = new CommandTracker((e) => ev.push(e));
  const ctx = { sessionId: 's', taskId: 't', agent: 'coding' };
  t.add(ctx, extractCommand({ type: 'tool_use', name: 'Bash', id: '1', input: { command: 'ls' } }));
  t.add(ctx, extractCommand({ type: 'tool_use', name: 'Bash', id: '2', input: { command: 'bad' } }));
  t.resolve([{ toolUseId: '1', isError: false, text: 'ok' }, { toolUseId: '2', isError: true, text: 'boom' }]);
  assert.deepStrictEqual(ev.map((e) => e.status), ['running', 'running', 'done', 'failed']);
  assert.strictEqual(ev[2].output, 'ok');
  t.clearTask('s', 't');
  assert.strictEqual(t.cmds.size, 0);
});
