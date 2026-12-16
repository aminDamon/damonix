'use strict';
// Skills manager: lists Claude Code and Codex skills, syncs them both ways, creates skills,
// and handles per-task temporary skills.
//
// Folder layout (VERIFIED where noted):
//   Claude Code : <root>/.claude/skills/<name>/SKILL.md          (verified against real installed skills in ~/.claude/skills)
//                 <root>/.claude/skills.disabled/<name>/          (NOT an official Claude Code feature: Claude Code has no
//                                                                  per-skill off switch. It is this app's convention; Claude never
//                                                                  scans that folder, so a moved skill stops loading. Reversible.)
//   Codex       : <root>/.agents/skills/<name>/SKILL.md          (per the official Codex docs as relayed by the user; the legacy
//                 <root>/.codex/skills is read-only here)         layer is read for listing/sync source, never written)
//   <root> = home folder (scope "user") or project folder (scope "project").
//   NOTE: Codex is not installed on this machine and the official docs pages were unreachable from the sandbox
//   (DNS failure), so the Codex layout could NOT be re-verified against installed files this session.
//   Agent-private skills (scope "agent") live under <agentSkillsDir>/<agent>/<name>/SKILL.md (app data, not a CLI folder).
//
// Roles: only the user, `coding` and `aminDamon` may create / sync / toggle user- or project-wide skills.
// Any other agent may only create skills in its own private folder, and only that agent can see them.
const fs = require('fs');
const path = require('path');
const { AGENT_IDS } = require('../shared/constants');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i; // Windows device names
const SCOPES = ['user', 'project'];
const PROVIDERS = ['claude', 'codex'];
const SHARED_WRITERS = ['coding', 'aminDamon']; // agents allowed to manage shared (user/project) skills
const HEAD_BYTES = 8192;
const TEMP_LIMITS = { MAX_SKILLS: 5, MAX_BODY: 20000, MAX_DESC: 300 };
const TEMP_HEADER = '[Temporary skills]';

class SkillError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** actor: 'user' (the human, via the UI) or an agent id. Anything else is rejected. */
function assertActor(actor) {
  if (actor === undefined || actor === 'user') return 'user';
  if (typeof actor === 'string' && AGENT_IDS.includes(actor)) return actor;
  throw new SkillError('BAD_ACTOR', 'Unknown actor');
}
const canManageShared = (actor) => actor === 'user' || SHARED_WRITERS.includes(actor);
function assertShared(actor, what) {
  if (!canManageShared(actor)) throw new SkillError('FORBIDDEN', `Agent "${actor}" may not ${what} shared skills; it can only create its own private skills`);
}

function rootFor(scope, { home, projectPath }) {
  if (scope === 'user') return home;
  if (scope === 'project') {
    if (!projectPath) throw new SkillError('NO_PROJECT', 'projectPath is required for project scope');
    return projectPath;
  }
  throw new SkillError('BAD_SCOPE', 'scope must be user or project');
}

// Folders of one provider+scope. `write` is the only folder new skills are copied into.
function dirsFor(provider, root) {
  if (provider === 'claude') {
    const base = path.join(root, '.claude');
    return { write: path.join(base, 'skills'), enabled: [path.join(base, 'skills')], disabled: path.join(base, 'skills.disabled'), legacy: [] };
  }
  if (provider === 'codex') {
    const w = path.join(root, '.agents', 'skills');
    return { write: w, enabled: [w], disabled: null, legacy: [path.join(root, '.codex', 'skills')] };
  }
  throw new SkillError('BAD_PROVIDER', 'provider must be claude or codex');
}

function assertName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.endsWith('.') || RESERVED_RE.test(name)) throw new SkillError('BAD_NAME', 'Invalid skill name');
  return name;
}

function parseFrontmatter(text) {
  const out = {};
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text || '');
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(name|description):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[>|][+-]?$/.test(v)) { // YAML block scalar: indented continuation lines
      const parts = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      v = parts.join(' ');
    }
    out[kv[1]] = v.replace(/^["']|["']$/g, '');
  }
  return out;
}

/** Read at most `max` bytes and decode as UTF-8 without cutting a multi-byte character in half. */
function readHead(file, max = HEAD_BYTES) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(max);
    const n = fs.readSync(fd, buf, 0, max, 0);
    let end = n;
    if (n === max) { // possibly cut: drop a trailing incomplete sequence
      let i = n - 1;
      while (i > 0 && (buf[i] & 0xc0) === 0x80) i--; // back to the lead byte
      const lead = buf[i];
      const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
      if (n - i < need) end = i;
    }
    return buf.toString('utf8', 0, end);
  } finally { fs.closeSync(fd); }
}

