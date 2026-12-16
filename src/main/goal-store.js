'use strict';
/**
 * Goal state, one entry per chat (sessionId), plus the runGoal loop (phase 2) and spending-cap / restart handling
 * (phase 3). IPC/UI wiring comes in later phases.
 * Status: 'idle' (no goal) | 'running' | 'paused' | 'paused_question' | 'done' | 'cancelled'.
 * A 'paused' goal carries pauseReason: 'user' | 'budget' | 'max_iterations' | 'stalled' | 'error' | 'restart'.
 * A 'paused_question' goal carries pendingQuestion + questionSource ('aminDamon' = GOAL_QUESTION, kept across a restart;
 * 'agent' = an agent's open WHY_QUESTION dialog, which cannot survive a restart).
 * Restart: goals are persisted; on load a goal that was 'running' (its loop died with the app) becomes
 * 'paused'/'restart' so it can be resumed explicitly; nothing runs by itself after a restart.
 * Every read returns a deep copy, so callers can never mutate another chat's state by accident.
 */
const { randomUUID } = require('node:crypto');
const { AgentRegistry } = require('./agent-registry');
const { AUTO_PICK } = require('../shared/constants');
const { GOAL_MODE_RULES, GOAL_MODE_REMINDER, GOAL_TEAM_RULES } = require('./prompts');
const { normalizeCabinetPerms, describeCabinetProposal, filterCabinetProposal } = require('./goal-cabinet');

const STATUSES = ['idle', 'running', 'paused', 'paused_question', 'done', 'cancelled'];
const ACTIVE = ['running', 'paused', 'paused_question'];
const HISTORY_MAX = 200;
const STEPS_MAX = 500;
const STORE_KEY = 'goals';
const ARCHIVE_KEY = 'goalArchive';
const GOAL_INPUT_MAX = 4000;
const PAUSE_REASONS = ['user', 'budget', 'max_iterations', 'stalled', 'error', 'restart', 'team', 'review', 'feature_locked', 'provider'];
const AGENTS_MAX = 8;

const clone = (v) => JSON.parse(JSON.stringify(v));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

class GoalStore {
  /** store: optional electron-store-like { get(key), set(key, value) } for persistence. */
  constructor({ store = null, now = () => Date.now() } = {}) {
    this.store = store;
    this.now = now;
    this.goals = new Map();
    this.agentNotes = new Map(); // sessionId -> failure notes of the last agent creation (in memory only; read by the team step)
    this.recovered = []; // sessionIds of goals interrupted by an app restart (now paused/'restart')
    this.archive = new Map(Object.entries(store?.get(ARCHIVE_KEY) || {}));
    const saved = store && store.get(STORE_KEY);
    if (saved && typeof saved === 'object') {
      for (const [sid, raw] of Object.entries(saved)) {
        const g = this._restore(sid, raw);
        if (g) this.goals.set(sid, g);
      }
      if (this.recovered.length || [...this.goals.keys()].some((sid) => !saved[sid].id)) this._save();
    }
  }

  /** Validate one persisted goal (tolerates older shapes) and turn a dead 'running' loop into a resumable pause. */
  _restore(sid, raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string' || !raw.text.trim()) return null;
    const b = raw.budgetUsd == null ? null : num(raw.budgetUsd);
    const g = {
      sessionId: sid,
      id: raw.id || randomUUID(),
      teamProvider: raw.teamProvider || null,
      teamReady: raw.teamReady ?? !!raw.agents?.length,
      finalResponse: raw.finalResponse || '',
      finalTrail: raw.finalTrail || [],
      review: raw.review || null,
      actualUsd: num(raw.actualUsd),
      estimatedUsd: num(raw.estimatedUsd),
      unknownTurns: num(raw.unknownTurns),
      budgetFloor: raw.budgetFloor ?? null,
      teamProblems: raw.teamProblems || [],
      text: raw.text,
      status: STATUSES.includes(raw.status) ? raw.status : 'paused',
      startedAt: num(raw.startedAt),
      endedAt: raw.endedAt == null ? null : num(raw.endedAt),
      budgetUsd: b != null && b > 0 ? b : null,
      spentUsd: Math.max(0, num(raw.spentUsd)),
      pendingQuestion: raw.pendingQuestion || null,
      questionSource: raw.questionSource || null,
      pendingAnswer: typeof raw.pendingAnswer === 'string' ? raw.pendingAnswer : '',
      pauseReason: PAUSE_REASONS.includes(raw.pauseReason) ? raw.pauseReason : null,
      agents: Array.isArray(raw.agents) ? raw.agents.filter((a) => a && typeof a === 'object' && a.id).slice(0, AGENTS_MAX) : [],
      steps: Array.isArray(raw.steps) ? raw.steps : [],
      history: Array.isArray(raw.history) ? raw.history : [],
    };
    if (raw.actualUsd == null && raw.estimatedUsd == null && g.spentUsd > 0) g.actualUsd = g.spentUsd;
    if (g.status === 'idle') g.status = 'paused';
    const interrupted = g.status === 'running' || (g.status === 'paused_question' && g.questionSource === 'agent');
    if (interrupted) {
      g.status = 'paused';
      g.pauseReason = 'restart';
      g.pendingQuestion = null;
      g.questionSource = null;
      this._log(g, 'restart', { note: 'interrupted by an app restart' });
      this.recovered.push(sid);
    }
    if (g.status === 'paused' && !g.pauseReason) g.pauseReason = 'user';
    return g;
  }

