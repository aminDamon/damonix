const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { parseSource, isAllowed, NO_INSTALL_AGENTS } = require('./install-store');

/**
 * Installs ONE user-approved record from install-store.js (an MCP server from npm, or a skill from npm / git).
 * It never takes a proposal from the caller: it re-reads the record by id from the store and refuses anything that is
 * not in status "approved". Safety rules:
 *   - the source must still be on the user's allowlist at install time;
 *   - npm runs with --ignore-scripts (no preinstall/install/postinstall/prepare of the package OR its dependencies),
 *     inside its own empty folder, with a scrubbed environment (no API keys / app tokens are passed on);
 *   - git only clones (hooks disabled, no submodules, no checkout filters run) and the repo is copied, never executed;
 *   - MCP servers live in <userData>/mcp-servers/<name>/ only; skills are copied to <root>/.claude/skills/<name>/ (scope
 *     user/project) or to <userData>/agent-skills/<agent>/<name>/ (scope "agent": one employee's own skill, see
 *     agent-skills.js) and never overwrite an existing folder; symlinks are never followed or copied;
 *   - a 40-hex `version` pins a git source to that exact commit (the curated catalog in agent-catalog.js does this), so
 *     what is installed is the listed content and not whatever the branch points to later;
 *   - a catalog skill also carries a manifest (file path + git blob id of every file at that commit): its files are
 *     downloaded one by one over HTTPS from raw.githubusercontent.com and each is checked against its blob id, so no git
 *     transfer is needed and nothing unlisted or altered is ever written; git is only the fallback;
 *   - every spawned argument comes from the strict patterns in install-store.js (no user text reaches a shell).
 */

const TIMEOUT_MS = 180000;
const MAX_FILES = 500;
const MAX_BYTES = 5 * 1024 * 1024; // one skill, all files together
const KEEP_ENV = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'LANG'];

