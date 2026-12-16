'use strict';
/**
 * Founder mode: per-PROJECT state of a company that starts with aminDamon alone (main process only, pure + persistence).
 *
 * A project runs in one of two modes: 'classic' (the built-in team) or 'founder' (this file). In founder mode nobody but
 * aminDamon exists at first; aminDamon hires, edits, moves and fires employees, creates/renames/removes departments,
 * gives employees skills and MCP servers, asks the user for manual actions, and both aminDamon and every employee keep a
 * long-term memory of the project (founder-memory.js). Everything lives under the project's key, so a team built in one
 * project never shows up in another one.
 *
 * Persisted in the per-account store under `founder`: { [projectKey]: ProjectState } with
 *   ProjectState = { projectPath, enabled, createdAt, updatedAt,
 *     departments: [{ id, name, description, color, createdAt }],
 *     employees:   [Employee], alumni: [{ id, title, role, department, firedAt, reason }],
 *     director:    { brief, memory: [Memory], tasks, lastReflectTask, reflections, rev },
 *     actions:     [{ id, text, employee, status: 'open'|'done'|'dismissed', createdAt, closedAt, note }],
 *     autoTasks:   [AutoTask] (recurring work the user approved; shape and timing rules in auto-tasks.js),
 *     log:         [{ at, op, text, by }] }
 *   Employee = { id, title, role, department, prompt, tools[], model, effort, reviews, cabinet, skills[], mcp[],
 *     hiredAt, updatedAt, memory: [Memory], stats: { tasks, ok, failed, approved, changesRequested, lastTaskAt }, rev,
 *     explain: { text, lang, rev, at } | null }
 * Side effects that need files or the user (writing a SKILL.md, installing a catalog skill, proposing an MCP install) are
 * NOT done here: applyOps returns them as `effects` for index.js to run.
 */
const { AGENT_IDS } = require('../shared/constants');
const memory = require('./founder-memory');
const { normalizeCabinetPerms } = require('./goal-cabinet');
const autoTasks = require('./auto-tasks');
const { connectorFor } = require('./founder-connectors');

const STORE_KEY = 'founder';
const LIMITS = {
  EMPLOYEES: 24, DEPARTMENTS: 10, ALUMNI: 30, LOG: 200, ACTIONS: 40, OPS_PER_REPLY: 20,
  DIRECTOR_MEMORY: 60, EMPLOYEE_MEMORY: 30, BRIEF: 2500, PROMPT: 8000, ROLE: 160, TITLE: 60,
  SKILLS: 12, MCP: 8, ACTION_TEXT: 500,
};
const REFLECT_EVERY = 6; // tasks between two consolidation ("reflection") turns
const RECENT_OUTCOMES = 10; // per-employee outcome history used by the performance review (healthFlags)
const IDLE_TASKS = 12; // an employee without work for this many project tasks is flagged as idle
const TOOLS = ['Read', 'Grep', 'Glob', 'Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebSearch', 'WebFetch'];
const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/*
 * Cost policy of employees (measured: founder chats cost ~3x classic ones, Opus/high-effort hire defaults were a large
 * part of it). A hire/edit DEFAULT is capped: no Opus/Fable and no effort above medium; a heavier setting is a per-route
 * upgrade with an "upgrade_reason" (orchestrator applyPick) that lasts for that task only (founder-runtime sync).
 * Missing Claude defaults are filled by role (agent-manager founderDefaults uses the same table).
 */
const { codexTiers, missionEffort } = require('./providers/autopilot-policy');
const HEAVY_MODELS = ['claude-opus-5-5', 'claude-fable-5-2'];
const HIRE_EFFORT_CAP = 'medium';
const ROLE_DEFAULTS = {
  writer: { model: 'claude-sonnet-5-5', effort: 'medium' },
  reviewer: { model: 'claude-sonnet-5', effort: 'medium' },
  other: { model: 'claude-sonnet-5', effort: 'low' },
};
// Process-heavy catalog skills (test-first loops, "run everything before claiming done", multi-step debugging rituals,
// browser test runs). On an employee they turned a small task into dozens of turns (p90 54 turns per hand-off), so they
// are not given to employees; a short repo-specific "how to verify" skill_write replaces them.
const HEAVY_SKILLS = new Set([
  'verification-before-completion', 'test-driven-development', 'systematic-debugging', 'webapp-testing', 'receiving-code-review',
  'requesting-code-review', 'brainstorming', 'writing-plans', 'executing-plans', 'subagent-driven-development',
  'dispatching-parallel-agents', 'finishing-a-development-branch', 'using-git-worktrees', 'writing-skills',
]);
const POLICY_REV = 1; // bump to re-run _applyPolicy on every stored project once
const AREA_FILES = 20; // files of an employee's area map (recordArea)
const AREA_VERIFY = 4; // verify commands of an employee's area map
const LOAD_KEEP = 12; // turns per hand-off kept for the "slowing down" flag
const SLOW_MIN_TURNS = 25; // a recent average below this is never flagged
const roleOf = (e) => (e.reviews ? 'reviewer' : WRITE_TOOLS.some((t) => (e.tools || []).includes(t)) ? 'writer' : 'other');
/** Default {model, effort} of an employee (or registry def: {tools, reviews}) that has none of its own. */
function founderDefaults(e, provider = 'claude', catalog) {
  const role = roleOf(e || {});
  const defaults = { ...ROLE_DEFAULTS[role] };
  if (provider === 'codex') {
    const tiers = codexTiers(catalog);
    defaults.model = role === 'other' ? tiers.cheap : tiers.standard;
  }
  return defaults;
}
const effortRank = (x) => EFFORTS.indexOf(x);
const ID_RE = /^[a-z][a-z0-9_-]{1,23}$/;
const RESERVED = new Set(['amindamon', 'user', 'system', 'founder', 'reflector', 'explainer', ...AGENT_IDS.map((a) => a.toLowerCase())]);
const PALETTE = ['#3b82f6', '#10b981', '#d946ef', '#f97316', '#f43f5e', '#06b6d4', '#a3e635', '#facc15', '#8b5cf6', '#ec4899'];
const AVATARS = require('../shared/avatar-templates.json');
// Keyword -> 3D template, used when aminDamon hires without choosing an avatar.
const AVATAR_HINTS = [
  [/review|qa|quality|test|audit/i, 'reviewer'], [/secur|pentest|vuln/i, 'security'], [/devops|ops|infra|deploy|sre|server admin/i, 'operator'],
  [/writ|doc|copy|content|editor|blog/i, 'writer'], [/design|ui|ux|creative|video|motion|art/i, 'creative'], [/market|growth|seo|social|ads|sales/i, 'marketer'],
  [/research|analy|data|scien/i, 'analyst'], [/plan|architect|product|spec/i, 'architect'], [/lead|manag|head|director/i, 'manager'],
  [/support|help|answer|assist/i, 'support'], [/develop|engineer|code|program|backend|frontend|full.?stack|dev\b/i, 'engineer'],
];

/** Validate aminDamon's 3D avatar choice ({template, skin, hair, hairStyle, outfit, accessories[]}); unknown keys are refused. */
function normalizeAvatar(raw, fallbackTemplate = 'engineer') {
  if (raw == null) return null;
  if (typeof raw === 'string') raw = { template: raw };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new FounderError('BAD_AVATAR', 'avatar must be an object');
  const pick = (value, allowed, what) => {
    if (value == null || value === '') return null;
    const v = String(value).trim().toLowerCase();
    if (!allowed.includes(v)) throw new FounderError('BAD_AVATAR', `avatar ${what} "${value}" is not available (use one of: ${allowed.join(', ')})`);
    return v;
  };
  const accessories = raw.accessories == null ? [] : Array.isArray(raw.accessories) ? raw.accessories : [raw.accessories];
  return {
    template: pick(raw.template, Object.keys(AVATARS.templates), 'template') || fallbackTemplate,
    skin: pick(raw.skin, Object.keys(AVATARS.skins), 'skin'),
    hair: pick(raw.hair ?? raw.hairColor, Object.keys(AVATARS.hairColors), 'hair colour'),
    hairStyle: pick(raw.hairStyle ?? raw.hair_style, AVATARS.hairStyles, 'hair style'),
    outfit: pick(raw.outfit, Object.keys(AVATARS.outfits), 'outfit'),
    accessories: [...new Set(accessories.map((a) => pick(a, AVATARS.accessories, 'accessory')).filter(Boolean))],
  };
}