function scanDir(dir, meta) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const items = [];
  for (const e of entries) {
    if (!e.isDirectory() || !NAME_RE.test(e.name)) continue;
    let text;
    try { text = readHead(path.join(dir, e.name, 'SKILL.md')); } catch { continue; }
    const fm = parseFrontmatter(text);
    items.push({ ...meta, name: e.name, title: fm.name || e.name, description: fm.description || '', dir: path.join(dir, e.name) });
  }
  return items;
}

/**
 * List skills. Items: { provider, scope, name, title, description, enabled, legacy, dir }.
 * Agent-private skills (scope "agent", provider "agent", owner) are visible to the user and to their owner only.
 */
function list(ctx, { actor } = {}) {
  actor = assertActor(actor);
  const items = [];
  for (const scope of SCOPES) {
    if (scope === 'project' && !ctx.projectPath) continue;
    const root = rootFor(scope, ctx);
    for (const provider of PROVIDERS) {
      const d = dirsFor(provider, root);
      for (const dir of d.enabled) items.push(...scanDir(dir, { provider, scope, enabled: true, legacy: false }));
      if (d.disabled) items.push(...scanDir(d.disabled, { provider, scope, enabled: false, legacy: false }));
      for (const dir of d.legacy) {
        const seen = new Set(items.filter((i) => i.provider === provider && i.scope === scope).map((i) => i.name.toLowerCase()));
        items.push(...scanDir(dir, { provider, scope, enabled: true, legacy: true }).filter((i) => !seen.has(i.name.toLowerCase())));
      }
    }
  }
  if (ctx.agentSkillsDir) {
    const owners = actor === 'user' ? AGENT_IDS : [actor];
    for (const owner of owners) items.push(...scanDir(path.join(ctx.agentSkillsDir, owner), { provider: 'agent', scope: 'agent', owner, enabled: true, legacy: false }));
  }
  return items;
}

/** Enable/disable a Claude Code skill by moving it between skills/ and skills.disabled/. */
function setEnabled({ provider, scope, name, enabled }, ctx, { actor } = {}) {
  assertShared(assertActor(actor), 'toggle');
  if (provider !== 'claude') throw new SkillError('UNSUPPORTED', 'Only Claude Code skills can be toggled');
  assertName(name);
  const d = dirsFor('claude', rootFor(scope, ctx));
  const from = path.join(enabled ? d.disabled : d.write, name);
  const to = path.join(enabled ? d.write : d.disabled, name);
  if (!fs.existsSync(from)) {
    if (fs.existsSync(to)) return { changed: false, dir: to };
    throw new SkillError('NOT_FOUND', 'Skill not found');
  }
  if (fs.existsSync(to)) throw new SkillError('EXISTS', 'A skill with this name already exists on the other side');
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  return { changed: true, dir: to };
}

function findSource(provider, scope, name, ctx) {
  const d = dirsFor(provider, rootFor(scope, ctx));
  const dirs = [...d.enabled, ...d.legacy, ...(d.disabled ? [d.disabled] : [])];
  for (const dir of dirs) {
    const p = path.join(dir, name);
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isDirectory() && fs.existsSync(path.join(p, 'SKILL.md'))) return p;
  }
  return null;
}

/**
 * Copy a skill from one provider to the other (same scope). Never writes outside the target's
 * write folder (.claude/skills or .agents/skills). Existing targets fail with EXISTS unless overwrite
 * is true; an overwrite copies to a temp sibling first so a failed copy never destroys the old skill.
 * Symlinks are skipped.
 */