/** Minimal environment for child processes: a whitelist, never the app's own secrets. */
function scrubbedEnv() {
  const env = {};
  for (const k of KEEP_ENV) if (process.env[k] != null) env[k] = process.env[k];
  env.npm_config_ignore_scripts = 'true';
  env.npm_config_audit = 'false';
  env.npm_config_fund = 'false';
  env.npm_config_update_notifier = 'false';
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

/** Default process runner: resolves { code, out } (never rejects); kills the process on timeout. */
function runProcess(cmd, args, { cwd, shell = false, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    try {
      child = spawn(cmd, args, { cwd, shell, env: scrubbedEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) { resolve({ code: -1, out: err.message }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish({ code: -1, out: `${out}\n(timed out after ${Math.round(timeoutMs / 1000)}s)` }); }, timeoutMs);
    const add = (d) => { out = (out + d.toString('utf8')).slice(-4000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('error', (err) => finish({ code: -1, out: `${out}\n${err.message}` }));
    child.on('close', (code) => finish({ code: code == null ? -1 : code, out }));
  });
}

const npmSpec = (src, version) => (version ? `${src.pkg}@${version}` : src.pkg);
const NPM_ARGS = ['--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links', '--package-lock=false', '--save-exact'];
const isWin = () => process.platform === 'win32';

const SHA_RE = /^[0-9a-f]{40}$/; // a full commit id: the source is pinned to exactly this commit
const AGENT_RE = /^[A-Za-z0-9_-]{1,40}$/;
const NET_TRIES = 3; // git over a flaky connection often drops mid-transfer; a retry is cheap and safe (temp folder)
const RAW_HOST = 'raw.githubusercontent.com'; // file-by-file download of a pinned commit (see fetchRaw)
const RAW_TIMEOUT_MS = 30000; // per file, per try
const RAW_FILE_MAX = 2 * 1024 * 1024; // one file
const RAW_PARALLEL = 6;
const NET_TIMEOUT_MS = 60000; // per try: a stalled transfer is cut and retried instead of eating the whole budget

/**
 * The folder a skill record is copied into (the skill itself becomes <root>/<name>/).
 *   scope 'agent'          -> <agentSkillsDir>/<agent>
 *   scope 'agent-project' or 'agent-account' -> that employee's project or account folder under accountSkillsRoot
 *   scope 'user'/'project' -> <home or project>/.claude/skills
 */
function skillsRootFor(rec, ctx) {
  if (rec.scope === 'agent-project' || rec.scope === 'agent-account') {
    const agent = rec.agents?.[0];
    if (!ctx.accountSkillsRoot || rec.agents?.length !== 1 || typeof agent !== 'string' || !AGENT_RE.test(agent)) throw new Error('No employee for an employee-scoped skill.');
    if (rec.scope === 'agent-project' && !rec.projectPath) throw new Error('No project folder for a project-scoped skill.');
    return path.join(require('./agent-skills').scopedRoot(ctx.accountSkillsRoot, rec.scope === 'agent-project' ? rec.projectPath : null), agent);
  }
  if (rec.scope === 'agent') {
    const agent = Array.isArray(rec.agents) ? rec.agents[0] : null;
    if (!ctx.agentSkillsDir || typeof agent !== 'string' || !AGENT_RE.test(agent)) throw new Error('No employee for an employee-scoped skill.');
    return path.join(ctx.agentSkillsDir, agent);
  }
  const base = rec.scope === 'user' ? ctx.home : rec.projectPath;
  if (!base || !fs.existsSync(base)) throw new Error('No project folder for a project-scoped skill.');
  return path.join(base, rec.provider === 'codex' || ctx.providerId === 'codex' ? '.agents' : '.claude', 'skills');
}

function inside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Where a record would be installed + the commands, for the approval dialog (touches nothing). */
function plan(rec, ctx) {
  const src = parseSource(rec.source);
  const files = [];
  let command = '';
  if (rec.kind === 'mcp' && src && src.type === 'url') {
    files.push(`${path.join(ctx.home || '~', '.claude.json')} (user-scope server “${rec.name}”)`);
    command = `claude mcp add --transport http --scope user ${rec.name} ${src.url}`;
  } else if (rec.kind === 'mcp') {
    const dir = path.join(ctx.mcpRoot, rec.name);
    files.push(path.join(dir, 'package.json'), path.join(dir, 'node_modules', src ? src.pkg || '' : '', '…'));
    files.push(`${ctx.file || 'installed-mcp.json'} (server entry)`);
    command = src && src.type === 'npm' ? `npm install ${NPM_ARGS.join(' ')} ${npmSpec(src, rec.version)}` : '';
  } else {
    let dir;
    try { dir = path.join(skillsRootFor(rec, ctx), rec.name); } catch { dir = '(no project)'; }
    files.push(path.join(dir, 'SKILL.md'), `${dir}${path.sep}… (other files of the skill)`);
    command = !src ? '' : src.type === 'npm'
      ? `npm install ${NPM_ARGS.join(' ')} ${npmSpec(src, rec.version)}  (in a temp folder, then copied)`
      : SHA_RE.test(rec.version || '')
        ? `git fetch --depth 1 ${src.url} ${rec.version}  (pinned commit, in a temp folder, then copied)`
        : `git clone --depth 1${rec.version ? ` --branch ${rec.version}` : ''} ${src.url}  (in a temp folder, then copied)`;
  }
  return { command, files };
}

function isNodeScript(file) {
  if (/\.(c|m)?js$/i.test(file)) return true;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(80);
    const n = fs.readSync(fd, buf, 0, 80, 0);
    fs.closeSync(fd);
    return /^#!.*\bnode\b/.test(buf.slice(0, n).toString('utf8').split('\n')[0]);
  } catch { return false; }
}

/** Copy a folder without following symlinks; skips .git / node_modules; caps file count and size. Returns relative file list. */
function copyTree(from, to) {
  const files = [];
  let bytes = 0;
  const walk = (rel) => {
    const src = path.join(from, rel);
    for (const name of fs.readdirSync(src)) {
      if (name === '.git' || name === 'node_modules') continue;
      const r = path.join(rel, name);
      const st = fs.lstatSync(path.join(from, r));
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { fs.mkdirSync(path.join(to, r), { recursive: true }); walk(r); continue; }
      if (!st.isFile()) continue;
      bytes += st.size;
      if (files.length >= MAX_FILES || bytes > MAX_BYTES) throw new Error(`The skill is too large (limit ${MAX_FILES} files / ${MAX_BYTES / 1024 / 1024} MB).`);
      fs.copyFileSync(path.join(from, r), path.join(to, r));
      files.push(r.split(path.sep).join('/'));
    }
  };
  fs.mkdirSync(to, { recursive: true });
  walk('');
  return files;
}

const rmrf = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* best effort */ } };

async function installMcp(rec, src, ctx, run) {
  const dir = path.join(ctx.mcpRoot, rec.name);
  if (!inside(ctx.mcpRoot, dir)) throw new Error('Bad install folder.');
  rmrf(dir); // re-installing / upgrading replaces the previous copy of THIS server only
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: `damon-mcp-${rec.name}`, version: '0.0.0', private: true }));
  const r = await run('npm', ['install', ...NPM_ARGS, npmSpec(src, rec.version)], { cwd: dir, shell: isWin() });
  if (r.code !== 0) { rmrf(dir); throw new Error(`npm install failed: ${r.out.trim().split('\n').slice(-3).join(' | ')}`); }
  const pkgDir = path.join(dir, 'node_modules', ...src.pkg.split('/'));
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')); } catch { rmrf(dir); throw new Error('The installed package has no package.json.'); }
  if (rec.version && pkg.version !== rec.version) { rmrf(dir); throw new Error(`Installed version ${pkg.version} differs from the approved ${rec.version}.`); }
  const bins = typeof pkg.bin === 'string' ? { [src.pkg.split('/').pop()]: pkg.bin } : (pkg.bin && typeof pkg.bin === 'object' ? pkg.bin : {});
  const names = Object.keys(bins);
  const pick = rec.bin || (names.length === 1 ? names[0] : names.find((n) => n === src.pkg.split('/').pop()));
  if (!pick || !bins[pick]) { rmrf(dir); throw new Error(names.length ? `The package has several commands (${names.join(', ')}); the proposal must name one in "bin".` : 'The package has no runnable command (bin).'); }
  const binAbs = path.resolve(pkgDir, String(bins[pick]));
  if (!inside(pkgDir, binAbs) || !fs.existsSync(binAbs)) { rmrf(dir); throw new Error('The command file is missing or outside the package.'); }
  if (!isNodeScript(binAbs)) { rmrf(dir); throw new Error('The command is not a Node.js script; only Node-based MCP servers are supported.'); }
  const server = { command: ctx.nodeCommand || process.execPath, args: [binAbs, ...(rec.args || [])], env: { ELECTRON_RUN_AS_NODE: '1' } };
  return { version: pkg.version, installDir: dir, bin: binAbs, server, files: [path.join(dir, 'package.json'), binAbs] };
}

