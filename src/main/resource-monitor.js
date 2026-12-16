'use strict';
// Resource monitor: CPU / memory of the app and of the agent process trees, plus token stats.
// Sampling runs only while at least one renderer is subscribed; ticks never overlap.
const { execFile } = require('child_process');

const HISTORY_SIZE = 90;
const DEFAULT_INTERVAL_MS = 2000;
const QUERY_TIMEOUT_MS = 6000;

const WIN_SCRIPT = "Get-CimInstance Win32_Process | ForEach-Object { '{0},{1},{2},{3}' -f $_.ProcessId,$_.ParentProcessId,$_.WorkingSetSize,($_.KernelModeTime+$_.UserModeTime) }";

/** Windows lines "pid,ppid,workingSetBytes,cpu100ns" -> Map(pid -> { pid, ppid, mem(bytes), cpuSec }). */
function parseWindows(text) {
  const out = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^(\d+),(\d*),(\d*),(\d*)\s*$/.exec(line.trim());
    if (!m) continue;
    out.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2] || 0), mem: Number(m[3] || 0), cpuSec: Number(m[4] || 0) / 1e7 });
  }
  return out;
}

/** "[[dd-]hh:]mm:ss[.xx]" -> seconds. */
function parseCpuTime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(String(s).trim());
  if (!m) return 0;
  return (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3]) * 60) + Number(m[4]);
}

/** POSIX `ps -A -o pid=,ppid=,rss=,time=` output -> same Map shape (rss is KiB). */
function parsePosix(text) {
  const out = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!m) continue;
    out.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), mem: Number(m[3]) * 1024, cpuSec: parseCpuTime(m[4]) });
  }
  return out;
}

/** One query for the whole process table (not one per pid). */
function defaultQuery() {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const [cmd, args] = win
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPT]]
      : ['ps', ['-A', '-o', 'pid=,ppid=,rss=,time=']];
    execFile(cmd, args, { windowsHide: true, timeout: QUERY_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(win ? parseWindows(stdout) : parsePosix(stdout));
    });
  });
}

/** pid + all descendants (cycle-safe). */
function collectTree(table, rootPid) {
  const children = new Map();
  for (const p of table.values()) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p.pid);
  }
  const seen = new Set();
  const stack = [rootPid];
  while (stack.length) {
    const pid = stack.pop();
    if (seen.has(pid)) continue;
    seen.add(pid);
    for (const c of children.get(pid) || []) stack.push(c);
  }
  return [...seen].filter((pid) => table.has(pid)).map((pid) => table.get(pid));
}

const round1 = (n) => Math.round(n * 10) / 10;

function createResourceMonitor(opts = {}) {
  const { app, tokenWatcher, getSessionIds = () => [], send = () => {}, intervalMs = DEFAULT_INTERVAL_MS, query = defaultQuery, now = Date.now } = opts;
  const history = [];
  const subscribers = new Set();
  let timer = null;
  let sampling = false;
  let prev = null; // { t, cpu: Map(pid -> cpuSec) }
  let last = null;

  async function sample() {
    const t = now();
    // App (Electron) processes: percentCPUUsage is already a percent of one core, workingSetSize is KB.
    let appProcs = [];
    try {
      appProcs = (app.getAppMetrics() || []).map((m) => ({
        pid: m.pid, type: m.type, name: m.name || null,
        cpu: round1(m.cpu?.percentCPUUsage || 0),
        mem: (m.memory?.workingSetSize || 0) * 1024,
      }));
    } catch { /* app not ready */ }
    const appCpu = round1(appProcs.reduce((s, p) => s + p.cpu, 0));
    const appMem = appProcs.reduce((s, p) => s + p.mem, 0);

    // Agent process trees.
    const manager = opts.manager; // read lazily: the manager is created after this module
    const roots = manager && typeof manager.listProcesses === 'function' ? manager.listProcesses() : [];
    let table = null;
    if (roots.length) {
      try { table = await query(); } catch { table = null; }
    }
    const cpuNow = new Map();
    const dt = prev ? (t - prev.t) / 1000 : 0;
    const agents = roots.map((r) => {
      const tree = table ? collectTree(table, r.pid) : [];
      let cpu = 0;
      let mem = 0;
      for (const p of tree) {
        mem += p.mem;
        cpuNow.set(p.pid, p.cpuSec);
        const before = prev?.cpu.get(p.pid);
        if (dt > 0 && before !== undefined && p.cpuSec >= before) cpu += ((p.cpuSec - before) / dt) * 100;
      }
      return { ...r, procs: tree.length, cpu: round1(cpu), mem };
    });
    prev = { t, cpu: cpuNow };

    const tokens = {};
    for (const id of getSessionIds()) {
      try {
        const s = tokenWatcher.getStats(id);
        tokens[id] = {
          totalTokens: s.totalTokens, contextTokens: s.contextTokens, totalCostUsd: s.totalCostUsd, hasRealUsage: s.hasRealUsage,
          percentOfBudget: s.percentOfBudget, budgetLimit: s.budgetLimit, warningLevel: s.warningLevel,
          perAgentTokens: s.perAgentTokens, perAgent: s.perAgent,
        };
      } catch { /* unknown session */ }
    }

    const agentsCpu = round1(agents.reduce((s, a) => s + a.cpu, 0));
    const agentsMem = agents.reduce((s, a) => s + a.mem, 0);
    const out = { t, app: { cpu: appCpu, mem: appMem, processes: appProcs }, agents, agentsCpu, agentsMem, tokens, queryFailed: roots.length > 0 && !table };
    history.push({ t, appCpu, appMem, agentsCpu, agentsMem });
    while (history.length > HISTORY_SIZE) history.shift();
    last = out;
    return out;
  }

  async function tick() {
    if (sampling || !subscribers.size) return; // previous tick still running, or nobody listens
    sampling = true;
    try { send('resource:sample', await sample()); }
    catch (err) { console.error('[resource] sample failed:', err.message); }
    finally { sampling = false; }
  }

  function start() {
    if (timer) return;
    timer = setInterval(tick, intervalMs);
    if (timer.unref) timer.unref();
    tick();
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    prev = null; // a later restart must not compute CPU over a long gap
  }
  function subscribe(id) {
    subscribers.add(id);
    if (!timer) start();
    return { ok: true, history: history.slice(), last };
  }
  function unsubscribe(id) {
    subscribers.delete(id);
    if (!subscribers.size) stop();
    return { ok: true };
  }

  return { sample, subscribe, unsubscribe, start, stop, getHistory: () => history.slice(), subscriberCount: () => subscribers.size, isRunning: () => !!timer };
}

module.exports = { createResourceMonitor, parseWindows, parsePosix, parseCpuTime, collectTree, HISTORY_SIZE };
