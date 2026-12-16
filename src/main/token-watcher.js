const { TOKEN_BUDGET_DEFAULT, TOKEN_WARNING_LEVELS, TOKEN_COST_PER_1K } = require('../shared/constants');

const STORE_KEY = 'tokenUsage'; // { [sessionId]: { budget, total, perAgent, history, lastLevel } }
const HISTORY_MAX = 200;
const SAVE_DEBOUNCE_MS = 1000;
const LEVEL_ORDER = ['none', 'caution', 'warning', 'critical'];

const MESSAGES = {
  caution: 'Context reached 50% of the budget',
  warning: 'Warning: context reached 75% of the budget — consider compressing or clearing the context',
  critical: 'Critical: context is at 90%+ of the budget — compress it or open a new chat',
};

/**
 * What the budget is measured against: the CURRENT context of the fullest agent of the chat, not the cumulative
 * tokens spent (those re-count every cache write and only ever grow). `total` stays cumulative for the usage table.
 */
const contextOf = (e) => Math.max(0, ...Object.values((e && e.context) || {}).map((v) => Number(v) || 0));

/** Increase of a cumulative counter since `last`; a lower value means the counter restarted (new process). */
const cumulativeDelta = (last, now) => (now >= last ? now - last : now);

/**
 * One-time repair of entries written when cost was stored as the CLI's cumulative value per call (every call
 * re-counted the previous ones). Only entries whose history is complete (not truncated at HISTORY_MAX) can be
 * rebuilt; the others are only marked. Returns true when the entry changed.
 */
function repairCumulativeCosts(e) {
  if (!e || e.costFixed) return false;
  e.costFixed = true;
  const hist = Array.isArray(e.history) ? e.history : [];
  if (hist.length >= HISTORY_MAX || !hist.some((h) => h && h.cost > 0)) return true;
  const last = {};
  const perAgentCost = {};
  let total = 0;
  for (const h of hist) {
    if (!h || !(h.cost > 0)) continue;
    const d = cumulativeDelta(last[h.agent] || 0, h.cost);
    last[h.agent] = h.cost;
    h.cost = d;
    perAgentCost[h.agent] = (perAgentCost[h.agent] || 0) + d;
    total += d;
    h.cumulativeCost = total;
  }
  e.perAgentCost = perAgentCost;
  e.totalCost = total;
  return true;
}

/** Pure-JS token usage tracker. No AI, no external APIs. */
class TokenWatcher {
  constructor(store) {
    this.store = store;
    this._timer = null;
    this._realSeen = new Set(); // "sessionId:agent" keys whose latest exchange had real usage
    const saved = store && typeof store.get === 'function' ? store.get(STORE_KEY) : null;
    // In-memory cache, written through to the store on every change.
    this.data = saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {};
    this._repairAll();
  }

  _repairAll() {
    let changed = false;
    for (const e of Object.values(this.data)) if (e && typeof e === 'object' && repairCumulativeCosts(e)) changed = true;
    if (changed) this._save();
  }