/**
 * A remote (HTTP) MCP server: nothing is downloaded. ctx.registerRemote(rec, src) registers it with the provider CLI
 * (claude mcp add --transport http --scope user) and reports the login state; OAuth itself happens in Claude Code (/mcp).
 */
async function installRemote(rec, src, ctx) {
  if (typeof ctx.registerRemote !== 'function') throw new Error('Remote MCP servers can only be added while Claude Code (or Codex) is the provider.');
  const r = await ctx.registerRemote(rec, src);
  if (!r || !r.ok) throw new Error((r && r.error) || 'Could not register the server.');
  return { remote: true, server: { type: 'http', url: src.url }, auth: r.auth || 'unknown', files: [] };
}

/**
 * Health of an installed server: npm -> start it and list its tools (ctx.probe); remote -> its login state.
 * Returns { ok, tools?, error?, at } or null when no check is available. Never throws.
 */
async function checkHealth(rec, ctx) {
  try {
    if (!rec || !rec.result) return null;
    if (rec.result.remote) {
      if (typeof ctx.checkRemote !== 'function') return null;
      const st = await ctx.checkRemote(rec);
      return { ok: st.state === 'connected', auth: st.state, error: st.state === 'connected' ? undefined : (st.error || st.detail || st.state), at: Date.now() };
    }
    if (typeof ctx.probe !== 'function') return null;
    const p = await ctx.probe(rec);
    return { ok: !!p.ok, tools: p.tools, error: p.ok ? undefined : String(p.error || 'failed').slice(0, 400), at: Date.now() };
  } catch (err) { return { ok: false, error: err.message, at: Date.now() }; }
}