/** A stable default look for an employee aminDamon did not dress: template from its role, skin/hair from its id. */
function defaultAvatar({ id = '', title = '', role = '' }) {
  const text = `${title} ${role} ${id}`;
  const template = (AVATAR_HINTS.find(([re]) => re.test(text)) || [null, 'engineer'])[1];
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const skins = Object.keys(AVATARS.skins);
  const hairs = ['black', 'dark', 'brown', 'auburn', 'blonde', 'red', 'gray'];
  return { template, skin: skins[h % skins.length], hair: hairs[(h >>> 3) % hairs.length], hairStyle: null, outfit: null, accessories: [] };
}

const OPS = ['hire', 'edit', 'fire', 'move', 'dept_add', 'dept_rename', 'dept_remove', 'skill_add', 'skill_write', 'skill_remove', 'mcp_add', 'ask_user', 'auto_task', 'auto_task_cancel'];

const clone = (v) => JSON.parse(JSON.stringify(v));
const clip = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 32);
const normId = (v) => String(v || '').trim().toLowerCase();

class FounderError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function emptyState(projectPath, now) {
  return {
    projectPath, enabled: false, createdAt: now, updatedAt: now,
    departments: [], employees: [], alumni: [],
    director: { brief: '', memory: [], tasks: 0, lastReflectTask: 0, reflections: 0, rev: 0 },
    actions: [], autoTasks: [], log: [],
  };
}

/** Grant key used for install records (installed MCP servers are granted per agent id, app-wide): unique per project. */
function grantKey(key, employeeId) {
  const h = require('crypto').createHash('sha1').update(String(key)).digest('hex').slice(0, 8);
  return `f${h}-${employeeId}`;
}

class FounderStore {
  /** store: electron-store-like { get(key), set(key, value) } (optional); keyOf(projectPath) -> stable project key. */
  constructor({ store = null, keyOf = (p) => String(p || ''), now = () => Date.now() } = {}) {
    this.store = store;
    this.keyOf = keyOf;
    this.now = now;
    this.projects = new Map(Object.entries((store && store.get(STORE_KEY)) || {}).filter(([, v]) => v && typeof v === 'object'));
    this.listeners = new Set();
  }

