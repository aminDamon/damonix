const path = require('path');

/**
 * In-memory path locks for parallel writer agents.
 * Paths are normalised with path.resolve + toLowerCase (Windows is case-insensitive).
 * A lock on a directory conflicts with any path inside it (and vice versa).
 * Locks are all-or-nothing and re-entrant for the same agent.
 *
 * The lock key is per task: `sessionId::taskId` (or just `sessionId` when no taskId is given, the
 * legacy single-task behaviour). Releasing one task never touches another task's locks, but paths
 * held by a *different* task of the same session still conflict - two concurrent tasks must not
 * write the same file.
 *
 * Optional `scope` (the project folder): locks of DIFFERENT sessions that share a scope conflict too. This is what
 * keeps two chats of the same project from writing the same file at the same time. Without a scope, sessions stay
 * isolated from each other (legacy behaviour).
 */
const norm = (p, baseDir) => path.resolve(baseDir || process.cwd(), String(p)).toLowerCase();
const overlaps = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
const SEP = '::';
const keyOf = (sessionId, taskId) => (taskId ? `${sessionId}${SEP}${taskId}` : String(sessionId));

class FileLock {
  constructor() { this.locks = new Map(); this.scopes = new Map(); } // locks: key -> Map(normPath -> agent); scopes: key -> normalised project scope

  _keysOf(sessionId) {
    const s = String(sessionId);
    return [...this.locks.keys()].filter((k) => k === s || k.startsWith(s + SEP));
  }

  _visibleKeys(sessionId, scope) {
    const own = this._keysOf(sessionId);
    if (!scope) return own;
    return [...new Set([...own, ...[...this.locks.keys()].filter((k) => this.scopes.get(k) === scope)])];
  }

  /** Returns { ok: true } or { ok: false, conflicts: [{ path, agent, taskId?, sessionId? }] }. */
  acquire(sessionId, paths, agent, baseDir, taskId, scopeRaw) {
    const scope = scopeRaw ? norm(scopeRaw) : null;
    const wanted = [...new Set((Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p.trim()).map((p) => norm(p.trim(), baseDir)))];
    const mine = keyOf(sessionId, taskId);
    const conflicts = [];
    for (const key of this._visibleKeys(sessionId, scope)) {
      const held = this.locks.get(key);
      const sid = key.includes(SEP) ? key.slice(0, key.indexOf(SEP)) : key;
      const foreign = sid !== String(sessionId);
      for (const w of wanted) {
        for (const [p, owner] of held) {
          if ((key !== mine || owner !== agent) && overlaps(w, p)) {
            const c = { path: p, agent: owner };
            if (foreign) c.sessionId = sid;
            if (key.includes(SEP)) c.taskId = key.slice(key.indexOf(SEP) + SEP.length);
            conflicts.push(c);
          }
        }
      }
    }
    if (conflicts.length) return { ok: false, conflicts };
    if (wanted.length) {
      const held = this.locks.get(mine) || new Map();
      for (const w of wanted) held.set(w, agent);
      this.locks.set(mine, held);
      if (scope) this.scopes.set(mine, scope);
    }
    return { ok: true };
  }

  /**
   * Release what `agent` holds. With a taskId only that task's locks are touched.
   * Without a taskId the legacy key is used; with neither agent nor taskId the whole session
   * (every task) is released.
   */
  release(sessionId, agent, taskId) {
    if (agent === undefined && !taskId) {
      for (const k of this._keysOf(sessionId)) { this.locks.delete(k); this.scopes.delete(k); }
      return;
    }
    const key = keyOf(sessionId, taskId);
    const held = this.locks.get(key);
    if (!held) return;
    if (agent === undefined) { this.locks.delete(key); this.scopes.delete(key); return; }
    for (const [p, owner] of held) if (owner === agent) held.delete(p);
    if (!held.size) { this.locks.delete(key); this.scopes.delete(key); }
  }
}

module.exports = new FileLock();
module.exports.FileLock = FileLock;