function findSkillDir(root, rec) {
  const cands = rec.subdir ? [rec.subdir] : ['', path.join('skills', rec.name), rec.name, path.join('.claude', 'skills', rec.name)];
  for (const c of cands) {
    const d = path.resolve(root, c);
    if (d !== path.resolve(root) && !inside(root, d)) continue;
    if (fs.existsSync(path.join(d, 'SKILL.md'))) return d;
  }
  return null;
}

/** Lock files a killed git process leaves in <repo>/.git (index.lock, shallow.lock, ...). */
function clearGitLocks(repo) {
  try {
    const dir = path.join(repo, '.git');
    for (const n of fs.readdirSync(dir)) if (n.endsWith('.lock')) fs.rmSync(path.join(dir, n), { force: true });
  } catch { /* no .git yet */ }
}

/**
 * Run a network git command up to NET_TRIES times (each cut after NET_TIMEOUT_MS); returns the last result.
 * A try that was killed mid-way can leave a lock file in .git behind, which would fail every later try, so they are removed.
 */
async function gitNet(run, args, opts) {
  let r = { code: -1, out: '' };
  for (let i = 0; i < NET_TRIES; i += 1) {
    if (i > 0) clearGitLocks(opts.cwd);
    r = await run('git', args, { ...opts, timeoutMs: NET_TIMEOUT_MS });
    if (r.code === 0) break;
  }
  return r;
}

const lastLines = (r) => String(r.out || '').trim().split('\n').slice(-3).join(' | ');

/**
 * Fetch a git source into <tmp>/repo and return that folder. Hooks are disabled and nothing from the repo is executed.
 * A pinned commit (40-hex version) is fetched alone, blobless, and only `subdir` is checked out (sparse), so one skill
 * of a large skills repository costs a few hundred KB instead of the whole repository.
 */
async function fetchGit(rec, src, tmp, run) {
  const hooks = path.join(tmp, 'no-hooks');
  fs.mkdirSync(hooks);
  const root = path.join(tmp, 'repo');
  const safe = ['-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false'];
  if (!SHA_RE.test(rec.version || '')) {
    const args = [...safe, 'clone', '--depth', '1', '--no-tags', '--single-branch', ...(rec.version ? ['--branch', rec.version] : []), '--', src.url, root];
    const r = await run('git', args, { cwd: tmp, shell: false });
    if (r.code !== 0) throw new Error(`git clone failed: ${lastLines(r)}`);
    return root;
  }
  fs.mkdirSync(root);
  const o = { cwd: root, shell: false };
  safe.push('-c', 'credential.helper='); // public repositories only: never open a credential prompt that would hang the install
  let r = await run('git', [...safe, 'init', '--quiet'], o);
  if (r.code === 0) r = await run('git', [...safe, 'remote', 'add', 'origin', src.url], o);
  if (r.code !== 0) throw new Error(`git init failed: ${lastLines(r)}`);
  // Best effort: an old git without sparse-checkout simply checks out the whole commit.
  if (rec.subdir) await run('git', [...safe, 'sparse-checkout', 'set', String(rec.subdir).split('\\').join('/')], o);
  r = await gitNet(run, [...safe, 'fetch', '--quiet', '--depth', '1', '--no-tags', '--filter=blob:none', 'origin', rec.version], o);
  if (r.code !== 0) throw new Error(`git fetch failed (is github.com reachable?): ${lastLines(r)}`);
  r = await gitNet(run, [...safe, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], o); // lazily downloads the needed files
  if (r.code !== 0) throw new Error(`git checkout failed (is github.com reachable?): ${lastLines(r)}`);
  return root;
}

/** The id git gives a file's content (sha1 of "blob <size>\0<bytes>"): what the manifest lists for every file. */
const blobId = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