  /** Re-read the persisted data (after the store switched to another user). Drops per-run caches. */
  reload() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    const saved = this.store && typeof this.store.get === 'function' ? this.store.get(STORE_KEY) : null;
    this.data = saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {};
    this._realSeen = new Set();
    this._repairAll();
  }

  /** Debounced write-through; call flush() to persist immediately. */
  _save() {
    if (this._timer) return;
    this._timer = setTimeout(() => this.flush(), SAVE_DEBOUNCE_MS);
    if (this._timer.unref) this._timer.unref();
  }

  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this.store && typeof this.store.set === 'function') this.store.set(STORE_KEY, this.data);
  }

  /** Lazy-init + migration for entries written before per-agent cost tracking existed. */
  _entry(sessionId) {
    let e = this.data[sessionId];
    if (!e) {
      e = this.data[sessionId] = { budget: TOKEN_BUDGET_DEFAULT, total: 0, perAgent: {}, history: [], lastLevel: 'none', costFixed: true };
    }
    if (!e.perAgent || typeof e.perAgent !== 'object') e.perAgent = {};
    if (!Array.isArray(e.history)) e.history = [];
    if (!e.perAgentCost || typeof e.perAgentCost !== 'object') e.perAgentCost = {};
    if (!e.perAgentTokens || typeof e.perAgentTokens !== 'object') e.perAgentTokens = {};
    if (!e.context || typeof e.context !== 'object') e.context = {}; // agent -> current context tokens
    if (typeof e.totalCost !== 'number') e.totalCost = 0;
    return e;
  }

  getBudget(sessionId) {
    const e = this.data[sessionId];
    return e && e.budget > 0 ? e.budget : TOKEN_BUDGET_DEFAULT;
  }

  setBudget(sessionId, tokenLimit) {
    const n = Number(tokenLimit);
    if (!Number.isFinite(n) || n <= 0) throw new Error('Token budget must be a positive number.');
    const e = this._entry(sessionId);
    e.budget = Math.floor(n);
    e.lastLevel = this._levelFor(contextOf(e), e.budget); // don't re-warn for levels already passed
    this._save();
    return e.budget;
  }

  _levelFor(tokens, budget) {
    const ratio = budget > 0 ? tokens / budget : 0;
    if (ratio >= TOKEN_WARNING_LEVELS.CRITICAL) return 'critical';
    if (ratio >= TOKEN_WARNING_LEVELS.WARNING) return 'warning';
    if (ratio >= TOKEN_WARNING_LEVELS.CAUTION) return 'caution';
    return 'none';
  }

  checkThresholds(sessionId) {
    const e = this._entry(sessionId);
    const budgetLimit = this.getBudget(sessionId);
    const ctx = contextOf(e);
    const level = this._levelFor(ctx, budgetLimit);
    return {
      level,
      percentUsed: Math.round((ctx / budgetLimit) * 1000) / 10,
      tokensUsed: ctx,
      budgetLimit,
      message: MESSAGES[level] || '',
    };
  }

  /**
   * Record one exchange. Returns a warning payload ({ sessionId, level, ... })
   * only when a higher threshold than previously warned is crossed; otherwise null.
   */
  recordUsage(sessionId, agentName, inputText, outputText) {
    const e = this._entry(sessionId);
    // Real usage for this exchange was already counted by recordRealUsage — don't double count.
    if (this._realSeen.delete(`${sessionId}:${agentName}`)) return null;
    const tokens = Math.ceil((String(inputText || '').length + String(outputText || '').length) / 4);
    e.total += tokens;
    e.perAgent[agentName] = (e.perAgent[agentName] || 0) + tokens;
    e.context[agentName] = (e.context[agentName] || 0) + tokens; // estimate: the conversation only grows
    e.history.push({ timestamp: Date.now(), agent: agentName, tokens, cumulative: e.total });
    if (e.history.length > HISTORY_MAX) e.history.splice(0, e.history.length - HISTORY_MAX);

    const check = this.checkThresholds(sessionId);
    let warning = null;
    if (LEVEL_ORDER.indexOf(check.level) > LEVEL_ORDER.indexOf(e.lastLevel)) {
      warning = { sessionId, ...check };
    }
    e.lastLevel = check.level;
    this._save();
    return warning;
  }

  /**
   * Record real CLI usage. `total` (cumulative, usage table) counts input + output + cacheWrite (not cacheRead);
   * the budget level uses `context`: the agent's context size after this turn (without it, the old cumulative count).
   * usage: { input, output, cacheWrite, cacheRead, turns, costUsd (THIS TURN's cost), costKnown?, context }
   */
  recordRealUsage(sessionId, agentName, usage = {}) {
    const e = this._entry(sessionId);
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const u = { in: n(usage.input), out: n(usage.output), cacheWrite: n(usage.cacheWrite), cacheRead: n(usage.cacheRead) };
    const tokens = u.in + u.out + u.cacheWrite;

    // `usage.costUsd` is THIS TURN's own cost: agent-manager.js (the only place that knows which OS process a result
    // came from) turns the CLI's per-process cumulative total_cost_usd into a delta and emits costCumulative:false.
    // Nothing is de-cumulated here, so there is exactly one baseline in the app.
    // costKnown === false (Codex) = the runtime reports no cost: the agent is marked n/a, not $0.
    const cost = Math.max(0, n(usage.costUsd));
    if (usage.costKnown === false) (e.costNA || (e.costNA = {}))[agentName] = true;
    else if (e.costNA && e.costNA[agentName] && cost > 0) delete e.costNA[agentName];

    const pt = e.perAgentTokens[agentName] || (e.perAgentTokens[agentName] = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, turns: 0 });
    pt.in += u.in; pt.out += u.out; pt.cacheRead += u.cacheRead; pt.cacheWrite += u.cacheWrite; pt.turns = (pt.turns || 0) + n(usage.turns || 1);
    e.perAgentCost[agentName] = (e.perAgentCost[agentName] || 0) + cost;
    e.totalCost += cost;
    e.total += tokens;
    e.perAgent[agentName] = (e.perAgent[agentName] || 0) + tokens;
    e.context[agentName] = n(usage.context) > 0 ? n(usage.context) : (e.context[agentName] || 0) + tokens;
    e.history.push({ timestamp: Date.now(), agent: agentName, tokens, cost, cumulative: e.total, cumulativeCost: e.totalCost });
    if (e.history.length > HISTORY_MAX) e.history.splice(0, e.history.length - HISTORY_MAX);
    this._realSeen.add(`${sessionId}:${agentName}`);

    const check = this.checkThresholds(sessionId);
    let warning = null;
    if (LEVEL_ORDER.indexOf(check.level) > LEVEL_ORDER.indexOf(e.lastLevel)) warning = { sessionId, ...check };
    e.lastLevel = check.level;
    this._save();
    return warning;
  }

  getStats(sessionId) {
    const e = this._entry(sessionId);
    const budgetLimit = this.getBudget(sessionId);
    const ctx = contextOf(e);
    return {
      totalTokens: e.total,
      contextTokens: ctx,
      perAgentContext: { ...e.context },
      estimatedCost: e.totalCost > 0 ? e.totalCost : (e.total / 1000) * TOKEN_COST_PER_1K,
      totalCostUsd: e.totalCost,
      hasRealUsage: e.totalCost > 0 || Object.keys(e.perAgentTokens).length > 0,
      perAgentCost: { ...e.perAgentCost },
      costUnavailable: Object.keys(e.costNA || {}), // agents whose runtime reports no cost (Codex): show "n/a"
      perAgentTokens: JSON.parse(JSON.stringify(e.perAgentTokens)),
      percentOfBudget: Math.min(100, Math.round((ctx / budgetLimit) * 1000) / 10),
      perAgent: { ...e.perAgent },
      warningLevel: this._levelFor(ctx, budgetLimit),
      budgetLimit,
    };
  }

  setContext(sessionId, agent, tokens) {
    const e = this._entry(sessionId);
    e.context[agent] = tokens;
    e.lastLevel = this._levelFor(contextOf(e), this.getBudget(sessionId));
    this._save();
  }

  resetSession(sessionId) {
    const e = this._entry(sessionId);
    e.total = 0;
    e.perAgent = {};
    e.perAgentCost = {};
    e.perAgentTokens = {};
    e.costNA = {};
    e.context = {};
    e.totalCost = 0;
    e.history = [];
    e.lastLevel = 'none';
    this.flush();
  }

  getHistory(sessionId, limit = 20) {
    const e = this.data[sessionId];
    return e && Array.isArray(e.history) ? e.history.slice(-limit) : [];
  }
}

module.exports = TokenWatcher;