  _save(key) {
    const st = this.projects.get(key);
    if (st) st.updatedAt = this.now();
    if (this.store) this.store.set(STORE_KEY, Object.fromEntries(this.projects));
    for (const fn of this.listeners) { try { fn(st ? st.projectPath : null); } catch { /* listener errors never break the store */ } }
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  _state(projectPath, create = false) {
    if (!projectPath) return null;
    const key = this.keyOf(projectPath);
    let st = this.projects.get(key);
    if (!st && create) { st = emptyState(projectPath, this.now()); this.projects.set(key, st); }
    if (st) { st.projectPath = projectPath; if (!Array.isArray(st.autoTasks)) st.autoTasks = []; }
    if (st && st.policyRev !== POLICY_REV) this._applyPolicy(key, st);
    return st ? { key, st } : null;
  }

  /**
   * One-time upgrade of a stored company to the current cost policy (POLICY_REV): hire defaults above the cap come down
   * (Opus/Fable -> Sonnet 5.5, effort high+ -> medium). Process-heavy skills are taken off by founder-runtime (it owns
   * the skill files). Runs without the user doing anything; the change is logged for aminDamon and the user.
   */
  _applyPolicy(key, st) {
    st.policyRev = POLICY_REV;
    const changed = [];
    for (const e of st.employees || []) {
      const notes = this._capDefaults(e);
      if (notes.length) { e.rev = (e.rev || 0) + 1; changed.push(`${e.id} (${notes.join(', ')})`); }
    }
    if (changed.length) this._log(st, 'policy', `Cost policy applied: hire defaults capped for ${changed.join('; ')}. Heavier settings are per-task upgrades now.`, 'system');
    if (this.store) this.store.set(STORE_KEY, Object.fromEntries(this.projects));
  }

  /** Cap an employee's DEFAULT model/effort to the policy. Mutates e; returns short notes of what changed. */
  _capDefaults(e, provider = 'claude', models) {
    const heavy = provider === 'codex' ? codexTiers(models).heavy : HEAVY_MODELS;
    const standard = provider === 'codex' ? codexTiers(models).standard : ROLE_DEFAULTS.writer.model;
    const notes = [];
    if (e.model && heavy.includes(e.model)) {
      notes.push(`model ${e.model} -> ${standard || 'account default'}`);
      e.model = standard;
    }
    if (e.effort && effortRank(e.effort) > effortRank(HIRE_EFFORT_CAP)) {
      notes.push(`effort ${e.effort} -> ${HIRE_EFFORT_CAP}`);
      e.effort = HIRE_EFFORT_CAP;
    }
    return notes;
  }

  /** Fill a missing default (Claude model ids only when the provider offers them) and cap it. Returns notes for aminDamon. */
  _policyForHire(e, { provider = 'claude', models = null, efforts = EFFORTS } = {}) {
    const def = founderDefaults(e, provider, models);
    if (!e.model && Array.isArray(models) && models.includes(def.model)) e.model = def.model;
    if (!e.effort && efforts.includes(def.effort)) e.effort = def.effort;
    const capped = this._capDefaults(e, provider, models);
    return capped.length
      ? [`${e.id}: hire default capped (${capped.join(', ')}). ${provider === 'codex' ? 'Premium models' : 'Opus/Fable'} and effort above ${HIRE_EFFORT_CAP} are per-route upgrades: put "model"/"effort" with an "upgrade_reason" on the route of the task that needs it.`]
      : [];
  }

  // ---- mode ---------------------------------------------------------------------------------------------------------
  isEnabled(projectPath) { return !!this._state(projectPath)?.st.enabled; }

  setEnabled(projectPath, enabled) {
    const { key, st } = this._state(projectPath, true);
    if (st.enabled === !!enabled) return this.get(projectPath);
    st.enabled = !!enabled;
    this._log(st, enabled ? 'mode' : 'mode', enabled ? 'Founder mode turned on: aminDamon runs the company.' : 'Switched back to the classic team. The founder company is kept and returns when founder mode is turned on again.', 'user');
    this._save(key);
    return this.get(projectPath);
  }

  /** Full state copy for the UI (null when the project was never in founder mode). */
  get(projectPath) {
    const s = this._state(projectPath);
    if (!s) return null;
    const out = clone(s.st);
    const now = this.now();
    out.autoTasks = out.autoTasks.map((t) => ({ ...t, nextRunAt: autoTasks.nextRunAt(t, now) }));
    return out;
  }

  employees(projectPath) { return clone(this._state(projectPath)?.st.employees || []); }
  employee(projectPath, id) {
    const e = this._state(projectPath)?.st.employees.find((x) => x.id === normId(id));
    return e ? clone(e) : null;
  }

  /** Registry definitions ({id, role, prompt, tools, model, effort, cabinet}) of every employee, for AgentRegistry.register. */
  registryDefs(projectPath) {
    const { employeeRules } = require('./founder-prompts'); // lazy: founder-prompts loads the skill catalog
    const st = this._state(projectPath)?.st;
    const deptName = (id) => st?.departments.find((d) => d.id === id)?.name || 'General';
    return this.employees(projectPath).map((e) => ({
      id: e.id,
      role: `${e.title}${e.role ? ` — ${e.role}` : ''}`.slice(0, 80),
      prompt: `${e.prompt}${employeeRules({ id: e.id, title: e.title, department: deptName(e.department), reviews: e.reviews, writes: WRITE_TOOLS.some((t) => e.tools.includes(t)), shell: e.tools.includes('Bash') || e.tools.includes('PowerShell') })}`,
      tools: e.tools,
      model: e.model,
      effort: e.effort,
      cabinet: e.cabinet,
      reviews: !!e.reviews,
      founder: true,
    }));
  }

  /** The employee that runs the mandatory review in this project (reviews: true), or null. */
  reviewerId(projectPath) {
    const e = this._state(projectPath)?.st.employees.find((x) => x.reviews);
    return e ? e.id : null;
  }

  grantKey(projectPath, id) { return grantKey(this.keyOf(projectPath), normId(id)); }

  // ---- staff operations (aminDamon's "staff" field) -------------------------------------------------------------------
  /**
   * Apply aminDamon's staff operations in order. Never throws for a bad op: each problem becomes a note.
   * Returns { notes: string[] (for aminDamon), summary: string[] (for the user), effects: [...], changed: { hired, fired, edited } }.
   * opts.tools = tools available on the active provider (others are dropped from a hire/edit).
   */
  applyOps(projectPath, ops, { by = 'aminDamon', provider = 'claude', tools = TOOLS, catalog = () => null, models = null, efforts = EFFORTS } = {}) {
    const out = { notes: [], summary: [], effects: [], changed: { hired: [], fired: [], edited: [] } };
    const list = Array.isArray(ops) ? ops.slice(0, LIMITS.OPS_PER_REPLY) : [];
    if (!list.length) return out;
    const { key, st } = this._state(projectPath, true);
    for (const raw of list) {
      const op = raw && typeof raw === 'object' ? String(raw.op || '').trim().toLowerCase() : '';
      try {
        if (!OPS.includes(op)) throw new FounderError('BAD_OP', `unknown op "${op || '?'}" (use ${OPS.join(', ')})`);
        this[`_op_${op}`](st, raw, out, { by, tools, catalog, provider, models, efforts });
      } catch (err) {
        out.notes.push(`${op || 'op'}${raw && raw.id ? ` ${raw.id}` : ''}: ${err.message}`);
      }
    }
    if (out.summary.length || out.effects.length) this._save(key);
    return out;
  }

  _dept(st, name, { create = false, description = '', by = 'aminDamon' } = {}) {
    const wanted = String(name || '').trim();
    if (!wanted) return null;
    const id = slug(wanted);
    let d = st.departments.find((x) => x.id === id || x.name.toLowerCase() === wanted.toLowerCase());
    if (!d && create) {
      if (st.departments.length >= LIMITS.DEPARTMENTS) throw new FounderError('LIMIT', `at most ${LIMITS.DEPARTMENTS} departments`);
      if (!id) throw new FounderError('BAD_NAME', 'department name is empty');
      d = { id, name: clip(wanted, 40), description: clip(description, 200), color: PALETTE[st.departments.length % PALETTE.length], createdAt: this.now() };
      st.departments.push(d);
      this._log(st, 'dept_add', `Department “${d.name}” created.`, by);
    }
    return d || null;
  }

  _cleanFields(raw, tools, { provider, models = null, efforts = EFFORTS } = {}) {
    const f = {};
    if (raw.title != null || raw.name != null) f.title = clip(raw.title ?? raw.name, LIMITS.TITLE);
    if (raw.role != null) f.role = clip(raw.role, LIMITS.ROLE);
    if (raw.prompt != null) f.prompt = clip(raw.prompt, LIMITS.PROMPT);
    if (raw.tools != null) {
      if (!Array.isArray(raw.tools)) throw new FounderError('BAD_TOOLS', 'tools must be a list');
      const unknown = raw.tools.map(String).filter((t) => !TOOLS.includes(t));
      if (unknown.length) throw new FounderError('BAD_TOOLS', `unknown tools: ${unknown.join(', ')} (allowed: ${TOOLS.join(', ')})`);
      f.tools = [...new Set(raw.tools.map(String).filter((t) => tools.includes(t)))];
    }
    if (raw.model !== undefined) {
      f.model = raw.model ? clip(raw.model, 80) : null;
      if (f.model && Array.isArray(models) && models.length && !models.includes(f.model)) throw new FounderError('BAD_MODEL', `model "${f.model}" is not available (use one of: ${models.join(', ')}, or omit it)`);
    }
    if (raw.effort !== undefined) {
      const effort = missionEffort(provider, raw.effort);
      f.effort = effort && efforts.includes(effort) ? effort : null;
    }
    if (raw.reviews !== undefined) f.reviews = raw.reviews === true;
    if (raw.cabinet !== undefined) f.cabinet = normalizeCabinetPerms(raw.cabinet).perms;
    if (raw.avatar !== undefined) f.avatar = normalizeAvatar(raw.avatar);
    return f;
  }

  _op_hire(st, raw, out, { by, tools, provider, models, efforts }) {
    const id = normId(raw.id);
    if (!ID_RE.test(id)) throw new FounderError('BAD_ID', 'id must be 2-24 chars: lower-case letter first, then letters, digits, _ or -');
    if (RESERVED.has(id)) throw new FounderError('RESERVED', `"${id}" is reserved (built-in agent name)`);
    if (st.employees.some((e) => e.id === id)) throw new FounderError('EXISTS', `"${id}" already works here (use op "edit")`);
    if (st.employees.length >= LIMITS.EMPLOYEES) throw new FounderError('LIMIT', `at most ${LIMITS.EMPLOYEES} employees per project`);
    const f = this._cleanFields(raw, tools, { provider, models, efforts });
    if (!f.role) throw new FounderError('BAD_ROLE', 'role is required (one line)');
    if (!f.prompt || f.prompt.length < 40) throw new FounderError('BAD_PROMPT', 'prompt is required (real instructions, at least 40 chars)');
    const dept = this._dept(st, raw.department || 'General', { create: true, by });
    const now = this.now();
    // A rehire of a former employee keeps what it had learned.
    const alum = st.alumni.find((a) => a.id === id);
    const e = {
      id, title: f.title || id, role: f.role, department: dept.id, prompt: f.prompt,
      tools: f.tools || ['Read', 'Grep', 'Glob'].filter((t) => tools.includes(t)),
      model: f.model ?? null, effort: f.effort ?? null, reviews: !!f.reviews, cabinet: f.cabinet ?? null,
      avatar: f.avatar || defaultAvatar({ id, title: f.title, role: f.role }),
      skills: [], mcp: [], hiredAt: now, updatedAt: now,
      memory: alum && Array.isArray(alum.memory) ? alum.memory : [],
      ...(alum && alum.area ? { area: alum.area } : {}),
      stats: { tasks: 0, ok: 0, failed: 0, approved: 0, changesRequested: 0, lastTaskAt: null }, rev: 1, explain: null,
      recent: [], hiredTaskNo: st.director.tasks,
    };
    out.notes.push(...this._policyForHire(e, { provider, models, efforts }));
    if (e.reviews) for (const other of st.employees) other.reviews = false; // one reviewer at a time
    if (alum) st.alumni = st.alumni.filter((a) => a.id !== id);
    st.employees.push(e);
    const reason = clip(raw.reason, 200);
    this._log(st, 'hire', `Hired ${e.id} (${e.title}) in ${dept.name}${reason ? ` — ${reason}` : ''}.`, by);
    out.summary.push(`👔 Hired **${e.id}** — ${e.title} (${dept.name})`);
    out.changed.hired.push(e.id);
    if (WRITE_TOOLS.some((t) => e.tools.includes(t)) && !e.prompt.includes('CHANGES:')) {
      out.notes.push(`${e.id} can write files: tell it (op "edit", prompt) to end replies with a "CHANGES:" list so its work can be reviewed.`);
    }
  }

  _need(st, raw) {
    const id = normId(raw.id ?? raw.employee);
    const e = st.employees.find((x) => x.id === id);
    if (!e) throw new FounderError('NO_EMPLOYEE', `no employee "${id}" in this project`);
    return e;
  }

  _op_edit(st, raw, out, { by, tools, provider, models, efforts }) {
    const e = this._need(st, raw);
    const f = this._cleanFields(raw, tools, { provider, models, efforts });
    if (raw.prompt_append) f.prompt = clip(`${f.prompt ?? e.prompt}\n\n${clip(raw.prompt_append, 2000)}`, LIMITS.PROMPT);
    if (raw.department) f.department = this._dept(st, raw.department, { create: true, by }).id;
    // The same cap as a hire: a heavier DEFAULT is refused (capped); a per-route upgrade is the way to use it.
    const capped = this._capDefaults(f, provider, models);
    if (capped.length) out.notes.push(`${e.id}: hire default capped (${capped.join(', ')}). Use a per-route upgrade with an "upgrade_reason" for the task that needs it.`);
    const changed = Object.keys(f).filter((k) => JSON.stringify(f[k]) !== JSON.stringify(e[k]));
    if (!changed.length) throw new FounderError('NO_CHANGE', 'nothing to change');
    if (f.reviews) for (const other of st.employees) other.reviews = false;
    Object.assign(e, f, { updatedAt: this.now(), rev: (e.rev || 0) + 1 });
    this._log(st, 'edit', `Updated ${e.id}: ${changed.join(', ')}.`, by);
    out.summary.push(`✏️ Updated **${e.id}** (${changed.join(', ')})`);
    out.changed.edited.push(e.id);
  }

  _op_fire(st, raw, out, { by }) {
    const e = this._need(st, raw);
    st.employees = st.employees.filter((x) => x.id !== e.id);
    const reason = clip(raw.reason, 200);
    st.alumni = [{ id: e.id, title: e.title, role: e.role, department: e.department, firedAt: this.now(), reason, memory: e.memory, ...(e.area ? { area: e.area } : {}) }, ...st.alumni.filter((a) => a.id !== e.id)].slice(0, LIMITS.ALUMNI);
    this._log(st, 'fire', `Let ${e.id} (${e.title}) go${reason ? ` — ${reason}` : ''}.`, by);
    out.summary.push(`🚪 Let go **${e.id}**${reason ? ` — ${reason}` : ''}`);
    out.changed.fired.push(e.id);
    out.effects.push({ type: 'employee_gone', employee: e.id, skills: e.skills, mcp: e.mcp });
  }

  _op_move(st, raw, out, { by }) {
    const e = this._need(st, raw);
    const d = this._dept(st, raw.department, { create: true, by });
    if (!d) throw new FounderError('BAD_DEPT', 'department is required');
    if (e.department === d.id) throw new FounderError('NO_CHANGE', `${e.id} is already in ${d.name}`);
    e.department = d.id;
    e.updatedAt = this.now();
    this._log(st, 'move', `Moved ${e.id} to ${d.name}.`, by);
    out.summary.push(`↪️ Moved **${e.id}** to ${d.name}`);
  }

  _op_dept_add(st, raw, out, { by }) {
    const name = raw.name ?? raw.department;
    if (this._dept(st, name)) throw new FounderError('EXISTS', `department "${name}" already exists`);
    const d = this._dept(st, name, { create: true, description: raw.description, by });
    if (raw.color && /^#[0-9a-f]{6}$/i.test(raw.color)) d.color = raw.color;
    out.summary.push(`🏢 New department **${d.name}**`);
  }

  _op_dept_rename(st, raw, out, { by }) {
    const d = this._dept(st, raw.name ?? raw.department ?? raw.id);
    if (!d) throw new FounderError('NO_DEPT', `no department "${raw.name ?? raw.department ?? raw.id}"`);
    const to = clip(raw.to ?? raw.new_name, 40);
    if (!to) throw new FounderError('BAD_NAME', '"to" (new name) is required');
    if (this._dept(st, to) && this._dept(st, to) !== d) throw new FounderError('EXISTS', `department "${to}" already exists`);
    const old = d.name;
    d.name = to;
    if (raw.description != null) d.description = clip(raw.description, 200);
    this._log(st, 'dept_rename', `Department “${old}” renamed to “${to}”.`, by);
    out.summary.push(`🏢 Department ${old} → **${to}**`);
  }

  _op_dept_remove(st, raw, out, ctx) {
    const d = this._dept(st, raw.name ?? raw.department ?? raw.id);
    if (!d) throw new FounderError('NO_DEPT', `no department "${raw.name ?? raw.department ?? raw.id}"`);
    const members = st.employees.filter((e) => e.department === d.id);
    if (members.length) {
      if (raw.fire_members === true) {
        for (const m of members) this._op_fire(st, { id: m.id, reason: `department ${d.name} closed` }, out, ctx);
      } else {
        const target = raw.move_to ? this._dept(st, raw.move_to, { create: true, by: ctx.by }) : this._dept(st, 'General', { create: true, by: ctx.by });
        if (target.id === d.id) throw new FounderError('BAD_DEPT', 'cannot move members into the department being removed');
        for (const m of members) m.department = target.id;
        out.summary.push(`↪️ ${members.map((m) => m.id).join(', ')} moved to ${target.name}`);
      }
    }
    st.departments = st.departments.filter((x) => x.id !== d.id);
    this._log(st, 'dept_remove', `Department “${d.name}” closed.`, ctx.by);
    out.summary.push(`🏚️ Closed department **${d.name}**`);
  }

  _op_skill_add(st, raw, out, { by, catalog }) {
    const e = this._need(st, raw);
    if (!e.tools.includes('Read') && !e.tools.includes('Bash')) throw new FounderError('NO_TOOLS', `${e.id} needs Read (or Bash) to open a skill`);
    const name = clip(raw.skill ?? raw.name, 64);
    const entry = catalog(name);
    if (!entry) throw new FounderError('NO_SKILL', `"${name}" is not in the skill catalog (or write one with op "skill_write")`);
    if (HEAVY_SKILLS.has(entry.name)) {
      throw new FounderError('HEAVY_SKILL', `"${entry.name}" is a process-heavy skill (long test/verify/debug loops) and is not given to employees. Write a short playbook for this repo instead (skill_write, e.g. "verify-${roleOf(e) === 'writer' ? 'changes' : 'work'}"): the exact narrow commands that check this area.`);
    }
    if (e.skills.includes(entry.name)) throw new FounderError('EXISTS', `${e.id} already has skill "${entry.name}"`);
    if (e.skills.length >= LIMITS.SKILLS) throw new FounderError('LIMIT', `at most ${LIMITS.SKILLS} skills per employee`);
    out.effects.push({ type: 'skill_install', employee: e.id, skill: entry.name });
    this._log(st, 'skill_add', `Installing catalog skill “${entry.name}” for ${e.id}.`, by);
  }

  _op_skill_write(st, raw, out, { by }) {
    const e = this._need(st, raw);
    if (!e.tools.includes('Read') && !e.tools.includes('Bash')) throw new FounderError('NO_TOOLS', `${e.id} needs Read (or Bash) to open a skill`);
    const name = String(raw.skill ?? raw.name ?? '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(name)) throw new FounderError('BAD_NAME', 'skill name: 2-48 chars, lower-case letters, digits and -');
    const description = clip(raw.description, 300);
    const body = clip(raw.body ?? raw.content, 12000);
    if (description.length < 15) throw new FounderError('BAD_SKILL', 'description is required (when to use it, one sentence)');
    if (body.length < 80) throw new FounderError('BAD_SKILL', 'body is required (the actual playbook, markdown)');
    if (!e.skills.includes(name) && e.skills.length >= LIMITS.SKILLS) throw new FounderError('LIMIT', `at most ${LIMITS.SKILLS} skills per employee`);
    out.effects.push({ type: 'skill_write', employee: e.id, skill: name, description, body });
    this._log(st, 'skill_write', `${e.skills.includes(name) ? 'Rewrote' : 'Wrote'} skill “${name}” for ${e.id}.`, by);
  }

  _op_skill_remove(st, raw, out, { by }) {
    const e = this._need(st, raw);
    const name = String(raw.skill ?? raw.name ?? '').trim();
    if (!e.skills.includes(name)) throw new FounderError('NO_SKILL', `${e.id} has no skill "${name}"`);
    out.effects.push({ type: 'skill_remove', employee: e.id, skill: name });
    this._log(st, 'skill_remove', `Removing skill “${name}” from ${e.id}.`, by);
  }

  _op_mcp_add(st, raw, out, { by, provider }) {
    const e = this._need(st, raw);
    if (e.mcp.length >= LIMITS.MCP) throw new FounderError('LIMIT', `at most ${LIMITS.MCP} MCP servers per employee`);
    const name = String(raw.server ?? raw.name ?? '').trim();
    // A known remote connector (ElevenLabs, invideo): no install, it reuses the user's own login (founder-connectors.js).
    const connector = connectorFor(name, raw.source);
    if (provider === 'codex' && (connector || /^url:|^https:/i.test(raw.source || ''))) {
      out.notes.push(`${name} for ${e.id}: use an available Codex tool or continue without this Claude-login connector.`);
      return;
    }
    if (connector) {
      if (e.mcp.includes(connector.name)) throw new FounderError('HAS_MCP', `${e.id} already has ${connector.name}`);
      out.effects.push({ type: 'connector_grant', employee: e.id, name: connector.name });
      this._log(st, 'mcp_add', `Gave ${e.id} the ${connector.label} connector.`, by);
      return;
    }
    if (!name || !raw.source) throw new FounderError('BAD_MCP', 'name and source (npm:<package>, url:https://<remote server>, or "connector" for elevenlabs/invideo) are required');
    out.effects.push({
      type: 'mcp_propose', employee: e.id,
      proposal: { kind: 'mcp', name, source: String(raw.source), version: raw.version || '', bin: raw.bin, args: raw.args, env: raw.env, reason: clip(raw.reason || `For ${e.id} (${e.title})`, 400) },
      userAction: clip(raw.user_action, LIMITS.ACTION_TEXT),
    });
    this._log(st, 'mcp_add', `Asked the user to approve MCP server “${name}” for ${e.id} (not installed until the app confirms it).`, by);
  }

  _op_ask_user(st, raw, out, { by }) {
    const text = clip(raw.text ?? raw.action, LIMITS.ACTION_TEXT);
    if (text.length < 8) throw new FounderError('BAD_ACTION', 'text is required (what exactly the user must do)');
    const employee = raw.employee ? normId(raw.employee) : null;
    this.addAction(st, { text, employee }, by);
    out.summary.push(`🙋 Action needed from you: ${text}`);
  }

  // ---- auto tasks (scheduled work; the user approves every new task and every change) ------------------------------
  _op_auto_task(st, raw, out, { by }) {
    const now = this.now();
    const id = raw.id ? normId(raw.id) : null;
    const existing = id ? st.autoTasks.find((t) => t.id === id) : null;
    if (id && !existing) throw new FounderError('NO_AUTO_TASK', `no auto task "${id}" (omit id to propose a new one)`);
    const f = autoTasks.sanitize(raw, { now });
    const when = autoTasks.describe(f);
    if (existing && existing.status === 'proposed') {
      Object.assign(existing, f, { updatedAt: now }); // still waiting for the user: just revise the proposal
      this._log(st, 'auto_task', `Revised the proposed auto task “${f.title}” (${when}).`, by);
      out.summary.push(`⏰ Auto task proposal updated: ${f.title} — ${when} (waiting for your approval)`);
      return;
    }
    if (existing) {
      existing.proposal = { ...f, at: now }; // the approved version keeps running until the user approves the change
      existing.updatedAt = now;
      this._log(st, 'auto_task', `Proposed a change to auto task “${existing.title}” (${when}).`, by);
      out.summary.push(`⏰ Change proposed for auto task “${existing.title}” — ${when} (waiting for your approval)`);
      return;
    }
    const t = {
      id: `at${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...f, status: 'proposed', proposal: null, by,
      createdAt: now, updatedAt: now, activeSince: null, completedAt: null, done: {}, runCount: 0, manual: null, retry: null, runs: [], waiting: null,
    };
    st.autoTasks.push(t);
    this._log(st, 'auto_task', `Proposed auto task “${f.title}” (${when}).`, by);
    out.summary.push(`⏰ New auto task proposed: ${f.title} — ${when} (approve it in the Auto tasks panel)`);
  }

  _op_auto_task_cancel(st, raw, out, { by }) {
    const id = normId(raw.id);
    const t = st.autoTasks.find((x) => x.id === id);
    if (!t) throw new FounderError('NO_AUTO_TASK', `no auto task "${raw.id || ''}"`);
    st.autoTasks = st.autoTasks.filter((x) => x !== t);
    const why = clip(raw.reason, 200);
    this._log(st, 'auto_task', `Stopped auto task “${t.title}”${why ? ` — ${why}` : ''}.`, by);
    out.summary.push(`⏰ Auto task stopped: ${t.title}`);
  }

  /** The user's decision on an auto task: approve | reject | pause | resume | run_now | cancel_run_now | delete. */
  decideAutoTask(projectPath, id, decision) {
    const s = this._state(projectPath);
    const t = s?.st.autoTasks.find((x) => x.id === id);
    if (!t) throw new FounderError('NO_AUTO_TASK', 'Unknown auto task.');
    const now = this.now();
    const log = (text) => this._log(s.st, 'auto_task', text, 'user');
    const activate = () => Object.assign(t, { status: 'active', activeSince: now, completedAt: null, waiting: null });
    if (decision === 'approve') {
      if (t.status === 'proposed') {
        activate();
        Object.assign(t, { done: {}, runCount: 0, retry: null });
        log(`Approved auto task “${t.title}”.`);
      } else if (t.proposal) {
        const { at: _at, ...f } = t.proposal;
        const wasCompleted = t.status === 'completed';
        Object.assign(t, f, { proposal: null });
        if (t.status === 'active') t.activeSince = now; // the new schedule counts from now; nothing earlier is made up
        if (wasCompleted) { activate(); Object.assign(t, { runCount: 0, retry: null }); } // a new plan for a finished task starts it again
        log(`Approved the change to auto task “${t.title}”.`);
      } else throw new FounderError('NOTHING_TO_APPROVE', 'Nothing waits for approval.');
    } else if (decision === 'reject') {
      if (t.status === 'proposed') { s.st.autoTasks = s.st.autoTasks.filter((x) => x !== t); log(`Rejected the proposed auto task “${t.title}”.`); }
      else if (t.proposal) { t.proposal = null; log(`Rejected the change to auto task “${t.title}”.`); }
      else throw new FounderError('NOTHING_TO_REJECT', 'Nothing waits for approval.');
    } else if (decision === 'pause') {
      if (t.status !== 'active') throw new FounderError('BAD_STATE', 'Only an active auto task can be paused.');
      Object.assign(t, { status: 'paused', waiting: null, retry: null });
      log(`Paused auto task “${t.title}”.`);
    } else if (decision === 'resume') {
      if (t.status !== 'paused') throw new FounderError('BAD_STATE', 'Only a paused auto task can be resumed.');
      activate(); // runs missed while paused are not made up (one-time runs still run, late)
      log(`Resumed auto task “${t.title}”.`);
    } else if (decision === 'run_now') {
      if (t.status === 'proposed') throw new FounderError('BAD_STATE', 'Approve the auto task before running it.');
      if (t.manual) throw new FounderError('BAD_STATE', 'A run is already queued.');
      if ((t.runs || []).some((r) => r.status === 'running')) throw new FounderError('BAD_STATE', 'A run of this task is in progress.');
      t.manual = { at: now };
      log(`Started an extra run of auto task “${t.title}”.`);
    } else if (decision === 'cancel_run_now') {
      if (!t.manual) throw new FounderError('BAD_STATE', 'No run is queued.');
      t.manual = null;
      t.waiting = null;
      log(`Cancelled the queued run of auto task “${t.title}”.`);
    } else if (decision === 'delete') {
      s.st.autoTasks = s.st.autoTasks.filter((x) => x !== t);
      log(`Deleted auto task “${t.title}”.`);
    } else throw new FounderError('BAD_DECISION', 'Invalid decision.');
    t.updatedAt = now;
    this._save(s.key);
    return clone(t);
  }

  /** Every auto task the runner must look at: active ones, plus any with a queued "run now" (all founder projects). */
  activeAutoTasks() {
    const out = [];
    for (const st of this.projects.values()) {
      if (!st || !st.enabled || !Array.isArray(st.autoTasks)) continue;
      for (const t of st.autoTasks) if (t.status === 'active' || (t.manual && t.status !== 'proposed')) out.push({ projectPath: st.projectPath, task: clone(t) });
    }
    return out;
  }

  _autoTask(projectPath, id) {
    const s = this._state(projectPath);
    const t = s?.st.autoTasks.find((x) => x.id === id);
    return t ? { s, t } : null;
  }

  _autoRun(t, slot, fields) {
    const now = this.now();
    const run = {
      at: now, slot: slot.key, time: slot.time, scheduledFor: slot.occurrence, kind: slot.manual ? 'manual' : slot.attempt ? 'retry' : 'scheduled',
      attempt: slot.attempt || 0, sessionId: null, status: 'running', error: null, delayedMin: Math.max(0, Math.round((now - slot.occurrence) / 60000)), endedAt: null, ...fields,
    };
    t.runs = [run, ...(t.runs || [])].slice(0, autoTasks.LIMITS.RUNS);
    return run;
  }

  /** After a failed or interrupted run: queue a retry when the task allows one. */
  _autoRetry(t, run) {
    if (run.kind === 'manual' || t.status !== 'active' || !t.retries || (run.attempt || 0) >= t.retries) return false;
    const delay = (t.retryAfterMin || autoTasks.LIMITS.RETRY_AFTER_MIN) * 60000;
    t.retry = { key: run.slot, time: run.time || run.slot, occurrence: run.scheduledFor, attempt: (run.attempt || 0) + 1, at: this.now() + delay };
    return true;
  }

  _autoComplete(st, t, why) {
    Object.assign(t, { status: 'completed', completedAt: this.now(), waiting: null });
    this._log(st, 'auto_task', `Auto task “${t.title}” completed (${why}).`, 'system');
  }

  setAutoTaskWaiting(projectPath, id, waiting) {
    const f = this._autoTask(projectPath, id);
    if (!f) return;
    f.t.waiting = waiting || null;
    this._save(f.s.key);
  }

  /** A run of a slot started (sessionId null when the chat could not even be created): the slot is consumed. */
  autoTaskBegan(projectPath, id, slot, sessionId) {
    const f = this._autoTask(projectPath, id);
    if (!f) return;
    if (slot.manual) f.t.manual = null;
    else if (slot.attempt) f.t.retry = null;
    else {
      f.t.done = { ...(f.t.done || {}), [slot.key]: slot.occurrence };
      f.t.runCount = (f.t.runCount || 0) + 1;
    }
    this._autoRun(f.t, slot, { sessionId: sessionId || null });
    f.t.waiting = null;
    this._save(f.s.key);
  }

  autoTaskFinished(projectPath, id, slot, { ok, error } = {}) {
    const f = this._autoTask(projectPath, id);
    if (!f) return;
    const run = (f.t.runs || []).find((r) => r.slot === slot.key && r.scheduledFor === slot.occurrence && r.status === 'running');
    if (!run) return;
    run.status = ok ? 'ok' : 'error';
    run.error = ok ? null : clip(error || 'failed', 300);
    run.endedAt = this.now();
    if (!ok) this._autoRetry(f.t, run);
    const why = autoTasks.finishedReason(f.t, this.now());
    if (why) this._autoComplete(f.s.st, f.t, why);
    this._save(f.s.key);
  }

  /** The slot came due too late (skipIfLateMin): it is dropped and recorded as skipped. */
  autoTaskSkipped(projectPath, id, slot, lateMin) {
    const f = this._autoTask(projectPath, id);
    if (!f) return;
    f.t.done = { ...(f.t.done || {}), [slot.key]: slot.occurrence };
    this._autoRun(f.t, slot, { status: 'skipped', error: `more than ${f.t.skipIfLateMin} min late (${lateMin} min)`, endedAt: this.now() });
    f.t.waiting = null;
    const why = autoTasks.finishedReason(f.t, this.now());
    if (why) this._autoComplete(f.s.st, f.t, why);
    this._save(f.s.key);
  }

  /** The runner found that an active task has nothing left to run. */
  autoTaskComplete(projectPath, id) {
    const f = this._autoTask(projectPath, id);
    if (!f) return;
    const why = autoTasks.finishedReason(f.t, this.now());
    if (!why) return;
    this._autoComplete(f.s.st, f.t, why);
    this._save(f.s.key);
  }

  /** After an app restart, a run still marked 'running' was cut off (and is retried when the task allows it). */
  interruptAutoRuns() {
    for (const [key, st] of this.projects) {
      let dirty = false;
      for (const t of st.autoTasks || []) {
        for (const r of t.runs || []) {
          if (r.status !== 'running') continue;
          r.status = 'interrupted';
          dirty = true;
          if (!t.retry) this._autoRetry(t, r);
        }
      }
      if (dirty) this._save(key);
    }
  }


  addAction(st, { text, employee = null }, by = 'aminDamon') {
    const open = st.actions.filter((a) => a.status === 'open');
    if (open.some((a) => memory.similarity(a.text, text) >= 0.8)) return null; // the same request is already open
    const a = { id: `a${this.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text, employee, status: 'open', createdAt: this.now(), closedAt: null, note: '' };
    st.actions = [a, ...st.actions].slice(0, LIMITS.ACTIONS);
    this._log(st, 'ask_user', `Asked the user: ${text}`, by);
    return a;
  }

  /** Record a manual user action request outside applyOps (e.g. an MCP server that needs a token). */
  requestAction(projectPath, text, employee = null) {
    const { key, st } = this._state(projectPath, true);
    const a = this.addAction(st, { text: clip(text, LIMITS.ACTION_TEXT), employee });
    if (a) this._save(key);
    return a ? clone(a) : null;
  }

  /** The user marks an action done/dismissed (optionally with a note aminDamon will read). */
  closeAction(projectPath, id, status, note = '') {
    const s = this._state(projectPath);
    const a = s?.st.actions.find((x) => x.id === id);
    if (!a) throw new FounderError('NO_ACTION', 'Unknown action.');
    if (!['done', 'dismissed', 'open'].includes(status)) throw new FounderError('BAD_STATUS', 'Invalid status.');
    a.status = status;
    a.closedAt = status === 'open' ? null : this.now();
    a.note = clip(note, 300);
    a.seen = false; // aminDamon hears about it in the next task
    this._log(s.st, 'action', `User marked “${a.text.slice(0, 60)}” as ${status}.`, 'user');
    this._save(s.key);
    return clone(a);
  }

  /** Effects of applyOps that finished (index.js): keep the employee's skills / mcp lists in sync. */
  recordSkill(projectPath, employeeId, name, present) {
    const s = this._state(projectPath);
    const e = s?.st.employees.find((x) => x.id === employeeId);
    if (!e) return;
    e.skills = present ? [...new Set([...e.skills, name])] : e.skills.filter((n) => n !== name);
    e.rev = (e.rev || 0) + 1;
    this._save(s.key);
  }

  /**
   * Training that makes an employee FASTER, not only more careful: its "area" = the files it changed (from its CHANGES
   * lists, most used first) and the commands it verified them with (its VERIFY: lines). Shown to it on every task
   * (employeeMemoryNote), so it starts from the right files instead of exploring the repo again.
   */
  recordArea(projectPath, id, { files = [], verify = [] } = {}) {
    const s = this._state(projectPath);
    const e = s?.st.employees.find((x) => x.id === normId(id));
    if (!e || (!files.length && !verify.length)) return;
    const now = this.now();
    const merge = (list, keys, keyName, cap) => {
      const out = Array.isArray(list) ? list.map((x) => ({ ...x })) : [];
      for (const raw of keys) {
        const k = clip(raw, keyName === 'path' ? 200 : 300);
        if (!k) continue;
        const hit = out.find((x) => x[keyName] === k);
        if (hit) { hit.n = (hit.n || 1) + 1; hit.at = now; } else out.push({ [keyName]: k, n: 1, at: now });
      }
      // most used first, then most recent; the cap drops the stalest rarely-used entries
      return out.sort((a, b) => (b.n - a.n) || (b.at - a.at)).slice(0, cap);
    };
    const area = e.area && typeof e.area === 'object' ? e.area : {};
    e.area = {
      files: merge(area.files, [...new Set(files)], 'path', AREA_FILES),
      verify: merge(area.verify, [...new Set(verify)], 'cmd', AREA_VERIFY),
    };
    this._save(s.key);
  }

  /** Turns one hand-off of an employee took (usage event): feeds the "slowing down" health flag. */
  recordTurns(projectPath, id, turns) {
    const n = Math.round(Number(turns));
    if (!(n > 0)) return;
    const s = this._state(projectPath);
    const e = s?.st.employees.find((x) => x.id === normId(id));
    if (!e) return;
    e.load = [...(Array.isArray(e.load) ? e.load : []), n].slice(-LOAD_KEEP);
    this._save(s.key);
  }

  /** A system event in the company log (e.g. the cost policy took a skill off an employee). */
  note(projectPath, text) {
    const s = this._state(projectPath);
    if (!s) return;
    this._log(s.st, 'policy', text, 'system');
    this._save(s.key);
  }

  recordMcp(projectPath, employeeId, name) {
    const s = this._state(projectPath);
    const e = s?.st.employees.find((x) => x.id === employeeId);
    if (!e || e.mcp.includes(name)) return;
    e.mcp.push(name);
    this._log(s.st, 'mcp', `MCP server “${name}” is connected to ${e.id}.`, 'user');
    this._save(s.key);
  }

  /** The user fires an employee from the UI. */
  fire(projectPath, id, reason = 'let go by the user') {
    const out = this.applyOps(projectPath, [{ op: 'fire', id, reason }], { by: 'user' });
    if (out.notes.length) throw new FounderError('FIRE_FAILED', out.notes[0]);
    return out;
  }

  // ---- training -----------------------------------------------------------------------------------------------------
  /** aminDamon's own lessons about the project. */
  learnDirector(projectPath, lessons, source = null) {
    const s = this._state(projectPath, true);
    const r = memory.remember(s.st.director.memory, lessons, { cap: LIMITS.DIRECTOR_MEMORY, now: this.now(), source });
    if (!r.added && !r.reinforced) return r;
    s.st.director.memory = r.list;
    s.st.director.rev = (s.st.director.rev || 0) + 1;
    this._save(s.key);
    return r;
  }

  /** An employee's lessons (its own LEARNED: lines, or coaching from aminDamon). */
  learnEmployee(projectPath, id, lessons, source = null) {
    const s = this._state(projectPath);
    const e = s?.st.employees.find((x) => x.id === normId(id));
    if (!e) return null;
    const r = memory.remember(e.memory, lessons, { cap: LIMITS.EMPLOYEE_MEMORY, now: this.now(), source });
    if (!r.added && !r.reinforced) return r;
    e.memory = r.list;
    e.rev = (e.rev || 0) + 1;
    this._save(s.key);
    return r;
  }

  /** Outcome of one hand-off to an employee. */
  recordWork(projectPath, id, { ok = true } = {}) {
    const s = this._state(projectPath);
    const e = s?.st.employees.find((x) => x.id === normId(id));
    if (!e) return;
    e.stats.tasks++;
    if (ok) e.stats.ok++; else e.stats.failed++;
    e.stats.lastTaskAt = this.now();
    e.stats.lastTaskNo = s.st.director.tasks;
    this._outcome(e, ok ? 'ok' : 'fail');
    this._save(s.key);
  }

  /** Last RECENT_OUTCOMES results of an employee (newest last): 'ok' | 'fail' | 'approved' | 'rework'. */
  _outcome(e, kind) {
    e.recent = [...(Array.isArray(e.recent) ? e.recent : []), { kind, at: this.now() }].slice(-RECENT_OUTCOMES);
  }

  /**
   * Performance review of the whole company (proactive management): one line per employee that needs aminDamon's
   * attention, with the concrete signal and the options he has. [] when everybody is fine.
   */
  healthFlags(projectPath) {
    const st = this._state(projectPath)?.st;
    if (!st || !st.enabled) return [];
    const flags = [];
    for (const e of st.employees) {
      const recent = Array.isArray(e.recent) ? e.recent : [];
      const reviews = recent.filter((r) => r.kind === 'approved' || r.kind === 'rework').slice(-4);
      const reworks = reviews.filter((r) => r.kind === 'rework').length;
      const runs = recent.filter((r) => r.kind === 'ok' || r.kind === 'fail').slice(-5);
      const fails = runs.filter((r) => r.kind === 'fail').length;
      if (reviews.length >= 2 && reworks >= 2) {
        flags.push({ id: e.id, signal: 'rework', text: `${e.id}: ${reworks} of its last ${reviews.length} reviewed changes were sent back. Coach it with the reviewer's findings, sharpen its prompt, give it a fitting skill, move it to a stronger model, split the role into two narrower specialists, or replace it.` });
      }
      if (runs.length >= 2 && fails >= 2) {
        flags.push({ id: e.id, signal: 'failing', text: `${e.id}: failed ${fails} of its last ${runs.length} hand-offs. Check whether it lacks a tool, a skill or an MCP server for this work, or whether the role is wrong; fix it or replace it.` });
      }
      // Slowing down / heavy: the last 3 hand-offs took clearly more turns than the earlier ones (or are heavy on their own).
      const load = Array.isArray(e.load) ? e.load : [];
      if (load.length >= 6) {
        const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
        const recentAvg = avg(load.slice(-3));
        const earlierAvg = avg(load.slice(0, -3));
        if (recentAvg >= SLOW_MIN_TURNS && (recentAvg >= earlierAvg * 1.5 || recentAvg >= SLOW_MIN_TURNS * 2)) {
          flags.push({ id: e.id, signal: 'slow', text: `${e.id}: its last hand-offs took ~${Math.round(recentAvg)} turns each (earlier ~${Math.round(earlierAvg)}). It is exploring or looping: write it a skill_write playbook with the files and the one verify command of its area, coach the pitfall it keeps hitting, give it narrower tasks, or check its prompt does not ask for dev servers / screenshots / full test runs.` });
        }
      }
      const idleFor = st.director.tasks - (e.stats.lastTaskNo ?? e.hiredTaskNo ?? st.director.tasks);
      if (e.stats.tasks === 0 ? idleFor >= IDLE_TASKS : idleFor >= IDLE_TASKS) {
        flags.push({ id: e.id, signal: 'idle', text: `${e.id}: no work for the last ${idleFor} tasks. Keep it only if its role still matters; otherwise merge it into another role or let it go.` });
      }
    }
    return flags;
  }

  /** Review verdict on an employee's change (from the reviewing employee). */
  recordReview(projectPath, id, approved) {
    const s = this._state(projectPath);
    const e = s?.st.employees.find((x) => x.id === normId(id));
    if (!e) return;
    if (approved) e.stats.approved++; else e.stats.changesRequested++;
    this._outcome(e, approved ? 'approved' : 'rework');
    this._save(s.key);
  }

  /** One user prompt finished in this project. Returns true when a reflection (consolidation) turn is due. */
  recordTask(projectPath) {
    const s = this._state(projectPath, true);
    s.st.director.tasks++;
    this._save(s.key);
    return this.reflectionDue(projectPath);
  }

  reflectionDue(projectPath) {
    const st = this._state(projectPath)?.st;
    if (!st || !st.enabled) return false;
    const d = st.director;
    const nearlyFull = d.memory.length >= LIMITS.DIRECTOR_MEMORY * 0.85 || st.employees.some((e) => e.memory.length >= LIMITS.EMPLOYEE_MEMORY * 0.85);
    const lessons = d.memory.length + st.employees.reduce((n, e) => n + e.memory.length, 0);
    return lessons >= 4 && (nearlyFull || d.tasks - (d.lastReflectTask || 0) >= REFLECT_EVERY);
  }

  /** Material for the reflection turn (prompts.js FOUNDER_REFLECT_PROMPT). */
  reflectionInput(projectPath) {
    const st = this._state(projectPath)?.st;
    if (!st) return null;
    return {
      brief: st.director.brief,
      director: st.director.memory.map(({ kind, text, weight }) => ({ kind, text, weight })),
      employees: Object.fromEntries(st.employees.map((e) => [e.id, { title: e.title, role: e.role, memory: e.memory.map(({ kind, text, weight }) => ({ kind, text, weight })) }])),
      recent: st.log.slice(0, 25).map((l) => l.text),
    };
  }

  /**
   * Swap in the consolidated memory (the reflection turn's JSON). Lessons are re-added through remember(), so their
   * weights are kept where the wording matches. A reply that would wipe a memory (empty list) leaves that memory alone.
   */
  applyReflection(projectPath, obj) {
    const s = this._state(projectPath);
    if (!s || !obj || typeof obj !== 'object') return false;
    const { st } = s;
    const now = this.now();
    const rebuild = (old, lessons, cap) => {
      if (!Array.isArray(lessons) || !lessons.length) return old;
      const fresh = memory.remember([], lessons, { cap, now }).list;
      // carry the confirmation weight over from the old item with the closest wording
      for (const m of fresh) {
        let best = null; let bestSim = 0;
        for (const o of old) { const x = memory.similarity(m.text, o.text); if (x > bestSim) { bestSim = x; best = o; } }
        if (best && bestSim >= 0.45) { m.weight = Math.max(m.weight, best.weight || 1); m.createdAt = best.createdAt || now; }
      }
      return fresh;
    };
    if (typeof obj.brief === 'string' && obj.brief.trim().length >= 40) st.director.brief = clip(obj.brief, LIMITS.BRIEF);
    st.director.memory = rebuild(st.director.memory, obj.director ?? obj.memory, LIMITS.DIRECTOR_MEMORY);
    if (obj.employees && typeof obj.employees === 'object') {
      for (const e of st.employees) if (obj.employees[e.id]) { e.memory = rebuild(e.memory, obj.employees[e.id], LIMITS.EMPLOYEE_MEMORY); e.rev = (e.rev || 0) + 1; }
    }
    st.director.lastReflectTask = st.director.tasks;
    st.director.reflections = (st.director.reflections || 0) + 1;
    st.director.rev = (st.director.rev || 0) + 1;
    st.director.lastReflectAt = now;
    this._log(st, 'reflect', 'aminDamon reflected on the project and consolidated the team\'s memory.', 'aminDamon');
    this._save(s.key);
    return true;
  }

  /** The user removes one memory item (director when employeeId is null). */
  forget(projectPath, employeeId, memoryId) {
    const s = this._state(projectPath);
    if (!s) throw new FounderError('NO_PROJECT', 'Founder mode was never used in this project.');
    const owner = employeeId ? s.st.employees.find((x) => x.id === normId(employeeId)) : s.st.director;
    if (!owner) throw new FounderError('NO_EMPLOYEE', 'Unknown employee.');
    const before = owner.memory.length;
    owner.memory = owner.memory.filter((m) => m.id !== memoryId);
    if (owner.memory.length === before) throw new FounderError('NO_MEMORY', 'Unknown memory item.');
    owner.rev = (owner.rev || 0) + 1;
    this._save(s.key);
    return true;
  }

  setExplain(projectPath, employeeId, { text, lang }) {
    const s = this._state(projectPath);
    const owner = employeeId === 'aminDamon' ? s?.st.director : s?.st.employees.find((x) => x.id === normId(employeeId));
    if (!owner) return;
    owner.explain = { text: clip(text, 4000), lang, rev: owner.rev || 0, at: this.now() };
    this._save(s.key);
  }

  // ---- prompt blocks ------------------------------------------------------------------------------------------------
  /** What aminDamon gets at the start of every task in founder mode (company roster + its memory + open user actions). */
  directorContext(projectPath) {
    const st = this._state(projectPath)?.st;
    if (!st) return '';
    const deptName = (id) => st.departments.find((d) => d.id === id)?.name || id;
    const lines = ['[FOUNDER MODE — your company in this project]'];
    if (!st.employees.length) lines.push('Staff: nobody yet. You work alone until you hire (op "hire").');
    else {
      lines.push(`Staff (${st.employees.length}/${LIMITS.EMPLOYEES}), valid route targets:`);
      for (const d of [...st.departments, { id: null }]) {
        const members = st.employees.filter((e) => (d.id === null ? !st.departments.some((x) => x.id === e.department) : e.department === d.id));
        if (!members.length) continue;
        lines.push(`  ${d.id === null ? 'No department' : d.name}:`);
        for (const e of members) {
          const extra = [e.reviews ? 'REVIEWER' : '', e.skills.length ? `skills: ${e.skills.join(', ')}` : '', e.mcp.length ? `mcp: ${e.mcp.join(', ')}` : '', `tools: ${e.tools.join(',') || 'none'}`, `${e.stats.tasks} tasks${e.stats.failed ? `, ${e.stats.failed} failed` : ''}${e.stats.changesRequested ? `, ${e.stats.changesRequested} review rejections` : ''}`].filter(Boolean).join(' · ');
          lines.push(`  - ${e.id}: ${e.title} — ${e.role} (${extra})`);
        }
      }
    }
    const emptyDepts = st.departments.filter((d) => !st.employees.some((e) => e.department === d.id));
    if (emptyDepts.length) lines.push(`Empty departments: ${emptyDepts.map((d) => d.name).join(', ')}`);
    if (!st.employees.some((e) => e.reviews) && st.employees.some((e) => WRITE_TOOLS.some((t) => e.tools.includes(t)))) {
      lines.push('Nobody is marked as reviewer ("reviews": true): file changes are NOT independently reviewed until you set one.');
    }
    if (st.director.brief) lines.push('', 'PROJECT BRIEF (your own consolidated understanding):', st.director.brief);
    const mem = memory.render(st.director.memory, { max: 14, chars: 2200 });
    if (mem) lines.push('', 'WHAT YOU HAVE LEARNED IN THIS PROJECT (highest-ranked first; follow the user preferences):', mem);
    const flags = this.healthFlags(projectPath);
    if (flags.length) lines.push('', 'MANAGEMENT ATTENTION (performance review: act on it with staff ops in this reply when it matters for the work):', ...flags.map((f) => `- ${f.text}`));
    const open = st.actions.filter((a) => a.status === 'open');
    if (open.length) lines.push('', 'Waiting on the user (do not ask again):', ...open.slice(0, 8).map((a) => `- ${a.text}`));
    if (st.autoTasks.length) {
      lines.push('', 'AUTO TASKS (scheduled work; the user approves new ones and changes; each run starts on its own in a new chat):');
      for (const t of st.autoTasks) {
        const last = (t.runs || [])[0];
        const lastTxt = last ? `; last run ${new Date(last.at).toISOString().slice(0, 16)} ${last.status}${last.error ? ` (${last.error.slice(0, 80)})` : ''}` : '';
        const fails = (t.runs || []).slice(0, 5).filter((r) => r.status === 'error' || r.status === 'interrupted').length;
        const status = t.status === 'proposed' ? 'waiting for the user’s approval' : t.status === 'completed' ? `completed${t.completedAt ? ` ${new Date(t.completedAt).toISOString().slice(0, 10)}` : ''}` : t.status;
        lines.push(`- ${t.id}: “${t.title}” — ${status}${t.proposal ? ' (your change waits for approval)' : ''}, ${autoTasks.describe(t)}; ${t.runCount || 0} run(s) so far${t.retry ? `; retry ${t.retry.attempt} queued` : ''}${fails >= 2 ? `; ${fails} of the last 5 runs failed: fix the prompt or the staff` : ''}${lastTxt}`);
      }
    }
    const answered = st.actions.filter((a) => a.status !== 'open' && a.seen === false);
    if (answered.length) lines.push('', 'The user answered your action requests:', ...answered.map((a) => `- ${a.status.toUpperCase()}: ${a.text}${a.note ? ` (user note: ${a.note})` : ''}`));
    return lines.join('\n');
  }

  /** Mark the answered actions as seen once aminDamon got them. */
  markActionsSeen(projectPath) {
    const s = this._state(projectPath);
    if (!s) return;
    let n = 0;
    for (const a of s.st.actions) if (a.seen === false) { a.seen = true; n++; }
    if (n) this._save(s.key);
  }

  /** The memory note an employee gets (sent when it changes, like the skills note). '' when it knows nothing yet. */
  employeeMemoryNote(projectPath, id) {
    const e = this._state(projectPath)?.st.employees.find((x) => x.id === normId(id));
    if (!e) return '';
    const parts = [];
    if (e.memory.length) parts.push(memory.render(e.memory, { max: 12, chars: 1600 }));
    const files = (e.area?.files || []).slice(0, 15).map((f) => f.path);
    if (files.length) parts.push(`Your area — files you have worked on (most used first); start here before searching:\n${files.map((f) => `- ${f}`).join('\n')}`);
    const verify = (e.area?.verify || []).slice(0, 3).map((v) => v.cmd);
    if (verify.length) parts.push(`How you checked this area before (use the narrowest one that fits):\n${verify.map((c) => `- ${c}`).join('\n')}`);
    if (!parts.length) return '';
    return `[What you have learned in this project] (your long-term memory; it replaces any earlier list. Apply it; the user's current request wins over it.)\n${parts.join('\n\n')}`;
  }

  _log(st, op, text, by) {
    st.log = [{ at: this.now(), op, text: clip(text, 300), by }, ...st.log].slice(0, LIMITS.LOG);
  }

  /** Remove a project's founder state completely (project removed). */
  drop(projectPath) {
    const s = this._state(projectPath);
    if (!s) return false;
    this.projects.delete(s.key);
    this._save(s.key);
    return true;
  }
}

module.exports = { RECENT_OUTCOMES, IDLE_TASKS, FounderStore, FounderError, LIMITS, TOOLS, WRITE_TOOLS, OPS, REFLECT_EVERY, STORE_KEY, grantKey, normalizeAvatar, defaultAvatar, AVATARS, HEAVY_MODELS, HEAVY_SKILLS, HIRE_EFFORT_CAP, ROLE_DEFAULTS, POLICY_REV, founderDefaults };
