const fs = require('fs');
const path = require('path');
const { v4: uuid } = require('uuid');
const { projectKey } = require('./agent-skills');

/**
 * Skill / MCP install requests, kept in ONE json file (`installed-mcp.json` in the app's userData folder):
 *   { version: 1, allowlist: string[], records: InstallRecord[] }
 *
 * Same trust model as the Rules proposals: aminDamon (only) may PROPOSE an install, the record waits in the pending
 * queue until the user approves it in the modal, and only an approved record can be handed to installer.js.
 * No other agent has a code path into this store.
 *
 * InstallRecord = { id, kind: 'mcp'|'skill', name, source: 'npm:<pkg>' | 'git:<host>/<owner>/<repo>' | 'url:https://…' (remote MCP
 *   server, OAuth by Claude Code), version, reason, envKeys[] (names of secrets an npm MCP server needs; values in mcp-secrets.js),
 *   remote (url source),
 *   agents[], scope ('user'|'project' for shared skills; 'agent' = one employee's own skill, created only by
 *   agent-skills.js from the built-in catalog, never by a proposal), projectPath, subdir, bin, args[], status, proposedBy, sessionId, taskId,
 *   createdAt, updatedAt, approvedAt, installedAt, error, result }
 * status: pending -> approved -> installing -> installed | failed ; pending -> rejected | expired ; installed -> removed
 *
 * Allowlist entries (what the installer may fetch, edited by the user in Settings -> Installs):
 *   npm:<package> | npm:@scope/* | git:github.com/<owner>/<repo> | git:github.com/<owner>/*   (github.com / gitlab.com only)
 */

const FILE_NAME = 'installed-mcp.json';
const KINDS = ['mcp', 'skill'];
const OPEN = ['pending', 'approved', 'installing'];
const NO_INSTALL_AGENTS = ['reviewer', 'github']; // these two run without MCP by design
const GIT_HOSTS = ['github.com', 'gitlab.com'];
const DEFAULT_ALLOWLIST = ['npm:@modelcontextprotocol/*', 'npm:@playwright/mcp'];
const MAX_PENDING = 20;
const MAX_RECORDS = 300;
const MAX_ALLOWLIST = 200;

const NPM_NAME = '(?:@[a-z0-9-~][a-z0-9-._~]*\\/)?[a-z0-9-~][a-z0-9-._~]*';
const NPM_RE = new RegExp(`^${NPM_NAME}$`);
const GIT_RE = /^https:\/\/(github\.com|gitlab\.com)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const SAFE_PATH_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,119}$/;
const ARG_RE = /^[A-Za-z0-9._:=/@,~-]{1,100}$/;

const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const lc = (s) => String(s || '').trim().toLowerCase();

/** Safe short name: lower-case letters, digits, . _ - ; max 64. '' when nothing usable is left. */
function cleanName(v) {
  const n = clip(v, 200).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/-+$/, '').slice(0, 64);
  return n;
}

/**
 * Parse a user/aminDamon supplied source. Accepts "npm:pkg", a bare npm package name, "git:https://github.com/o/r",
 * or a plain https github/gitlab URL. Returns { type, canonical, pkg } | { type, canonical, url, host, owner, repo } | null.
 */
function parseSource(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (/^url:/i.test(s)) return parseRemoteUrl(s.slice(4).trim());
  if (!s || s.length > 200) return null;
  if (/^npm:/i.test(s)) s = s.slice(4).trim();
  else if (/^git:/i.test(s)) s = s.slice(4).trim();
  // The canonical form stored in a record ("git:github.com/o/r") has no scheme; it must parse back to the same source,
  // otherwise an approved git record is refused as "unsupported source" at install time.
  if (/^(github\.com|gitlab\.com)\//i.test(s)) s = `https://${s}`;
  const m = GIT_RE.exec(s);
  if (m) {
    const host = m[1];
    const owner = m[2];
    const repo = m[3];
    if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
    return { type: 'git', host, owner, repo, url: `https://${host}/${owner}/${repo}.git`, canonical: `git:${host}/${owner}/${repo}`.toLowerCase() };
  }
  if (NPM_RE.test(s) && s.length <= 214) return { type: 'npm', pkg: s, canonical: `npm:${s}` };
  return null;
}

/**
 * A remote (streamable HTTP) MCP server address: https only, no credentials, no fragment, at most 300 characters.
 * Returns { type: 'url', url, host, canonical: 'url:<url>' } or null. Login (OAuth) is done by Claude Code, never here.
 */
function parseRemoteUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 300 || /\s/.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || !u.hostname || !/^[a-z0-9.-]+$/i.test(u.hostname)) return null;
  const url = `${u.origin}${u.pathname}${u.search}`;
  return { type: 'url', url, host: u.hostname.toLowerCase(), canonical: `url:${url}` };
}