  _save() {
    if (!this.store) return;
    const out = {};
    for (const [sid, g] of this.goals) out[sid] = g;
    this.store.set(STORE_KEY, out);
  }

  _need(sessionId) {
    const g = this.goals.get(sessionId);
    if (!g) throw new Error('No goal for this chat');
    return g;
  }

  _log(g, type, data) {
    g.history.push({ at: this.now(), type, ...(data || {}) });
    if (g.history.length > HISTORY_MAX) g.history.splice(0, g.history.length - HISTORY_MAX);
  }

  /** Start a goal in a chat. Fails if that chat already has an active one (other chats are unaffected). */
  start(sessionId, { text, budgetUsd = null } = {}) {
    if (!sessionId) throw new Error('sessionId required');
    const t = String(text || '').trim();
    if (!t) throw new Error('Goal text required');
    if (String(text).length > GOAL_INPUT_MAX) throw new Error(`Goal input exceeds ${GOAL_INPUT_MAX} characters`);
    const cur = this.goals.get(sessionId);
    if (cur && ACTIVE.includes(cur.status)) throw new Error('This chat already has an active goal');
    const b = budgetUsd == null || budgetUsd === '' ? null : num(budgetUsd);
    if (b != null && b <= 0) throw new Error('budgetUsd must be positive');
    if (cur) {
      this.archive.set(sessionId, [...(this.archive.get(sessionId) || []), clone(cur)]);
      this.store?.set(ARCHIVE_KEY, Object.fromEntries(this.archive));
    }
    this.agentNotes.delete(sessionId);
    const g = { sessionId, id: randomUUID(), teamReady: false, actualUsd: 0, estimatedUsd: 0, unknownTurns: 0, text: t, status: 'running', startedAt: this.now(), endedAt: null, budgetUsd: b, spentUsd: 0, pendingQuestion: null, questionSource: null, pendingAnswer: '', pauseReason: null, agents: [], steps: [], history: [] };
    this._log(g, 'start', { text: t, budgetUsd: b });
    this.goals.set(sessionId, g);
    this._save();
    return clone(g);
  }

  get(sessionId) { const g = this.goals.get(sessionId); return g ? clone(g) : null; }
  history(sessionId) { return clone(this.archive.get(sessionId) || []); }
  matches(sessionId, id) { return this.goals.get(sessionId)?.id === id; }
  has(sessionId) { return this.goals.has(sessionId); }
  isActive(sessionId) { const g = this.goals.get(sessionId); return !!g && ACTIVE.includes(g.status); }
  list() { return [...this.goals.values()].map(clone); }

  setStatus(sessionId, status, data) {
    if (!STATUSES.includes(status)) throw new Error(`Invalid goal status: ${status}`);
    const g = this._need(sessionId);
    g.status = status;
    g.pendingQuestion = status === 'paused_question' ? ((data && data.question) || null) : null;
    g.questionSource = status === 'paused_question' ? ((data && data.source) || 'aminDamon') : null;
    g.pauseReason = status === 'paused' ? (PAUSE_REASONS.includes(data && data.reason) ? data.reason : 'user') : null;
    if (status === 'done' || status === 'cancelled') g.endedAt = this.now();
    this._log(g, 'status', { status, ...(g.pendingQuestion ? { question: g.pendingQuestion } : {}), ...(g.pauseReason ? { reason: g.pauseReason } : {}) });
    this._save();
    return clone(g);
  }

