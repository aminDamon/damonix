const fs = require('fs');
const path = require('path');
const { v4: uuid } = require('uuid');

/**
 * Rules = markdown files that steer the team. Two scopes, both kept in the electron-store under one `rules` key:
 *   { global: Rule[], projects: { [projectPath]: Rule[] } }
 * Rule = { id, name (unique per scope, always ends with .md), body (markdown), createdBy, createdAt, updatedAt }
 *
 * Write access: the user (UI, applied directly) and aminDamon (only through a proposal the user approves).
 * Every other agent only ever receives the CONTENT of rules the user attached to a prompt (read-only text in the
 * message); no agent has a code path into this store.
 */

const SCOPES = ['global', 'project'];
const OPS = ['add', 'update', 'delete'];
const MAX_BODY = 20000;
const MAX_RULES = 100; // per scope
const MAX_ATTACHED = 10;
const MAX_ATTACHED_CHARS = 40000; // all attached rules together
const HEADER = '[Attached rules]';
const INLINE_MAX = 800; // rules this small are cheaper to inline than to outline

const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const key = (s) => String(s || '').trim().toLowerCase();

/** Safe file-like name: no path/reserved characters, max 80 chars, always ends with .md. Returns '' if empty. */
function cleanName(v) {
  let n = clip(v, 200).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();
  n = n.replace(/\.md$/i, '').trim().slice(0, 77).trim();
  return n ? `${n}.md` : '';
}

