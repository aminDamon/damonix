#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook for Bash / PowerShell (standalone: copied to the temp dir and run with plain `node`).
 * Attached to EVERY Claude Code agent of the app (claude-runtime.js hygieneSettingsFile). It stops an agent from killing
 * the app it runs in. Seen in a real mission: to free a port, an agent ran `taskkill //F //IM node.exe`, which killed
 * every Node process on the computer: the app's dev stack (vite, concurrently, cross-env) and other tools with it.
 *
 * Blocked:
 *   1. Killing by NAME a process the app (or the user's tools) depend on: taskkill /IM node.exe, taskkill /FI
 *      "IMAGENAME eq electron.exe", Stop-Process -Name claude, Get-Process node | Stop-Process, pkill/killall node,
 *      pkill -f vite, wmic … where name='node.exe' delete. Killing by name is never needed: kill the PID you started.
 *   2. Killing by PID (taskkill /PID n [/T], Stop-Process -Id n, kill n) a protected process: the app itself
 *      (DAMONIX_APP_PID), its other processes, every agent, the hook's own ancestors (this agent), and in dev the
 *      launcher chain and its children (npm, concurrently, vite). With /T, a PID whose tree holds a protected one.
 *   3. In dev: killing whatever listens on the app's own port (DAMONIX_PROTECT_PORTS, e.g. 5173).
 * Exit 2 = block (stderr goes back to the agent). Any failure here lets the command run (fail OPEN).
 */
const { execFileSync } = require('child_process');

// Image names an agent must never kill by name (they are shared by the app, its agents and the user's own tools).
const PROTECTED_NAMES = /^(node|electron|claude|damonix|npm|npx|pnpm|yarn|bun|vite|esbuild|concurrently|cmd|powershell|pwsh|bash|sh|zsh|conhost|explorer|windowsterminal|wt|code|cursor|git|dwm|svchost|csrss|winlogon|lsass|system)(\.exe)?$/i;
const PATTERN_TOKENS = /node|electron|claude|damonix|vite|npm|npx|esbuild|concurrently|powershell|pwsh|cmd|bash|code/i;
const KILL_WORD = /\b(taskkill|stop-process|spps|kill|pkill|killall|tskill)\b|\bwmic\b[^|;&\n]*\b(delete|terminate)\b|\.Kill\(\)|\bterminate\(\)/i;

const HOW_TO = 'Kill only the process YOU started, by its PID: find it with `Get-NetTCPConnection -LocalPort <port> -State Listen` '
  + '(PowerShell) or `netstat -ano | findstr :<port>` and stop that one PID (`Stop-Process -Id <pid>` / `taskkill /PID <pid> /T /F`). '
  + 'Better: start dev servers on a free port of your own (e.g. --port 5199 --strictPort).';

const strip = (s) => String(s || '').replace(/^["']|["']$/g, '');

/** Names killed by name in the command (lower case, without .exe), or []. */
function namesKilled(cmd) {
  const out = [];
  const add = (n) => { const x = strip(n).trim(); if (x) out.push(x); };
  let m;
  const im = /(?:^|\s)[\/-]{1,2}im\s+("[^"]+"|'[^']+'|\S+)/gi; // taskkill /IM x, //IM x, -im x
  if (/\btaskkill\b|\btskill\b/i.test(cmd)) while ((m = im.exec(cmd))) add(m[1]);
  const fi = /imagename\s+(?:eq|==)\s*([\w.*-]+)/gi; // taskkill /FI "IMAGENAME eq node.exe"
  if (/\btaskkill\b/i.test(cmd)) while ((m = fi.exec(cmd))) add(m[1]);
  const sp = /\b(?:stop-process|spps)\b[^|;&\n]*?-(?:name|processname)\s+("[^"]+"|'[^']+'|[^\s;|&]+)/gi; // Stop-Process -Name a,b
  while ((m = sp.exec(cmd))) strip(m[1]).split(',').forEach(add);
  const gp = /\b(?:get-process|gps|ps)\s+(?:-name\s+)?("[^"]+"|'[^']+'|[A-Za-z*][\w.*-]*(?:\s*,\s*[\w.*-]+)*)[^|;\n]*\|\s*(?:stop-process|spps|kill)\b/gi; // Get-Process node | Stop-Process
  while ((m = gp.exec(cmd))) strip(m[1]).split(',').forEach(add);
  const pk = /\b(pkill|killall)\b((?:\s+-[\w-]+(?:\s+\d+)?)*)\s+("[^"]+"|'[^']+'|\S+)/gi; // pkill [-f] x / killall x
  while ((m = pk.exec(cmd))) {
    const pattern = strip(m[3]);
    if (/-\w*f/.test(m[2] || '')) { if (PATTERN_TOKENS.test(pattern) || pattern.length < 4) out.push(pattern); } // pkill -f: a command-line pattern
    else add(pattern);
  }
  const wm = /\bwmic\b[^\n]*?name\s*=\s*['"]?([\w.*-]+)/gi; // wmic process where name='node.exe' delete
  if (/\b(delete|terminate)\b/i.test(cmd)) while ((m = wm.exec(cmd))) add(m[1]);
  return out.map((n) => n.toLowerCase().replace(/\.exe$/, ''));
}

/** Numeric PIDs the command kills: [{ pid, tree }]. */
function pidsKilled(cmd) {
  const out = [];
  let m;
  for (const part of String(cmd).split(/;|&&|\|\||\n/)) {
    if (/\btaskkill\b/i.test(part)) {
      const tree = /(?:^|\s)[\/-]{1,2}t(?:\s|$)/i.test(part);
      const re = /(?:^|\s)[\/-]{1,2}pid\s+(\d+)/gi;
      while ((m = re.exec(part))) out.push({ pid: Number(m[1]), tree });
    }
    const sp = /\b(?:stop-process|spps)\b(?:\s+-id)?\s+((?:\d+\s*,\s*)*\d+)\b/i.exec(part);
    if (sp) sp[1].split(',').forEach((x) => out.push({ pid: Number(x.trim()), tree: false }));
    const k = /(?:^|\s)kill\s+(?:-(?:9|f|s\s+\w+|\w+)\s+)*((?:\d+\s*)+)/i.exec(part);
    if (k) k[1].trim().split(/\s+/).forEach((x) => out.push({ pid: Number(x), tree: false }));
  }
  return out.filter((x) => Number.isInteger(x.pid) && x.pid > 0);
}

/** The process table: Map pid -> { ppid, name }. */
function processTable() {
  const table = new Map();
  if (process.platform === 'win32') {
    const txt = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId),$($_.Name)" }'], { encoding: 'utf8', timeout: 7000, windowsHide: true });
    for (const line of txt.split(/\r?\n/)) {
      const [pid, ppid, ...name] = line.split(',');
      if (pid) table.set(Number(pid), { ppid: Number(ppid), name: name.join(',').trim().toLowerCase() });
    }
  } else {
    const txt = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 5000 });
    for (const line of txt.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (m) table.set(Number(m[1]), { ppid: Number(m[2]), name: m[3].trim().toLowerCase().split(/[\\/]/).pop() });
    }
  }
  return table;
}

const LAUNCHER = /^(node|cmd|conhost|npm|npx|sh|bash)(\.exe)?$/; // the dev launcher chain above the app (npm → concurrently → cross-env)
const AGENT = /^(claude|cmd|node)(\.exe)?$/;

/** Protected PIDs: the app, its own processes and agents, this hook's ancestors, the dev launcher chain and its children. */
function protectedPids(table, { appPid, selfPid, codex = false }) {
  const prot = new Set();
  const children = new Map();
  for (const [pid, p] of table) { if (!children.has(p.ppid)) children.set(p.ppid, []); children.get(p.ppid).push(pid); }
  const subtree = (root) => { const s = new Set(); const st = [root]; while (st.length) { const x = st.pop(); if (s.has(x)) continue; s.add(x); (children.get(x) || []).forEach((c) => st.push(c)); } return s; };
  // This agent and everything above it (claude.exe, the app, the launcher, the terminal).
  for (let x = selfPid, i = 0; x && table.has(x) && i < 64; x = table.get(x).ppid, i++) prot.add(x);
  const app = table.get(appPid);
  if (!app) return prot;
  prot.add(appPid);
  // The app's own processes (renderer, GPU: same image) and its agents (cmd wrapper + claude.exe), not their children.
  for (const c of children.get(appPid) || []) {
    const name = table.get(c).name;
    if (name === app.name || AGENT.test(name) || (codex && /^codex(\.exe)?$/.test(name))) {
      prot.add(c);
      for (const g of children.get(c) || []) if ((codex ? /^(claude|codex)(\.exe)?$/ : /^claude(\.exe)?$/).test(table.get(g).name)) prot.add(g);
    }
  }
  // Dev: climb the launcher chain; everything it started outside the app's own tree (vite, esbuild) is protected.
  const appTree = subtree(appPid);
  let top = null;
  for (let x = app.ppid, i = 0; x && table.has(x) && LAUNCHER.test(table.get(x).name) && i < 12; x = table.get(x).ppid, i++) { prot.add(x); top = x; }
  if (top) for (const pid of subtree(top)) if (!appTree.has(pid)) prot.add(pid);
  return prot;
}

/** Block message for a Bash/PowerShell command, or null. ctx: { env, table() } (injectable for tests). */
function verdict(input, ctx = {}) {
  const env = ctx.env || process.env;
  const tool = input && input.tool_name;
  if (tool !== 'Bash' && tool !== 'PowerShell') return null;
  const cmd = String((input.tool_input && input.tool_input.command) || '');
  if (!cmd || !KILL_WORD.test(cmd)) return null;
  const named = namesKilled(cmd).filter((n) => n === '*' || /[*?]/.test(n) || PROTECTED_NAMES.test(n) || PATTERN_TOKENS.test(n));
  if (named.length) {
    return `Blocked: killing processes by name (${[...new Set(named)].join(', ')}). That kills EVERY such process on this computer, `
      + `including the app you are running in (Damonix), the other agents and the user's own tools. ${HOW_TO}`;
  }
  const ports = String(env.DAMONIX_PROTECT_PORTS || '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const port of ports) {
    if (new RegExp(`(?:localport\\s+|:|port[=\\s]+)${port}\\b`, 'i').test(cmd)) {
      return `Blocked: port ${port} belongs to the Damonix app itself (its dev server); killing its owner closes the app. `
        + 'Run your project on another port (e.g. --port 5199 --strictPort) instead of freeing this one.';
    }
  }
  const targets = pidsKilled(cmd);
  const appPid = Number(env.DAMONIX_APP_PID) || 0;
  if (!targets.length || !appPid) return null;
  const table = (ctx.table || processTable)();
  const prot = protectedPids(table, { appPid, selfPid: ctx.selfPid || process.pid, codex: env.DAMONIX_CODEX_GUARD === '1' });
  const children = new Map();
  for (const [pid, p] of table) { if (!children.has(p.ppid)) children.set(p.ppid, []); children.get(p.ppid).push(pid); }
  for (const { pid, tree } of targets) {
    let hit = prot.has(pid) ? pid : null;
    if (!hit && tree) {
      const st = [pid];
      const seen = new Set();
      while (st.length && !hit) { const x = st.pop(); if (seen.has(x)) continue; seen.add(x); if (prot.has(x)) hit = x; else (children.get(x) || []).forEach((c) => st.push(c)); }
    }
    if (hit) {
      const name = table.get(hit) ? table.get(hit).name : 'process';
      return `Blocked: PID ${pid}${hit !== pid ? ` (its tree holds ${name} ${hit})` : ` (${name})`} is part of the Damonix app, its agents or its dev server; `
        + `killing it closes the app or stops other agents. ${HOW_TO}`;
    }
  }
  return null;
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    try {
      const msg = verdict(JSON.parse(raw));
      if (msg) { process.stderr.write(msg); process.exit(2); }
    } catch { /* fail open */ }
    process.exit(0);
  });
}

if (require.main === module) main();

module.exports = { verdict, namesKilled, pidsKilled, protectedPids, PROTECTED_NAMES };