  pause(sessionId, reason = 'user') { return this.setStatus(sessionId, 'paused', { reason }); }

  /**
   * Resume a paused goal (also from paused_question: the user continues without answering).
   * Refuses while the spending cap is reached (raise it with setBudget first) and for finished goals.
   */
  resume(sessionId) {
    const g = this._need(sessionId);
    if (g.status === 'done' || g.status === 'cancelled') throw new Error('This goal is already finished');
    if (g.status === 'running') return clone(g);
    if (this.budgetExceeded(sessionId) || (g.pauseReason === 'budget' && !(g.budgetUsd > (g.budgetFloor ?? g.spentUsd)))) throw new Error('Spending cap reached: raise the budget before resuming');
    return this.setStatus(sessionId, 'running');
  }

  /** aminDamon needs the user (GOAL_QUESTION). source 'agent' marks an open agent dialog (not restart-safe). */
  askQuestion(sessionId, question, source = 'aminDamon') { return this.setStatus(sessionId, 'paused_question', { question: String(question || ''), source }); }

  /**
   * Answer the pending question: the answer is stored (survives a restart) and goes into the next iteration's prompt,
   * and the goal becomes 'running'; the caller then starts runGoal again. If the cap is reached the loop stops cleanly
   * with 'budget' and the stored answer is kept for after the budget is raised.
   */
  answerQuestion(sessionId, answer) {
    const g = this._need(sessionId);
    if (g.status !== 'paused_question') throw new Error('This goal is not waiting for an answer');
    const a = String(answer || '').trim();
    if (!a) throw new Error('Answer required');
    g.pendingAnswer = a;
    this._log(g, 'answer', { question: g.pendingQuestion });
    return this.setStatus(sessionId, 'running');
  }

  /** Drop the stored answer once an iteration has consumed it. */
  rememberAnswer(sessionId, answer) {
    const g = this._need(sessionId);
    if (!answer) return;
    g.pendingAnswer = g.pendingAnswer ? `${g.pendingAnswer}\n\n${answer}` : answer;
    this._log(g, 'answer', { question: g.pendingQuestion });
    this._save();
  }

  clearAnswer(sessionId) {
    const g = this.goals.get(sessionId);
    if (g && g.pendingAnswer) { g.pendingAnswer = ''; this._log(g, 'answer_delivered'); this._save(); }
  }

  /** Remember the custom agents created for this goal so they can be re-registered after a restart. */
  saveAgents(sessionId, defs, { ready, provider, problems } = {}) {
    const g = this.goals.get(sessionId);
    if (!g) return;
    g.agents = (Array.isArray(defs) ? defs : []).slice(0, AGENTS_MAX).map((d) => clone(d));
    if (ready != null) g.teamReady = ready;
    if (provider != null) g.teamProvider = provider;
    if (problems) g.teamProblems = problems;
    this._save();
  }

  setReview(sessionId, review) {
    this._need(sessionId).review = review;
    this._save();
  }

  /** Failure notes of the last agent-creation attempt of this chat (kept in memory; take = read and clear). */
  setAgentNotes(sessionId, notes) { this.agentNotes.set(sessionId, (Array.isArray(notes) ? notes : []).map(String)); }
  takeAgentNotes(sessionId) { const n = this.agentNotes.get(sessionId) || []; this.agentNotes.delete(sessionId); return n; }

  /**
   * Audit trail of cabinet changes applied WITHOUT user approval by a goal agent (history type 'cabinet').
   * entry: { agent, summary, ok, perms, dropped? }. Persisted with the goal.
   */
  auditCabinet(sessionId, { agent = null, summary = '', ok = true, perms = null, dropped = [] } = {}) {
    const g = this.goals.get(sessionId);
    if (!g) return;
    this._log(g, 'cabinet', { agent, summary: String(summary).slice(0, 300), ok: !!ok, perms: perms ? { read: !!perms.read, edit: !!perms.edit, tick: !!perms.tick, add: !!perms.add } : null, ...(dropped && dropped.length ? { dropped: dropped.slice(0, 6).map(String) } : {}) });
    this._save();
  }

  complete(sessionId, response = '', trail = []) {
    const g = this._need(sessionId);
    g.finalResponse = response;
    g.finalTrail = trail;
    return this.setStatus(sessionId, 'done');
  }
  cancel(sessionId) { return this.setStatus(sessionId, 'cancelled'); }