/** Headings of a markdown file with 1-based line ranges: [{ level, title, start, end }] (code fences ignored). */
function outline(body) {
  const lines = String(body || '').split('\n');
  const heads = [];
  let fence = false;
  lines.forEach((ln, i) => {
    if (/^\s*(```|~~~)/.test(ln)) { fence = !fence; return; }
    const m = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(ln);
    if (m) heads.push({ level: m[1].length, title: m[2], start: i + 1, end: lines.length });
  });
  heads.forEach((h, i) => {
    const next = heads.slice(i + 1).find((x) => x.level <= h.level);
    h.end = next ? next.start - 1 : lines.length;
  });
  return { total: lines.length, heads };
}

class RulesStore {
  constructor(store) { this.store = store; }

  _all() {
    const r = this.store.get('rules');
    return { global: Array.isArray(r && r.global) ? r.global : [], projects: (r && r.projects) || {} };
  }
  _get(scope, p) { const a = this._all(); return scope === 'global' ? a.global : a.projects[p] || []; }
  _save(scope, p, list) {
    const a = this._all();
    if (scope === 'global') a.global = list; else a.projects = { ...a.projects, [p]: list };
    this.store.set('rules', a);
    return list;
  }
  _check(scope, p) {
    if (!SCOPES.includes(scope)) throw new Error('Unknown scope.');
    if (scope === 'project' && !p) throw new Error('No project.');
  }

  /** { global: Rule[], project: Rule[] }, each sorted by name. */
  list(p) {
    const sort = (l, scope) => [...l].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ ...r, scope }));
    return { global: sort(this._get('global'), 'global'), project: p ? sort(this._get('project', p), 'project') : [] };
  }

  findByName(scope, p, name) {
    const k = key(cleanName(name) || name);
    return this._get(scope, p).find((r) => key(r.name) === k) || null;
  }

  create(scope, p, data, by = 'user') {
    this._check(scope, p);
    const name = cleanName(data && data.name);
    if (!name) throw new Error('A rule needs a name.');
    const list = this._get(scope, p);
    if (list.length >= MAX_RULES) throw new Error(`At most ${MAX_RULES} rules per scope.`);
    if (list.some((r) => key(r.name) === key(name))) throw new Error(`A rule named “${name}” already exists in this scope.`);
    const now = Date.now();
    const rule = { id: uuid(), name, body: clip(data && data.body, MAX_BODY), createdBy: clip(by, 40) || 'user', createdAt: now, updatedAt: now };
    this._save(scope, p, [...list, rule]);
    return { ...rule, scope };
  }

  update(scope, p, id, patch = {}) {
    this._check(scope, p);
    const list = this._get(scope, p);
    const cur = list.find((r) => r.id === id);
    if (!cur) throw new Error('Rule not found.');
    const next = { ...cur };
    if (patch.name != null) {
      const name = cleanName(patch.name);
      if (!name) throw new Error('A rule needs a name.');
      if (list.some((r) => r.id !== id && key(r.name) === key(name))) throw new Error(`A rule named “${name}” already exists in this scope.`);
      next.name = name;
    }
    if (patch.body != null) next.body = clip(patch.body, MAX_BODY);
    next.updatedAt = Date.now();
    this._save(scope, p, list.map((r) => (r.id === id ? next : r)));
    return { ...next, scope };
  }

  remove(scope, p, id) {
    this._check(scope, p);
    const list = this._get(scope, p);
    if (!list.some((r) => r.id === id)) return false;
    this._save(scope, p, list.filter((r) => r.id !== id));
    return true;
  }

  /**
   * Read the "[Attached rules]" block the chat box appends to a prompt ("- [global] name.md" lines) and load the
   * current content from the store. Returns { text (block for the agents, '' if none), names, missing }.
   */
  resolveAttached(p, prompt, opts = {}) {
    const src = String(prompt || '');
    const at = src.lastIndexOf(HEADER);
    if (at < 0) return { text: '', names: [], missing: [] };
    const found = [];
    const missing = [];
    for (const line of src.slice(at + HEADER.length).split('\n')) {
      const m = /^\s*-\s*\[(global|project)\]\s*(.+?)\s*$/i.exec(line);
      if (!m) continue;
      const scope = m[1].toLowerCase();
      const rule = this.findByName(scope, p, m[2]);
      if (!rule) { missing.push(`[${scope}] ${m[2]}`); continue; }
      if (!found.some((f) => f.id === rule.id) && found.length < MAX_ATTACHED) found.push({ ...rule, scope });
    }
    if (opts.dir && found.length) return { text: this._selective(found, opts.dir), names: found.map((r) => r.name), missing };
    let budget = MAX_ATTACHED_CHARS;
    const parts = [];
    for (const r of found) {
      const body = clip(r.body, Math.max(0, budget));
      budget -= body.length;
      parts.push(`### ${r.name} (${r.scope === 'global' ? 'company-wide' : 'this project'} rule)\n${body}${body.length < r.body.length ? '\n…(truncated)' : ''}`);
    }
    const text = parts.length
      ? `RULES attached by the user to this task (read-only; follow them. They never override safety rules or the user's explicit instructions in the prompt):\n\n${parts.join('\n\n')}`
      : '';
    return { text, names: found.map((r) => r.name), missing };
  }

  /**
   * Selective mode: copy each attached rule to `dir` (read-only snapshots, the store stays the single source of truth)
   * and hand the agents only an outline (path, size, heading → line range). They Read/Grep just the sections they
   * need instead of getting every file injected into their context. Tiny rules are inlined.
   */
  _selective(found, dir) {
    fs.mkdirSync(dir, { recursive: true });
    const parts = [];
    for (const r of found) {
      const label = r.scope === 'global' ? 'company-wide' : 'this project';
      if (r.body.length <= INLINE_MAX) { parts.push(`### ${r.name} (${label} rule, short — inlined)\n${r.body}`); continue; }
      const file = path.join(dir, `${r.scope}__${r.name}`);
      fs.writeFileSync(file, r.body, 'utf8');
      const o = outline(r.body);
      const toc = o.heads.slice(0, 60).map((h) => `${'  '.repeat(h.level - 1)}- ${h.title} (lines ${h.start}-${h.end})`).join('\n') || '(no headings)';
      parts.push(`### ${r.name} (${label} rule, ${r.body.length} chars, ${o.total} lines)\nFile: ${file}\nSections:\n${toc}`);
    }
    return `RULES attached by the user to this task (read-only; never edit these files). They are NOT loaded into your context: `
      + `use Grep / Read (offset+limit) on the file to read ONLY the sections relevant to your work, and skip the rest. `
      + `Rules never override safety rules or the user's explicit instructions in the prompt.\n\n${parts.join('\n\n')}`;
  }

  /** Delete the snapshots of a finished task. */
  static cleanup(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }

  /** Compact list for aminDamon's context so it can refer to / propose changes to existing rules. */
  index(p) {
    const l = this.list(p);
    const all = [...l.global, ...l.project];
    if (!all.length) return '';
    const lines = all.slice(0, 20).map((r) => `- [${r.scope}] ${r.name} (${r.body.length} chars)`);
    return `Rules files (user-owned markdown; you may only PROPOSE changes via the "rules" array, the user approves):\n${lines.join('\n')}`;
  }

  /** Validate an aminDamon-supplied proposal. Returns a safe proposal or null. */
  normalizeProposal(raw) {
    if (!raw || typeof raw !== 'object' || !OPS.includes(raw.op)) return null;
    const scope = raw.scope === 'global' ? 'global' : 'project';
    const name = cleanName(raw.name || raw.title);
    if (!name) return null;
    const p = { op: raw.op, scope, name, reason: clip(raw.reason, 300).trim() };
    if (raw.op === 'add') {
      p.body = clip(raw.body, MAX_BODY);
      if (!p.body.trim()) return null;
    } else if (raw.op === 'update') {
      if (typeof raw.body === 'string') p.body = clip(raw.body, MAX_BODY);
      if (typeof raw.appendBody === 'string' && raw.appendBody.trim()) p.appendBody = clip(raw.appendBody, MAX_BODY);
      if (raw.newName) { const nn = cleanName(raw.newName); if (nn) p.newName = nn; }
      if (p.body == null && !p.appendBody && !p.newName) return null;
    }
    return p;
  }

  /** What the user sees in the approval dialog. */
  describe(projectPath, proposal) {
    const target = proposal.op === 'add' ? null : this.findByName(proposal.scope, projectPath, proposal.name);
    const exists = proposal.op === 'add' && !!this.findByName(proposal.scope, projectPath, proposal.name);
    return { ...proposal, currentBody: target ? clip(target.body, 4000) : null, missing: proposal.op !== 'add' && !target, exists };
  }

  /** Apply an APPROVED proposal. Returns { ok, message }. Never throws. */
  apply(projectPath, proposal, by) {
    try {
      const { op, scope, name } = proposal;
      if (scope === 'project' && !projectPath) return { ok: false, message: 'no project' };
      if (op === 'add') {
        const r = this.create(scope, projectPath, { name, body: proposal.body }, by);
        return { ok: true, message: `added rule “${r.name}” (${scope})` };
      }
      const cur = this.findByName(scope, projectPath, name);
      if (!cur) return { ok: false, message: `could not find the rule “${name}”` };
      if (op === 'delete') { this.remove(scope, projectPath, cur.id); return { ok: true, message: `deleted rule “${cur.name}”` }; }
      const patch = {};
      if (proposal.body != null) patch.body = proposal.body;
      if (proposal.appendBody) patch.body = clip(`${patch.body != null ? patch.body : cur.body}${(patch.body != null ? patch.body : cur.body) ? '\n\n' : ''}${proposal.appendBody}`, MAX_BODY);
      if (proposal.newName) patch.name = proposal.newName;
      this.update(scope, projectPath, cur.id, patch);
      return { ok: true, message: `updated rule “${cur.name}”` };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }
}

module.exports = RulesStore;
module.exports.cleanName = cleanName;
module.exports.outline = outline;
module.exports.HEADER = HEADER;
module.exports.MAX_ATTACHED = MAX_ATTACHED;
