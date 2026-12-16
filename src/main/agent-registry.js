'use strict';
/**
 * Dynamic agent registry. Replaces the static AGENT_IDS / TARGET_AGENTS lists as the source of truth at runtime.
 * Built-in agents come from shared/constants; aminDamon (goal mode) may register extra agents per chat
 * (sessionId), so an agent defined in one chat is invisible to every other chat.
 */
const { AGENTS, AGENT_IDS, TARGET_AGENTS } = require('../shared/constants');
const { normalizeCabinetPerms } = require('./goal-cabinet');

const ID_RE = /^[a-z][a-z0-9_-]{1,31}$/i;
const MAX_DYNAMIC_PER_SESSION = 8;
const RESERVED = new Set(['aminDamon', 'user', 'system', ...AGENT_IDS]);

class AgentRegistry {
  constructor({ builtinIds = AGENT_IDS, builtinTargets = TARGET_AGENTS } = {}) {
    this.builtinIds = [...builtinIds];
    this.builtinTargets = [...builtinTargets];
    this.dynamic = new Map(); // sessionId -> Map(id -> def)
  }

  _of(sessionId) { return this.dynamic.get(sessionId) || null; }

  /** def: { id, role?, prompt?, tools?, model?, effort? } - validated; returns the stored (frozen) copy. */
  register(sessionId, def = {}, { max = MAX_DYNAMIC_PER_SESSION } = {}) {
    if (!sessionId) throw new Error('sessionId required');
    const id = String(def.id || '').trim();
    if (!ID_RE.test(id)) throw new Error(`Invalid agent id: "${id}"`);
    if (RESERVED.has(id)) throw new Error(`Agent id "${id}" is reserved`);
    let m = this._of(sessionId);
    if (!m) { m = new Map(); this.dynamic.set(sessionId, m); }
    if (m.has(id)) throw new Error(`Agent "${id}" already registered`);
    if (m.size >= max) throw new Error(`At most ${max} custom agents per chat`);
    const stored = Object.freeze({
      id,
      role: String(def.role || id).slice(0, 80),
      prompt: String(def.prompt || '').slice(0, 20000),
      tools: Array.isArray(def.tools) ? def.tools.map(String) : [],
      model: def.model ? String(def.model) : null,
      effort: def.effort ? String(def.effort) : null,
      cabinet: normalizeCabinetPerms(def.cabinet).perms, // goal-mode cabinet grant ({read,edit,tick,add} booleans) or null
      dynamic: true,
      ...(def.founder ? { founder: true, reviews: def.reviews === true } : {}),
      ...(def.project === false ? { project: false } : {}), // one-off turns (founder explain/reflect) skip the project CLAUDE.md // a Founder-mode employee (founder-store.js), not a goal agent
    });
    m.set(id, stored);
    return stored;
  }

  unregister(sessionId, id) {
    const m = this._of(sessionId);
    const ok = !!m && m.delete(id);
    if (m && !m.size) this.dynamic.delete(sessionId);
    return ok;
  }

  clearSession(sessionId) { this.dynamic.delete(sessionId); }
  clear() { this.dynamic.clear(); }

  /** Definition of an agent (dynamic one for this chat, or the built-in static entry), or null. */
  get(sessionId, id) {
    const m = this._of(sessionId);
    if (m && m.has(id)) return m.get(id);
    return AGENTS[id] || null;
  }

  /** The dynamic (goal-mode) definition registered for this chat, or null for built-in / unknown agents. */
  dynamicDef(sessionId, id) {
    const m = this._of(sessionId);
    return (m && m.get(id)) || null;
  }

  /** Compact [{id, role}] of this chat's dynamic agents (for the router prompt). */
  describeDynamic(sessionId) {
    const m = this._of(sessionId);
    return m ? [...m.values()].map((d) => ({ id: d.id, role: d.role })) : [];
  }

  /** Cabinet grant ({read,edit,tick,add}) of a dynamic agent, or null (built-in agents never have one). */
  cabinetPerms(sessionId, id) {
    const d = this.dynamicDef(sessionId, id);
    return (d && d.cabinet) || null;
  }

  dynamicIds(sessionId) { const m = this._of(sessionId); return m ? [...m.keys()] : []; }
  ids(sessionId) { return [...this.builtinIds, ...this.dynamicIds(sessionId)]; }
  targets(sessionId) { return [...this.builtinTargets, ...this.dynamicIds(sessionId)]; }
  has(sessionId, id) { return this.builtinIds.includes(id) || this.dynamicIds(sessionId).includes(id); }
  hasTarget(sessionId, id) { return this.builtinTargets.includes(id) || this.dynamicIds(sessionId).includes(id); }
}

module.exports = { AgentRegistry, ID_RE, MAX_DYNAMIC_PER_SESSION };