  /** Record a finished step ({ agent, summary, costUsd? }); costUsd is a per-step DELTA and adds to spentUsd. */
  addStep(sessionId, { agent = null, summary = '', costUsd = 0, usage = null, handoffs = [] } = {}) {
    const g = this._need(sessionId);
    const c = Math.max(0, num(costUsd));
    g.steps.push({ n: g.steps.length + 1, at: this.now(), agent, summary: String(summary).slice(0, 2000), costUsd: c, ...(usage ? { usage } : {}), ...(handoffs.length ? { handoffs } : {}) });
    if (g.steps.length > STEPS_MAX) g.steps.splice(0, g.steps.length - STEPS_MAX);
    g.spentUsd += c;
    g.actualUsd = (g.actualUsd || 0) + (usage ? usage.actualUsd : c);
    g.estimatedUsd = (g.estimatedUsd || 0) + (usage?.estimatedUsd || 0);
    g.unknownTurns = (g.unknownTurns || 0) + (usage?.unknownTurns || 0);
    this._log(g, 'step', { agent, costUsd: c });
    this._save();
    return clone(g);
  }

  /** Add a cost delta without a step. */
  addCost(sessionId, deltaUsd) {
    const g = this.goals.get(sessionId);
    if (!g) return null;
    const delta = Math.max(0, num(deltaUsd));
    g.spentUsd += delta;
    g.actualUsd = (g.actualUsd || 0) + delta;
    this._save();
    return clone(g);
  }

  budgetExceeded(sessionId) {
    const g = this.goals.get(sessionId);
    return !!g && g.budgetUsd != null && g.spentUsd >= g.budgetUsd;
  }

  /**
   * Raise/lower the spending cap of an existing goal (null = no cap), e.g. after a budget stop.
   * { resume: true } also turns a goal paused for 'budget' back into 'running' when the new cap leaves room
   * (the caller then starts runGoal again).
   */
  setBudget(sessionId, budgetUsd, { resume = false } = {}) {
    const g = this._need(sessionId);
    const b = budgetUsd == null || budgetUsd === '' ? null : num(budgetUsd);
    if (b != null && b <= 0) throw new Error('budgetUsd must be positive');
    g.budgetUsd = b;
    this._log(g, 'budget', { budgetUsd: b });
    this._save();
    if (resume && g.status === 'paused' && g.pauseReason === 'budget' && b > Math.max(g.spentUsd, g.budgetFloor || 0)) return this.setStatus(sessionId, 'running');
    return clone(g);
  }

  /** Log why a run stopped (budget, iteration cap, stall, error...) without changing the status. */
  noteStop(sessionId, reason, data) {
    const g = this.goals.get(sessionId);
    if (!g) return;
    if (reason === 'budget') g.budgetFloor = data?.minimum ?? g.spentUsd;
    this._log(g, 'stop', { reason, ...(data || {}) });
    this._save();
  }