/** Default downloader (Node's fetch). The main process passes Electron's net.fetch instead, which follows the system proxy. */
async function defaultDownload(url, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const canUseManifest = (rec, src, ctx) => src.type === 'git' && src.host === 'github.com' && SHA_RE.test(rec.version || '')
  && !!ctx.manifest && ctx.manifest.ref === rec.version && Array.isArray(ctx.manifest.files) && ctx.manifest.files.length > 0;

/**
 * Download a pinned skill file by file into <tmp>/repo/<subdir>/ and return <tmp>/repo.
 * ctx.manifest = { ref, files: [[relative path, git blob id], ...] } comes from the app's own catalog. Every file must
 * hash to its listed blob id; one mismatch or one missing file fails the whole download (nothing is copied).
 */
async function fetchRaw(rec, src, tmp, ctx) {
  const files = ctx.manifest.files;
  if (files.length > MAX_FILES) throw new Error('The skill has too many files.');
  const root = path.join(tmp, 'repo');
  const base = path.join(root, ...(rec.subdir ? String(rec.subdir).split('/') : []));
  const download = typeof ctx.download === 'function' ? ctx.download : defaultDownload;
  const prefix = `https://${RAW_HOST}/${src.owner}/${src.repo}/${rec.version}/${rec.subdir ? `${rec.subdir}/` : ''}`;
  let total = 0;
  let failed = null; // first failure stops the other workers
  const one = async ([rel, id]) => {
    const parts = String(rel).split('/');
    if (parts.some((p) => !p || p === '.' || p === '..' || /[\\:]/.test(p)) || !SHA_RE.test(String(id))) throw new Error('Bad manifest entry.');
    const dest = path.join(base, ...parts);
    if (!inside(base, dest)) throw new Error('Bad manifest entry.');
    const url = prefix + parts.map(encodeURIComponent).join('/');
    let lastErr;
    for (let i = 0; i < NET_TRIES && !failed; i += 1) {
      try {
        const buf = await download(url, RAW_TIMEOUT_MS);
        if (!Buffer.isBuffer(buf)) throw new Error('empty response');
        if (buf.length > RAW_FILE_MAX) throw new Error('file too large');
        if (blobId(buf) !== id) throw new Error('content does not match the catalog (integrity check failed)');
        total += buf.length;
        if (total > MAX_BYTES) throw new Error(`the skill is too large (limit ${MAX_BYTES / 1024 / 1024} MB)`);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
        return;
      } catch (err) { lastErr = err; }
    }
    throw new Error(`${rel}: ${lastErr ? lastErr.message : 'cancelled'}`);
  };
  const queue = files.slice();
  const worker = async () => {
    while (queue.length && !failed) {
      try { await one(queue.shift()); } catch (err) { failed = failed || err; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(RAW_PARALLEL, queue.length) }, worker));
  if (failed) throw failed;
  return root;
}

async function installSkill(rec, src, ctx, run) {
  const skillsRoot = skillsRootFor(rec, ctx);
  const target = path.join(skillsRoot, rec.name);
  if (!inside(skillsRoot, target)) throw new Error('Bad skill folder.');
  if (fs.existsSync(target)) throw new Error(`A skill named “${rec.name}” already exists in ${skillsRoot} (never overwritten).`);
  const tmp = fs.mkdtempSync(path.join(ctx.tmpRoot || os.tmpdir(), 'damon-skill-'));
  try {
    let root;
    if (src.type === 'npm') {
      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'damon-skill-fetch', version: '0.0.0', private: true }));
      const r = await run('npm', ['install', ...NPM_ARGS, npmSpec(src, rec.version)], { cwd: tmp, shell: isWin() });
      if (r.code !== 0) throw new Error(`npm install failed: ${r.out.trim().split('\n').slice(-3).join(' | ')}`);
      root = path.join(tmp, 'node_modules', ...src.pkg.split('/'));
    } else {
      let rawErr = null;
      if (canUseManifest(rec, src, ctx)) {
        try { root = await fetchRaw(rec, src, tmp, ctx); } catch (err) { rawErr = err; root = null; rmrf(path.join(tmp, 'repo')); }
      }
      if (!root) {
        try { root = await fetchGit(rec, src, tmp, run); } catch (err) {
          throw new Error(rawErr ? `Download failed (${rawErr.message}); the git fallback failed too (${err.message})` : err.message);
        }
      }
    }
    const from = findSkillDir(root, rec);
    if (!from) throw new Error('No SKILL.md found in the package/repository (set "subdir" in the proposal if it is in a sub-folder).');
    fs.mkdirSync(skillsRoot, { recursive: true });
    fs.mkdirSync(target); // Claim the destination exclusively after fetching, before copying.
    let files;
    try { files = copyTree(from, target); } catch (err) { rmrf(target); throw err; }
    return { installDir: target, files: files.slice(0, 200), version: rec.version || '' };
  } finally { rmrf(tmp); }
}

