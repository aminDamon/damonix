const test = require('node:test');
const assert = require('node:assert');
const { createResourceMonitor, parseWindows, parsePosix, parseCpuTime, collectTree, HISTORY_SIZE } = require('../src/main/resource-monitor');

const MB = 1024 * 1024;
const table = (rows) => new Map(rows.map(([pid, ppid, mem, cpuSec]) => [pid, { pid, ppid, mem, cpuSec }]));

function makeMonitor(over = {}) {
  let clock = 1000000;
  const sent = [];
  const q = { calls: 0, tables: [] };
  const mon = createResourceMonitor({
    app: { getAppMetrics: () => [{ pid: 1, type: 'Browser', cpu: { percentCPUUsage: 3.04 }, memory: { workingSetSize: 100 * 1024 } }, { pid: 2, type: 'Tab', cpu: { percentCPUUsage: 2 }, memory: { workingSetSize: 50 * 1024 } }] },
    manager: { listProcesses: () => [{ sessionId: 's1', agent: 'coding', taskId: null, pid: 10, runtime: 'claude' }] },
    tokenWatcher: { getStats: (id) => ({ totalTokens: 5, totalCostUsd: 0, hasRealUsage: false, percentOfBudget: 1, budgetLimit: 100, warningLevel: 'none', perAgentTokens: {}, perAgent: { coding: 5 } }) },
    getSessionIds: () => ['s1'],
    send: (c, p) => sent.push([c, p]),
    intervalMs: 5,
    query: async () => { q.calls++; return q.tables.shift() || table([]); },
    now: () => clock,
    ...over,
  });
  return { mon, sent, q, advance: (ms) => { clock += ms; } };
}

test('parsers: windows csv, posix ps, cpu time', () => {
  const w = parseWindows('10,4,2048,20000000\r\nbad line\r\n11,10,1024,10000000\r\n');
  assert.strictEqual(w.size, 2);
  assert.deepStrictEqual(w.get(10), { pid: 10, ppid: 4, mem: 2048, cpuSec: 2 });
  const p = parsePosix('  10   1  2048 00:00:02\n 11 10 1024 1-00:01:00.5\n');
  assert.strictEqual(p.get(10).mem, 2048 * 1024);
  assert.strictEqual(p.get(11).cpuSec, 86400 + 60.5);
  assert.strictEqual(parseCpuTime('01:02:03'), 3723);
  assert.strictEqual(parseCpuTime('nonsense'), 0);
});

test('collectTree: root plus descendants, cycle-safe, ignores unrelated', () => {
  const t = table([[10, 1, 1, 0], [11, 10, 1, 0], [12, 11, 1, 0], [20, 1, 1, 0], [30, 30, 1, 0]]);
  assert.deepStrictEqual(collectTree(t, 10).map((p) => p.pid).sort(), [10, 11, 12]);
  assert.deepStrictEqual(collectTree(t, 30).map((p) => p.pid), [30]);
  assert.deepStrictEqual(collectTree(t, 99), []);
});

test('sample: app totals, agent tree memory, cpu from deltas, tokens', async () => {
  const { mon, q, advance } = makeMonitor();
  q.tables.push(table([[10, 1, 10 * MB, 1], [11, 10, 5 * MB, 1], [99, 1, 1 * MB, 5]]));
  const a = await mon.sample();
  assert.strictEqual(a.app.cpu, 5);
  assert.strictEqual(a.app.mem, 150 * MB);
  assert.strictEqual(a.agents[0].procs, 2);
  assert.strictEqual(a.agents[0].mem, 15 * MB);
  assert.strictEqual(a.agents[0].cpu, 0); // no previous sample yet
  advance(2000);
  q.tables.push(table([[10, 1, 10 * MB, 2], [11, 10, 5 * MB, 2], [99, 1, 1 * MB, 5]]));
  const b = await mon.sample();
  assert.strictEqual(b.agents[0].cpu, 100); // 2 cpu-seconds over 2 wall-seconds
  assert.strictEqual(b.tokens.s1.totalTokens, 5);
  assert.strictEqual(q.calls, 2); // one process-table query per sample
});

test('sample: failed query marks queryFailed and keeps app metrics', async () => {
  const { mon } = makeMonitor({ query: async () => { throw new Error('boom'); } });
  const s = await mon.sample();
  assert.strictEqual(s.queryFailed, true);
  assert.strictEqual(s.agents[0].procs, 0);
  assert.strictEqual(s.app.cpu, 5);
});

test('no agent processes: no process-table query', async () => {
  const { mon, q } = makeMonitor({ manager: { listProcesses: () => [] } });
  await mon.sample();
  assert.strictEqual(q.calls, 0);
});

test('history is a ring buffer of 90 samples', async () => {
  const { mon, advance } = makeMonitor();
  for (let i = 0; i < HISTORY_SIZE + 10; i++) { advance(1); await mon.sample(); }
  assert.strictEqual(mon.getHistory().length, HISTORY_SIZE);
});

test('timer runs only while subscribed; subscribers counted by id; stop clears', async () => {
  const { mon, sent } = makeMonitor();
  assert.strictEqual(mon.isRunning(), false);
  mon.subscribe(1);
  mon.subscribe(1); // same sender twice is one subscriber
  mon.subscribe(2);
  assert.strictEqual(mon.subscriberCount(), 2);
  assert.strictEqual(mon.isRunning(), true);
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(sent.length >= 1);
  assert.strictEqual(sent[0][0], 'resource:sample');
  mon.unsubscribe(1);
  assert.strictEqual(mon.isRunning(), true);
  mon.unsubscribe(2);
  assert.strictEqual(mon.isRunning(), false);
  const n = sent.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(sent.length, n);
});

test('ticks never overlap: slow sample makes later ticks skip', async () => {
  let running = 0;
  let maxRunning = 0;
  const { mon } = makeMonitor({
    manager: { listProcesses: () => [{ sessionId: 's1', agent: 'coding', taskId: null, pid: 10, runtime: 'claude' }] },
    query: async () => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setTimeout(r, 30)); running--; return table([]); },
  });
  mon.subscribe(1);
  await new Promise((r) => setTimeout(r, 80));
  mon.stop();
  assert.strictEqual(maxRunning, 1);
});