// Names the user's values are stored under (mcp-secrets.js). Never ones that change how a process starts or loads code.
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const ENV_BLOCKED = /^(PATH|PATHEXT|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|COMSPEC|SYSTEMROOT|WINDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|SHELL|ELECTRON_.*|LD_.*|DYLD_.*|NPM_CONFIG_.*|DAMON_.*|ANTHROPIC_.*|CLAUDE_.*)$/;
const cleanEnvKeys = (raw) => [...new Set((Array.isArray(raw) ? raw : []).map((k) => String(k).trim().toUpperCase()))]
  .filter((k) => ENV_KEY_RE.test(k) && !ENV_BLOCKED.test(k)).slice(0, 8);

/** The variable a stored secret reaches the agent process under; the server config refers to it as ${...}. */
const secretVar = (server, key) => `DAMON_MCP_${String(server).toUpperCase().replace(/[^A-Z0-9]/g, '_')}_${key}`;

/** Normalise an allowlist entry; returns the canonical string or '' when invalid (no bare wildcards). */
function cleanAllowEntry(raw) {
  let s = lc(raw);
  if (!s || s.length > 300) return '';
  // A remote server host: "url:mcp.example.com" (a full https address is reduced to its host).
  if (s.startsWith('url:')) {
    const body = s.slice(4).trim();
    const host = /^https:\/\//.test(body) ? parseRemoteUrl(body)?.host : body;
    return host && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? `url:${host}` : '';
  }
  if (!/^(npm|git):/.test(s)) s = /^(https:\/\/)?(github\.com|gitlab\.com)\//.test(s) ? `git:${s.replace(/^https:\/\//, '')}` : `npm:${s}`;
  s = s.replace(/^git:https:\/\//, 'git:').replace(/\.git$/, '').replace(/\/$/, '');
  if (s.startsWith('npm:')) {
    const body = s.slice(4);
    if (/^@[a-z0-9-~][a-z0-9-._~]*\/\*$/.test(body) || NPM_RE.test(body)) return s;
    return '';
  }
  const m = /^git:(github\.com|gitlab\.com)\/([a-z0-9._-]+)\/(\*|[a-z0-9._-]+)$/.exec(s);
  if (!m || m[2] === '.' || m[2] === '..' || m[3] === '.' || m[3] === '..') return '';
  return s;
}

/** Is this parsed source covered by an allowlist entry? Exact match, or "<prefix>/*" for everything one level below. */
function isAllowed(src, allowlist) {
  if (!src) return false;
  if (src.type === 'url') return (allowlist || []).some((e) => lc(e) === `url:${src.host}`); // remote servers: per host
  const c = lc(src.canonical);
  return (allowlist || []).some((e) => {
    const entry = lc(e);
    if (!entry) return false;
    if (entry.endsWith('/*')) {
      const prefix = entry.slice(0, -1);
      const rest = c.slice(prefix.length);
      return c.startsWith(prefix) && rest.length > 0 && !rest.includes('/');
    }
    return entry === c;
  });
}

/** Allowlist entry that would cover exactly this source (what "also add to allowlist" stores). */
const allowEntryFor = (src) => (!src ? '' : src.type === 'url' ? `url:${src.host}` : src.canonical);

class InstallStore {
  /** @param {string} file absolute path of installed-mcp.json */
  constructor(file) { this.file = file; }

  _read() {
    let data = null;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (err) {
      if (err && err.code !== 'ENOENT') { try { fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch { /* keep going with defaults */ } }
    }
    const d = data && typeof data === 'object' ? data : {};
    return {
      version: 1,
      allowlist: Array.isArray(d.allowlist) ? d.allowlist.map(cleanAllowEntry).filter(Boolean) : DEFAULT_ALLOWLIST.slice(),
      records: Array.isArray(d.records) ? d.records.filter((r) => r && typeof r === 'object' && r.id) : [],
    };
  }

  /** Atomic write: temp file in the same folder, then rename. */
  _write(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  // ---- allowlist --------------------------------------------------------
  allowlist() { return this._read().allowlist; }

  addAllow(raw) {
    const e = cleanAllowEntry(raw);
    if (!e) throw new Error('Invalid allowlist entry. Use npm:<package>, npm:@scope/*, git:github.com/<owner>/<repo> or git:github.com/<owner>/*.');
    const d = this._read();
    if (d.allowlist.includes(e)) return d.allowlist;
    if (d.allowlist.length >= MAX_ALLOWLIST) throw new Error(`At most ${MAX_ALLOWLIST} allowlist entries.`);
    d.allowlist = [...d.allowlist, e];
    this._write(d);
    return d.allowlist;
  }

  removeAllow(raw) {
    const e = cleanAllowEntry(raw) || lc(raw);
    const d = this._read();
    d.allowlist = d.allowlist.filter((x) => x !== e);
    this._write(d);
    return d.allowlist;
  }

  // ---- proposals --------------------------------------------------------
  /** Validate an aminDamon-supplied proposal. Returns a safe proposal or null. */
  normalizeProposal(raw) {
    if (!raw || typeof raw !== 'object' || !KINDS.includes(raw.kind)) return null;
    let src = parseSource(raw.source);
    // A bare https address for an MCP server is a remote server (a github/gitlab repository is still refused below).
    if (raw.kind === 'mcp' && !src && /^https:\/\//i.test(String(raw.source || '').trim())) src = parseRemoteUrl(raw.source);
    const name = cleanName(raw.name);
    if (!src || !name) return null;
    if (raw.kind === 'mcp' && src.type === 'git') return null; // git MCP servers need build scripts, which are never run
    if (raw.kind === 'skill' && src.type === 'url') return null;
    let version = src.type === 'url' ? '' : clip(raw.version, 100).trim();
    if (!version || version.toLowerCase() === 'latest') version = '';
    else if (src.type === 'npm' ? !SEMVER_RE.test(version) : !REF_RE.test(version) || version.includes('..')) return null;
    const agents = [...new Set((Array.isArray(raw.agents) ? raw.agents : []).map((a) => String(a).trim()).filter((a) => /^[A-Za-z0-9_-]{1,40}$/.test(a) && !NO_INSTALL_AGENTS.includes(a)))].slice(0, 12);
    if (raw.kind === 'mcp' && !agents.length) return null; // an MCP server nobody may use makes no sense
    const p = { kind: raw.kind, name, source: src.canonical, version, reason: clip(raw.reason, 400).trim(), agents };
    if (raw.kind === 'skill') {
      p.scope = raw.scope === 'user' ? 'user' : 'project';
      if (raw.subdir != null && raw.subdir !== '') {
        const sub = String(raw.subdir).trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!SAFE_PATH_RE.test(sub) || sub.split('/').some((seg) => seg === '..' || seg === '.' || !seg)) return null;
        p.subdir = sub;
      }
    } else if (src.type === 'url') {
      p.remote = true; // registered with Claude Code; the user logs in once (OAuth), the app never sees the token
    } else {
      const envKeys = cleanEnvKeys(raw.env);
      if (envKeys.length) p.envKeys = envKeys; // only the NAMES: the user types the values in the approval dialog
      if (raw.bin != null && raw.bin !== '') {
        const bin = String(raw.bin).trim();
        if (!/^[A-Za-z0-9._@-]{1,100}$/.test(bin)) return null;
        p.bin = bin;
      }
      const args = (Array.isArray(raw.args) ? raw.args : []).map((a) => String(a)).slice(0, 8);
      if (args.some((a) => !ARG_RE.test(a) || a.includes('..'))) return null;
      if (args.length) p.args = args;
    }
    return p;
  }

  /** Put a proposal in the pending queue. Returns the stored record. */
  enqueue(proposal, ctx = {}) {
    const d = this._read();
    if (d.records.filter((r) => r.status === 'pending').length >= MAX_PENDING) throw new Error(`At most ${MAX_PENDING} installs can wait for approval.`);
    const now = Date.now();
    const rec = {
      id: uuid(),
      ...proposal,
      projectPath: proposal.kind === 'skill' && ['project', 'agent-project'].includes(proposal.scope) ? ctx.projectPath || null : null,
      status: 'pending',
      proposedBy: clip(ctx.by, 40) || 'aminDamon',
      sessionId: ctx.sessionId || null,
      taskId: ctx.taskId || null,
      createdAt: now,
      updatedAt: now,
    };
    d.records = [...d.records, rec].slice(-MAX_RECORDS);
    this._write(d);
    return rec;
  }

  get(id) { return this._read().records.find((r) => r.id === id) || null; }

  _update(id, from, patch) {
    const d = this._read();
    const cur = d.records.find((r) => r.id === id);
    if (!cur) throw new Error('Install record not found.');
    if (from && !from.includes(cur.status)) throw new Error(`Install record is ${cur.status}, expected ${from.join('/')}.`);
    const next = { ...cur, ...patch, updatedAt: Date.now() };
    d.records = d.records.map((r) => (r.id === id ? next : r));
    this._write(d);
    return next;
  }

  /** The user's approval: pending -> approved. The ONLY way a record becomes installable. */
  approve(id) {
    if (this.get(id)?.choices) throw new Error('Choose a valid skill source, employee and scope.');
    return this._update(id, ['pending'], { status: 'approved', approvedAt: Date.now() });
  }

  approveSkillChoice(id, choiceId) {
    const record = this.get(id);
    const choice = record?.choices?.find((item) => item.id === choiceId);
    if (!choice) throw new Error('Choose a valid skill source, employee and scope.');
    return this._update(id, ['pending'], { ...choice.install, choices: undefined, status: 'approved', approvedAt: Date.now() });
  }
  reject(id, status = 'rejected', note = '') { return this._update(id, ['pending', 'approved'], { status: status === 'expired' ? 'expired' : 'rejected', error: clip(note, 300) || undefined }); }
  begin(id) { return this._update(id, ['approved'], { status: 'installing', error: undefined }); }
  markInstalled(id, result) { return this._update(id, ['installing'], { status: 'installed', installedAt: Date.now(), error: undefined, result }); }
  markFailed(id, error) { return this._update(id, ['pending', 'approved', 'installing'], { status: 'failed', error: clip(error, 600) }); }
  /** Update the outcome of an installed record (health check, login state); the server config itself never changes here. */
  setHealth(id, { health, auth } = {}) {
    const cur = this.get(id);
    if (!cur || cur.status !== 'installed') throw new Error('Install record is not installed.');
    const result = { ...(cur.result || {}) };
    if (health !== undefined) result.health = health;
    if (auth !== undefined) result.auth = auth;
    return this._update(id, ['installed'], { result });
  }
  /** The installed MCP record with this server name (newest), or null. */
  installedMcp(name) {
    return this._read().records.filter((r) => r.kind === 'mcp' && r.status === 'installed' && r.name === name).pop() || null;
  }

  /** The user removed an employee's own skill (agent-skills.js): its installed record(s) move to the history as "removed". */
  markAgentSkillRemoved(agentId, name, { scope = 'agent', accountKey, projectPath = null } = {}) {
    const d = this._read();
    let n = 0;
    d.records = d.records.map((r) => {
      if (r.kind !== 'skill' || r.scope !== scope || r.status !== 'installed' || r.name !== name || r.agents?.[0] !== agentId) return r;
      if (scope !== 'agent' && r.accountKey !== accountKey) return r;
      if (scope === 'agent-project' && projectKey(r.projectPath) !== projectPath) return r;
      n += 1;
      return { ...r, status: 'removed', updatedAt: Date.now() };
    });
    if (n) this._write(d);
    return n;
  }

  /** Deduplication uses all retained records for this skill, independent of the UI history limit. */
  skillProposalState(accountKey, name) {
    const { records, allowlist } = this._read();
    const relevant = records.filter((r) => r.kind === 'skill' && r.name === name && (!r.accountKey || r.accountKey === accountKey));
    return {
      pending: relevant.filter((r) => OPEN.includes(r.status)),
      declined: relevant.filter((r) => r.status === 'rejected' || r.status === 'failed'),
      allowlist,
    };
  }

  /** After a restart nothing is waiting for an answer any more: open records become "expired". */
  expireStale() {
    const d = this._read();
    let n = 0;
    d.records = d.records.map((r) => {
      if (!OPEN.includes(r.status)) return r;
      n += 1;
      return { ...r, status: 'expired', error: 'The app was closed before this was answered.', updatedAt: Date.now() };
    });
    if (n) this._write(d);
    return n;
  }

  /** { pending, installed, history, allowlist } for the UI (history = everything else, newest first). */
  list(accountKey) {
    const d = this._read();
    const records = d.records.filter((r) => !r.accountKey || r.accountKey === accountKey);
    const byNew = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
    const view = (r) => ({ ...r, allowlisted: isAllowed(parseSource(r.source), d.allowlist) });
    return {
      pending: records.filter((r) => OPEN.includes(r.status)).sort(byNew).map(view),
      installed: records.filter((r) => r.status === 'installed').sort(byNew).map(view),
      history: records.filter((r) => !OPEN.includes(r.status) && r.status !== 'installed').sort(byNew).slice(0, 100).map(view),
      allowlist: d.allowlist,
    };
  }

  /** What the user sees in the approval dialog (extra flags next to the record). */
  describe(rec) {
    const d = this._read();
    const same = d.records.find((r) => r.id !== rec.id && r.status === 'installed' && r.kind === rec.kind && r.name === rec.name);
    return { ...rec, allowlisted: isAllowed(parseSource(rec.source), d.allowlist), alreadyInstalled: same ? { version: same.result && same.result.version, source: same.source } : null };
  }

  /** Installed MCP records granted to this agent (npm and remote). */
  mcpRecordsFor(agentId) {
    if (!agentId || NO_INSTALL_AGENTS.includes(agentId)) return [];
    return this._read().records.filter((r) => r.kind === 'mcp' && r.status === 'installed' && r.result && r.result.server
      && Array.isArray(r.agents) && r.agents.includes(agentId));
  }

  /**
   * Installed MCP servers this agent may use, as { <serverKey>: config }.
   *   npm server    -> inst_<name>: { command, args, env }; a stored secret is referenced as ${DAMON_MCP_<NAME>_<KEY>} and
   *                    its value only reaches the agent process env (mcpEnvFor), never a config file;
   *   remote server -> <name>: { type: 'http', url } under the SAME name it is registered with in Claude Code, so the
   *                    login the user did with /mcp is reused.
   */
  mcpServersFor(agentId) {
    const out = {};
    for (const r of this.mcpRecordsFor(agentId)) {
      if (r.result.remote) { out[r.name] = { ...r.result.server }; continue; }
      const server = { ...r.result.server, env: { ...(r.result.server.env || {}) } };
      for (const k of r.envKeys || []) server.env[k] = `\${${secretVar(r.name, k)}}`;
      out[`inst_${r.name.replace(/[^a-z0-9_]/g, '_')}`] = server;
    }
    return out;
  }

  /** { DAMON_MCP_<NAME>_<KEY>: value } for the agent process, from secretsOf(name) -> { KEY: value }. */
  mcpEnvFor(agentId, secretsOf) {
    const env = {};
    for (const r of this.mcpRecordsFor(agentId)) {
      if (!r.envKeys || !r.envKeys.length) continue;
      let values = {};
      try { values = secretsOf(r.name) || {}; } catch { values = {}; }
      for (const k of r.envKeys) if (values[k]) env[secretVar(r.name, k)] = values[k];
    }
    return env;
  }
}

module.exports = InstallStore;
Object.assign(module.exports, { FILE_NAME, DEFAULT_ALLOWLIST, NO_INSTALL_AGENTS, parseSource, parseRemoteUrl, cleanAllowEntry, isAllowed, allowEntryFor, cleanName, cleanEnvKeys, secretVar });