function sync({ from, to, scope, name, overwrite }, ctx, { actor } = {}) {
  assertShared(assertActor(actor), 'sync');
  if (!PROVIDERS.includes(from) || !PROVIDERS.includes(to) || from === to) throw new SkillError('BAD_PROVIDER', 'from and to must be different providers');
  assertName(name);
  const src = findSource(from, scope, name, ctx);
  if (!src) throw new SkillError('NOT_FOUND', 'Source skill not found');
  const destRoot = dirsFor(to, rootFor(scope, ctx)).write;
  const dest = path.join(destRoot, name);
  const exists = fs.existsSync(dest);
  if (exists && !overwrite) throw new SkillError('EXISTS', 'Skill already exists in the target');
  fs.mkdirSync(destRoot, { recursive: true });
  const tmp = path.join(destRoot, `.${name}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.cpSync(src, tmp, { recursive: true, filter: (s) => !fs.lstatSync(s).isSymbolicLink() });
    if (exists) fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { dir: dest };
}

function buildSkillMd(name, description, body) {
  const desc = String(description || '').replace(/[\r\n]+/g, ' ').trim().slice(0, TEMP_LIMITS.MAX_DESC) || name;
  return `---\nname: ${name}\ndescription: ${desc}\n---\n\n${String(body || '').trim()}\n`;
}

/**
 * Create a skill. Targets (`target`):
 *   claude | codex  -> <root>/.claude/skills or <root>/.agents/skills (scope user|project)  [user, coding, aminDamon only]
 *   agent           -> <agentSkillsDir>/<actor>/<name>                                    [any agent, itself only]
 * Never overwrites an existing skill.
 */
function create({ target, scope, name, description, body }, ctx, { actor } = {}) {
  actor = assertActor(actor);
  assertName(name);
  if (typeof body !== 'string' || !body.trim()) throw new SkillError('BAD_BODY', 'Skill body is empty');
  if (body.length > TEMP_LIMITS.MAX_BODY) throw new SkillError('TOO_LARGE', 'Skill body is too large');
  let destRoot;
  if (target === 'agent') {
    if (actor === 'user') throw new SkillError('BAD_ACTOR', 'Private agent skills are created by the agent itself');
    if (!ctx.agentSkillsDir) throw new SkillError('NO_AGENT_DIR', 'Agent skills folder is not configured');
    destRoot = path.join(ctx.agentSkillsDir, actor);
  } else {
    assertShared(actor, 'create');
    if (!PROVIDERS.includes(target)) throw new SkillError('BAD_PROVIDER', 'target must be claude, codex or agent');
    destRoot = dirsFor(target, rootFor(scope, ctx)).write;
  }
  const dest = path.join(destRoot, name);
  if (fs.existsSync(dest)) throw new SkillError('EXISTS', 'A skill with this name already exists');
  fs.mkdirSync(dest, { recursive: true });
  try {
    fs.writeFileSync(path.join(dest, 'SKILL.md'), buildSkillMd(name, description, body), { flag: 'wx' });
  } catch (err) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw err;
  }
  return { dir: dest };
}

// ── Temporary (per-task) skills ───────────────────────────────────────────────
// The chat box appends "[Temporary skills]" followed by one JSON object per line
// ({ name, description?, body }). The main process strips the block, writes the skills to a temp dir
// for the task, tells the agents about them, and deletes the dir when the task ends. Nothing is
// ever written to a skills folder of Claude/Codex, so there is nothing to clean up if the app crashes
// except the OS temp dir.

/** Split a prompt into { prompt, skills }. Invalid lines are dropped; limits are enforced. */
function extractTemp(prompt) {
  const text = String(prompt || '');
  const at = text.lastIndexOf('\n' + TEMP_HEADER);
  if (at < 0) return { prompt: text, skills: [] };
  const tail = text.slice(at + 1 + TEMP_HEADER.length);
  const next = tail.search(/\n\n\[[A-Za-z ]+\]/); // another bracketed block (rules, files) may follow
  const block = next < 0 ? tail : tail.slice(0, next);
  const rest = next < 0 ? '' : tail.slice(next);
  const skills = [];
  const seen = new Set();
  for (const line of block.split(/\r?\n/)) {
    if (!line.trim() || skills.length >= TEMP_LIMITS.MAX_SKILLS) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o.name !== 'string' || typeof o.body !== 'string' || !o.body.trim()) continue;
    try { assertName(o.name); } catch { continue; }
    if (seen.has(o.name.toLowerCase())) continue;
    seen.add(o.name.toLowerCase());
    skills.push({ name: o.name, description: typeof o.description === 'string' ? o.description : '', body: o.body.slice(0, TEMP_LIMITS.MAX_BODY) });
  }
  return { prompt: (text.slice(0, at) + rest).replace(/\s+$/, ''), skills };
}

/** Write temp skills under `dir` and return the note agents get for this task. */
function materializeTemp(dir, skills) {
  if (!skills.length) return '';
  fs.mkdirSync(dir, { recursive: true });
  const lines = [];
  for (const s of skills) {
    const d = path.join(dir, s.name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), buildSkillMd(s.name, s.description, s.body));
    lines.push(`- ${s.name}${s.description ? ` — ${s.description.slice(0, TEMP_LIMITS.MAX_DESC)}` : ''}: ${path.join(d, 'SKILL.md')}`);
  }
  return `Temporary skills for THIS task only (read the SKILL.md of each one that applies and follow it; do not copy them into the project, they are deleted when the task ends):\n${lines.join('\n')}`;
}

function cleanupTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

module.exports = {
  list, setEnabled, sync, create, extractTemp, materializeTemp, cleanupTemp,
  parseFrontmatter, readHead, scanDir, assertName, NAME_RE, canManageShared, SkillError, PROVIDERS, SCOPES, SHARED_WRITERS, TEMP_HEADER, TEMP_LIMITS,
};