  remove(sessionId) {
    const removed = this.goals.delete(sessionId);
    this.agentNotes.delete(sessionId);
    if (this.archive.delete(sessionId)) this.store?.set(ARCHIVE_KEY, Object.fromEntries(this.archive));
    if (removed) this._save();
    return removed;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// runGoal: the goal-mode loop. aminDamon (inside the normal orchestrator, via deps.runStep) works towards the goal one
// iteration at a time; each iteration may create agents, hand tasks to them (reviewer stays mandatory, it lives in the
// orchestrator) and ends with a GOAL_STATUS line. The loop stops on: done, cancel/pause, a question, the spending cap,
// the per-run iteration cap, a stall or an error. Goals of other chats are never touched.
// ---------------------------------------------------------------------------------------------------------------------
const GOAL_LIMITS = { MAX_ITERATIONS: 20, MAX_STALLS: 2, RECENT_STEPS: 3, STEP_DIGEST: 400 };
const DYNAMIC_TOOL_WHITELIST = ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebSearch', 'WebFetch', 'PowerShell'];
const BASIC_TOOLS = ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write'];

function teamCapabilities(provider, models = []) {
  const policy = AUTO_PICK[provider] || AUTO_PICK.claude;
  return {
    tools: provider === 'claude' ? DYNAMIC_TOOL_WHITELIST.filter((t) => t !== 'PowerShell')
      : provider === 'codex' ? BASIC_TOOLS : [...BASIC_TOOLS, 'PowerShell'],
    models: provider === 'claude' ? [...policy.models, ...(policy.heavy || [])] : models,
    efforts: policy.efforts,
  };
}

function parseGoalReply(response) {
  const lines = String(response || '').trimEnd().split(/\r?\n/);
  const empty = { status: null, question: null, text: lines.join('\n').trim() };
  let fence = null;
  const markers = new Map();
  for (const [i, line] of lines.entries()) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && /^ {0,3}[`~]+[ \t]*$/.test(line)) fence = null;
      continue;
    }
    if (fence) continue;
    const match = /^GOAL_(STATUS|QUESTION):[ \t]*(.+?)\s*$/i.exec(line);
    if (match && (match[1].toUpperCase() === 'QUESTION' || /^(done|continue)$/i.test(match[2]))) markers.set(i, match);
  }
  let status = null;
  let question = null;
  let end = lines.length;
  while (end > 0) {
    if (!lines[end - 1].trim()) { end--; continue; }
    const match = markers.get(end - 1);
    if (!match) break;
    if (match[1].toUpperCase() === 'QUESTION') question ??= match[2].trim();
    else status ??= match[2].toLowerCase();
    end--;
  }
  return status || question ? { status, question, text: lines.slice(0, end).join('\n').trim() } : empty;
}

/** Message for one iteration. `first`: send the full rules, later iterations only the short reminder. */
function buildGoalPrompt(goal, { iteration, maxIterations, first = true, answer = '', userNote = '' } = {}) {
  const lines = [first ? GOAL_MODE_RULES : GOAL_MODE_REMINDER, '', `GOAL: ${goal.text}`, `Iteration ${iteration} of at most ${maxIterations} in this run.`];
  if (goal.review) lines.push('', 'Independent review still open. Fix the findings and obtain approval before finishing:', goal.review.verdict);
  if (goal.budgetUsd != null) lines.push(`Spending cap: $${goal.budgetUsd.toFixed(2)}, spent so far $${goal.spentUsd.toFixed(2)}.`);
  const recent = (goal.steps || []).slice(-GOAL_LIMITS.RECENT_STEPS);
  if (recent.length) lines.push('', 'Progress so far (latest steps):', ...recent.map((s) => `- #${s.n} ${s.agent || 'aminDamon'}: ${String(s.summary).replace(/\s+/g, ' ').slice(0, GOAL_LIMITS.STEP_DIGEST)}`));
  else lines.push('', 'No progress yet: start by planning the work and routing the first task.');
  if (answer) lines.push('', `The user answered your question: ${answer}`);
  if (userNote) lines.push('', `Note from the user: ${userNote}`);
  lines.push('', 'Continue working towards the goal now.');
  return lines.join('\n');
}

/** Message for iteration 0 (team creation). `problems`: what went wrong with the previous attempt (retry). */
function buildTeamPrompt(goal, { attempt = 1, problems = [], answer = '', capabilities, provider } = {}) {
  const lines = [GOAL_TEAM_RULES, '', `GOAL: ${goal.text}`];
  if (capabilities) {
    lines.push(`Active provider: ${provider}. Allowed tools: ${capabilities.tools.join(', ')}.`,
      `Optional model: ${capabilities.models.join(', ') || 'omit for the provider default'}. Optional effort: ${capabilities.efforts.join(', ')}.`);
  }
  if (goal.budgetUsd != null) lines.push(`Spending cap: $${goal.budgetUsd.toFixed(2)}.`);
  if (answer) lines.push('', `The user answered your question: ${answer}`);
  if (attempt > 1 || problems.length) {
    lines.push('', 'RETRY: Send the full corrected agents list.');
    if (problems.length) lines.push('Problems:', ...problems.map((x) => `- ${x}`));
  }
  return lines.join('\n');
}

/**
 * Registrar for orchestrator's `registerAgents` dep: validates aminDamon's "agents" list (tool whitelist, known
 * model/effort only) and registers each agent for THIS chat. Returns failure notes (empty when all were created).
 */
function makeAgentRegistrar(registry, sessionId, { onCreated = () => {}, onNotes = () => {}, capabilities, replace = false } = {}) {
  const allowed = capabilities || teamCapabilities('claude');
  return (list) => {
    const notes = [];
    const pending = new AgentRegistry();
    if (!Array.isArray(list) || !list.length || list.length > AGENTS_MAX) notes.push(`Provide 1 to ${AGENTS_MAX} agent definitions.`);
    else for (const raw of list) {
      try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid definition');
        if (raw.tools != null && !Array.isArray(raw.tools)) throw new Error('tools must be an array');
        const tools = raw.tools || [];
        const bad = tools.filter((t) => !allowed.tools.includes(t));
        const model = raw.model || null;
        const effort = raw.effort ? String(raw.effort).toLowerCase() : null;
        if (bad.length) throw new Error(`unsupported tools: ${bad.join(', ')}`);
        if (model && !allowed.models.includes(model)) throw new Error(`unsupported model: ${model}`);
        if (effort && !allowed.efforts.includes(effort)) throw new Error(`unsupported effort: ${effort}`);
        const cab = normalizeCabinetPerms(raw.cabinet);
        if (cab.notes.length) throw new Error(cab.notes.join('; '));
        if (!replace && registry.dynamicDef(sessionId, String(raw.id || '').trim())) throw new Error('already registered');
        pending.register(sessionId, { ...raw, tools, model, effort, cabinet: cab.perms });
      } catch (err) { notes.push(`${raw?.id || '?'}: ${err.message}`); }
    }
    if (!replace && registry.dynamicIds(sessionId).length + pending.dynamicIds(sessionId).length > AGENTS_MAX) notes.push(`At most ${AGENTS_MAX} agents per chat.`);
    if (!notes.length) {
      if (replace) registry.clearSession(sessionId);
      const created = pending.dynamicIds(sessionId).map((id) => registry.register(sessionId, pending.dynamicDef(sessionId, id)));
      created.forEach(onCreated);
    }
    onNotes(notes);
    return notes;
  };
}

/** Re-register the custom agents saved with a goal (after an app restart). Existing/invalid ones are skipped. Returns the ids restored. */
function restoreGoalAgents({ goals, registry, sessionId, provider, capabilities }) {
  const g = goals.get(sessionId);
  if (provider && g?.teamProvider !== provider && g?.teamProvider != null) {
    registry.clearSession(sessionId);
    goals.saveAgents(sessionId, [], { ready: false, provider, problems: ['Provider changed. Build a team for the active provider.'] });
    return [];
  }
  if (capabilities && g?.agents?.length) {
    const notes = makeAgentRegistrar(registry, sessionId, { capabilities, replace: true })(g.agents);
    if (notes.length) {
      registry.clearSession(sessionId);
      goals.saveAgents(sessionId, [], { ready: false, provider, problems: notes });
    }
    return registry.dynamicIds(sessionId);
  }
  const restored = [];
  for (const def of (g && g.agents) || []) {
    if (registry.dynamicDef(sessionId, def.id)) continue;
    try { registry.register(sessionId, def); restored.push(def.id); } catch { /* invalid/reserved id: skip */ }
  }
  return restored;
}

/**
 * Options to merge into the orchestrator's runPrompt call for a goal iteration: agent creation, automatic pass
 * confirmation (goal mode is autonomous; the per-task pass cap still applies) and an askUser wrapper that marks the
 * goal 'paused_question' while an agent's WHY_QUESTION dialog is open.
 */
function goalPromptOptions({ goals, registry, sessionId, askUser = null, onAgentCreated, cabinet = null,
  teamOnly = false, provider, capabilities, isCurrent = () => true, onUpdate = () => {} }) {
  const id = goals.get(sessionId)?.id;
  const current = () => isCurrent() && goals.matches(sessionId, id);
  const live = () => current() && goals.get(sessionId).status === 'running';
  const registrar = makeAgentRegistrar(registry, sessionId, {
    capabilities,
    replace: teamOnly,
    onNotes: (notes) => goals.setAgentNotes(sessionId, notes),
    onCreated: (def) => {
      goals.saveAgents(sessionId, registry.dynamicIds(sessionId).map((key) => registry.dynamicDef(sessionId, key)), { ready: !teamOnly, provider });
      onAgentCreated?.(def);
    },
  });
  return {
    teamOnly,
    goalReview: goals.get(sessionId)?.review || null,
    onGoalReview: (review) => { if (current()) goals.setReview(sessionId, review); },
    restrictBuiltins: true, // goal team: route only to this chat's custom agents (+ reviewer, docs)
    // Cabinet access for custom agents (granted by aminDamon in their definition; main-process validated, audited).
    // `cabinet` = { apply(agent, proposal) => Promise<{ok,message}>, index() => Promise<string>, onChanged() } from index.js.
    cabinetGrant: cabinet ? (agent) => (live() ? registry.cabinetPerms(sessionId, agent) : null) : null,
    cabinetIndex: cabinet && typeof cabinet.index === 'function' ? () => cabinet.index() : null,
    applyCabinetAuto: cabinet ? async (agent, proposals, perms) => {
      const notes = [];
      let changed = false;
      for (const raw of proposals) {
        if (!live()) break;
        perms = registry.cabinetPerms(sessionId, agent);
        const { proposal: p, dropped } = filterCabinetProposal(raw, perms);
        if (!p) {
          if (current()) goals.auditCabinet(sessionId, { agent, summary: 'refused', ok: false, perms, dropped });
          continue;
        }
        const what = describeCabinetProposal(p);
        try {
          const canApply = () => live() && registry.cabinetPerms(sessionId, agent) === perms;
          const r = await cabinet.apply(agent, p, canApply);
          if (r?.stopped) break;
          if (current()) goals.auditCabinet(sessionId, { agent, summary: `${what}: ${r && r.message}`, ok: !!(r && r.ok), perms });
          notes.push(`📌 Cabinet (${agent}, auto): ${r && r.ok ? r.message : `failed — ${r && r.message}`}.`);
          if (r && r.ok) changed = true;
        } catch (err) {
          if (current()) goals.auditCabinet(sessionId, { agent, summary: `${what}: ${err.message}`, ok: false, perms });
          notes.push(`📌 Cabinet (${agent}, auto): failed — ${err.message}.`);
        }
      }
      if (current() && changed && typeof cabinet.onChanged === 'function') { try { cabinet.onChanged(); } catch { /* UI refresh only */ } }
      return notes;
    } : null,
    auditCabinetDenied: (agent, dropped, perms) => {
      if (current() && dropped.length) goals.auditCabinet(sessionId, { agent, summary: 'refused', ok: false, perms, dropped });
    },
    registerAgents: (defs) => live() ? registrar(defs) : ['The goal stopped.'],
    confirm: async () => true,
    askUser: askUser
      ? async (agent, payload) => {
        if (!live()) return null;
        goals.askQuestion(sessionId, `${agent} asked: ${payload?.summary || payload?.questions?.[0]?.question || 'question'}`, 'agent');
        onUpdate();
        try { return await askUser(agent, payload); }
        finally {
          const g = current() && goals.get(sessionId);
          if (g?.status === 'paused_question' && g.questionSource === 'agent') {
            goals.setStatus(sessionId, 'running');
            onUpdate();
          }
        }
      }
      : null,
  };
}

async function runGoal({ goals, sessionId, runStep, registry = null, maxIterations = GOAL_LIMITS.MAX_ITERATIONS,
  emit = () => {}, answer = '', userNote = '', requireTeam = true, provider, capabilities, isCurrent = () => true }) {
  const id = goals.get(sessionId)?.id;
  const read = () => isCurrent() && goals.matches(sessionId, id) ? goals.get(sessionId) : null;
  let iterations = 0;
  let stalls = 0;
  const out = (stopped, extra = {}) => ({ status: read()?.status || 'idle', stopped, iterations, ...extra });
  const fire = (ev) => { try { emit({ type: 'goal', sessionId, goalId: id, ...ev }); } catch { /* UI only */ } };
  const stop = (reason, data = {}, event = reason) => {
    goals.noteStop(sessionId, reason, data);
    goals.pause(sessionId, reason);
    fire({ event, ...data });
    return out(reason, data);
  };
  const stopBudget = (goal, res) => stop('budget', {
    spentUsd: goal.spentUsd, budgetUsd: goal.budgetUsd,
    minimum: res?.budgetNeedsIncrease ? Math.max(goal.spentUsd, goal.budgetUsd || 0) : goal.spentUsd,
  });
  const check = (goal, res) => {
    if (goal.status !== 'running') return out(goal.status);
    if (res?.stopReason === 'budget' || res?.code === 'BUDGET_REQUIRED' || goals.budgetExceeded(sessionId)) return stopBudget(goal, res);
    if (res?.code === 'FEATURE_LOCKED') return stop('feature_locked', { message: res.error });
    if (res?.code === 'GOAL_PROVIDER_CHANGED') return stop('provider', { message: res.error });
    if (res?.cancelled) { goals.cancel(sessionId); fire({ event: 'cancelled' }); return out('cancelled'); }
    return null;
  };
  const run = async (goal, prompt, iteration, team = false) => {
    try { return await runStep({ prompt, iteration, goal, team }); }
    catch (err) { return { ok: false, error: err.message, code: err.code, costUsd: err.costUsd, usage: err.usage }; }
  };
  const parse = (res) => res.goalDecision || parseGoalReply(res.response);
  const ask = (question, summary) => {
    goals.askQuestion(sessionId, question);
    fire({ event: 'question', question });
    return out('question', { question, summary });
  };
  const acknowledge = (res) => {
    if (res.answerDelivered && goals.get(sessionId).pendingAnswer) goals.clearAnswer(sessionId);
  };
  if (registry && read()) restoreGoalAgents({ goals, registry, sessionId, provider, capabilities });
  if (registry && requireTeam && read()?.status === 'running') {
    const ready = () => {
      const g = read();
      const ids = registry.dynamicIds(sessionId);
      return g?.teamReady && ids.length > 0 && g.agents.length === ids.length &&
        g.agents.every(({ id }) => registry.dynamicDef(sessionId, id));
    };
    let problems = read().teamProblems;
    for (let attempt = 1; attempt <= 2 && !ready(); attempt++) {
      const g = read();
      if (!g) return out('idle');
      const before = check(g);
      if (before) return before;
      fire({ event: 'team', attempt });
      goals.takeAgentNotes(sessionId);
      const res = await run(g, buildTeamPrompt(g, { attempt, problems, answer: g.pendingAnswer, capabilities, provider }), 0, true);
      if (!read()) return out('idle');
      const parsed = parse(res);
      problems = [...(res.error ? [res.error] : []), ...(res.teamProblems || goals.takeAgentNotes(sessionId))];
      const ids = registry.dynamicIds(sessionId);
      const valid = !res.error && !res.cancelled && !res.stopReason && !parsed.question && !problems.length && ids.length > 0;
      goals.addStep(sessionId, { agent: 'aminDamon', summary: valid ? `Team created: ${ids.join(', ')}` : problems.join('; ') || parsed.text || 'Team creation incomplete', costUsd: res.costUsd, usage: res.usage });
      const stopped = check(read(), res);
      if (stopped) return stopped;
      if (!res.error) acknowledge(res);
      if (parsed.question) return ask(parsed.question, parsed.text);
      if (valid) {
        goals.saveAgents(sessionId, ids.map((key) => registry.dynamicDef(sessionId, key)), { ready: true, provider, problems: [] });
        fire({ event: 'team_ready', agents: ids });
      } else {
        registry.clearSession(sessionId);
        if (!problems.length) problems = ['The reply did not create a complete team.'];
        goals.saveAgents(sessionId, [], { ready: false, provider, problems });
      }
    }
    if (!ready()) return stop('team', { problems }, 'team_failed');
  }
  for (;;) {
    const goal = read();
    if (!goal) return out('idle');
    const before = check(goal);
    if (before) return before;
    if (iterations >= maxIterations) return stop('max_iterations', { maxIterations });
    iterations++;
    const prompt = buildGoalPrompt(goal, { iteration: iterations, maxIterations, first: iterations === 1, answer: goal.pendingAnswer || answer, userNote });
    answer = '';
    userNote = '';
    fire({ event: 'iteration', iteration: iterations, maxIterations });
    const res = await run(goal, prompt, iterations);
    if (!read()) return out('idle');
    const parsed = parse(res);
    const handoffs = res.handoffs || [];
    goals.addStep(sessionId, { agent: 'aminDamon', summary: res.error ? `Iteration failed: ${res.error}` : parsed.text || '(no summary)', costUsd: res.costUsd, usage: res.usage, handoffs });
    const stopped = check(read(), res);
    if (stopped) return stopped;
    if (res.error) return stop('error', { message: res.error, error: res.error });
    acknowledge(res);
    if (parsed.question) return ask(parsed.question, parsed.text);
    const review = read().review;
    if (parsed.status === 'done' && !review && (!handoffs.length || handoffs.some((step) => step.ok))) {
      goals.complete(sessionId, parsed.text, res.trail || []);
      fire({ event: 'done', summary: parsed.text });
      return out('done', { summary: parsed.text });
    }
    const worked = handoffs.some((step) => step.ok && step.agent !== 'reviewer');
    stalls = worked ? 0 : stalls + 1;
    if (stalls >= GOAL_LIMITS.MAX_STALLS) return stop(review ? 'review' : 'stalled', { stalls, summary: parsed.text });
  }
}

module.exports = { GoalStore, STATUSES, ACTIVE, GOAL_LIMITS, GOAL_INPUT_MAX, DYNAMIC_TOOL_WHITELIST, teamCapabilities, parseGoalReply, buildGoalPrompt, buildTeamPrompt, makeAgentRegistrar, goalPromptOptions, restoreGoalAgents, runGoal, PAUSE_REASONS };