/**
 * Install the approved record `id`. Never throws: returns { ok, message, record }.
 * ctx: { mcpRoot, home, agentSkillsDir?, tmpRoot?, nodeCommand?, run? (process runner, for tests),
 *        manifest? ({ ref, files: [[path, blobId]] } of a catalog skill: enables the verified HTTPS download),
 *        download? ((url, timeoutMs) => Promise<Buffer>, default Node fetch),
 *        trustedSources? (allowlist entries that count for THIS call only: the built-in skill catalog's own repositories;
 *        set by the main process, never taken from renderer or agent input) }
 */
async function installApproved(store, id, ctx) {
  const rec = store.get(id);
  if (!rec) return { ok: false, message: 'install record not found' };
  if (rec.status !== 'approved' || !rec.approvedAt) return { ok: false, message: `refused: the record is “${rec.status}”, not approved by the user` };
  const fail = (msg) => { try { return { ok: false, message: msg, record: store.markFailed(id, msg) }; } catch { return { ok: false, message: msg }; } };
  const src = parseSource(rec.source);
  if (!src) return fail('unsupported source');
  if (rec.kind === 'mcp' && (!['npm', 'url'].includes(src.type) || (rec.agents || []).every((a) => NO_INSTALL_AGENTS.includes(a)))) return fail('invalid MCP request');
  if (!isAllowed(src, [...store.allowlist(), ...(Array.isArray(ctx.trustedSources) ? ctx.trustedSources : [])])) return fail(`${src.canonical} is not on the allowlist (Settings → Installs)`);
  try {
    store.begin(id);
    const run = ctx.run || runProcess;
    const result = rec.kind === 'skill' ? await installSkill(rec, src, ctx, run)
      : src.type === 'url' ? await installRemote(rec, src, ctx) : await installMcp(rec, src, ctx, run);
    let record = store.markInstalled(id, result);
    if (rec.kind === 'mcp') {
      // "installed" is only reported as working after the server really answered (npm) or the login is done (remote).
      const health = result.remote
        ? { ok: result.auth === 'connected', auth: result.auth, error: result.auth === 'connected' ? undefined : result.auth, at: Date.now() }
        : await checkHealth(record, ctx);
      if (health) record = store.setHealth(id, { health, auth: result.remote ? result.auth : undefined });
    }
    return { ok: true, message: `installed ${rec.kind} “${rec.name}”${result.version ? ` ${result.version}` : ''}`, record };
  } catch (err) {
    return fail(err.message);
  }
}

/**
 * One line for aminDamon / the chat that says what really happened to an MCP install: working (with its tools), needs
 * a key, needs a login, or installed but not starting. Never claims "ready" without a passed check.
 */
function mcpOutcome(rec, agentsLabel) {
  const h = (rec && rec.result && rec.result.health) || null;
  const who = agentsLabel ? ` for ${agentsLabel}` : '';
  if (rec && rec.result && rec.result.remote) {
    if (h && h.ok) return `MCP server “${rec.name}” is connected and logged in${who}.`;
    if (rec.result.auth === 'needs-auth') return `MCP server “${rec.name}” is registered${who} but NOT usable yet: the user must log in once (Settings → Installs → “${rec.name}” → Log in, then Check). Do not say it works until then.`;
    return `MCP server “${rec.name}” is registered${who}, but its connection could not be confirmed (${(h && h.error) || 'unknown'}). The user can press Check in Settings → Installs.`;
  }
  if (!h) return `MCP server “${rec.name}” was installed${who} (not checked).`;
  if (h.ok) return `MCP server “${rec.name}” is installed and working${who}: ${h.tools && h.tools.length ? `${h.tools.length} tools (${h.tools.slice(0, 8).join(', ')}${h.tools.length > 8 ? ', …' : ''})` : 'no tools listed'}.`;
  const missing = (rec.envKeys || []).length ? ` It needs ${rec.envKeys.join(', ')}: the user enters them in Settings → Installs → “${rec.name}” → Keys.` : '';
  return `MCP server “${rec.name}” was installed${who} but does NOT start correctly: ${h.error}.${missing} Do not say it works.`;
}

module.exports = { installApproved, plan, scrubbedEnv, runProcess, copyTree, skillsRootFor, blobId, checkHealth, mcpOutcome };
