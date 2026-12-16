// Usage reports built from the persistent ledger (usage-ledger.js rows). Pure functions: no store, no Electron, no AI.
// Three scopes: 'chat' (one session), 'project' (every chat of a project folder, deleted chats included), 'app' (everything).
// Insights are plain rules over the aggregated numbers (thresholds below), each with a stable `id` so the UI can style them.

const { dayOf, dayStart, projectKey } = require('./usage-ledger');

const DAY_MS = 24 * 60 * 60 * 1000;
const RANGES = { '7d': 7, '30d': 30, '90d': 90, all: null };
const TREND_MAX_DAYS = 366;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// Insight thresholds
const T = {
  COST_CHANGE_PCT: 0.25, COST_CHANGE_MIN_PREV: 0.01,
  SPIKE_FACTOR: 2, SPIKE_MIN_USD: 0.5, SPIKE_BASELINE_DAYS: 7, SPIKE_MIN_BASELINE: 3,
  AGENT_SHARE: 0.5, MODEL_SHARE: 0.6, MIN_COST_FOR_SHARE: 0.1,
  LOW_CACHE: 0.4, HIGH_CACHE: 0.85, MIN_CACHE_VOLUME: 200000,
  EXPENSIVE_TURN_USD: 0.4, MIN_TURNS: 10, PEAK_MIN_TURNS: 20,
};

const addDays = (day, n) => dayOf(dayStart(day) + n * DAY_MS);
const money = (c) => `$${(c || 0).toFixed(c >= 1 ? 2 : 4)}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const tokensOf = (r) => r.in + r.out + r.cw; // same definition as token-watcher: cache reads are not counted as spent tokens

function totals(rows) {
  const t = { cost: 0, tokens: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, turns: 0, naTurns: 0, estimated: false, days: new Set() };
  for (const r of rows) {
    t.cost += r.cost; t.tokens += tokensOf(r); t.input += r.in; t.output += r.out; t.cacheWrite += r.cw; t.cacheRead += r.cr;
    t.turns += r.turns; t.naTurns += r.naTurns; t.estimated ||= !!r.estimated; t.days.add(r.day);
  }
  const cacheable = t.cacheRead + t.input + t.cacheWrite;
  return {
    cost: t.cost, tokens: t.tokens, input: t.input, output: t.output, cacheWrite: t.cacheWrite, cacheRead: t.cacheRead,
    turns: t.turns, naTurns: t.naTurns, estimated: t.estimated, activeDays: t.days.size,
    cacheRatio: cacheable > 0 ? t.cacheRead / cacheable : null, // share of input-side tokens served from the prompt cache
  };
}

/** Relative change in percent-of-previous (0.25 = +25%); null when there is no meaningful previous value. */
const rel = (cur, prev) => (prev > 0 ? (cur - prev) / prev : null);

function groupBy(rows, keyFn, extra = () => ({})) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    let g = m.get(k);
    if (!g) { g = { key: k, cost: 0, tokens: 0, turns: 0, naTurns: 0, ...extra(r) }; m.set(k, g); }
    g.cost += r.cost; g.tokens += tokensOf(r); g.turns += r.turns; g.naTurns += r.naTurns;
  }
  return [...m.values()];
}
const byCostThenTokens = (a, b) => (b.cost - a.cost) || (b.tokens - a.tokens);
function withShare(list) {
  const cost = list.reduce((s, g) => s + g.cost, 0);
  const tok = list.reduce((s, g) => s + g.tokens, 0);
  return list.map((g) => ({ ...g, share: cost > 0 ? g.cost / cost : (tok > 0 ? g.tokens / tok : 0), costNA: g.naTurns > 0 && g.cost === 0 }));
}

function trendFor(rows, from, days) {
  const perDay = new Map();
  for (const r of rows) {
    const d = perDay.get(r.day) || { cost: 0, tokens: 0, turns: 0 };
    d.cost += r.cost; d.tokens += tokensOf(r); d.turns += r.turns;
    perDay.set(r.day, d);
  }
  const out = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(from, i);
    const d = perDay.get(day);
    out.push({ day, cost: d ? d.cost : 0, tokens: d ? d.tokens : 0, turns: d ? d.turns : 0 });
  }
  return out;
}

/** Weekday (Monday first) x hour matrix of turns, from raw rows only (aggregated old days carry no hour). */
function heatmapFor(rows) {
  const cells = Array.from({ length: 7 }, () => new Array(24).fill(0));
  let max = 0; let total = 0;
  for (const r of rows) {
    if (r.hour === null || r.hour === undefined) continue;
    const wd = (new Date(r.ts).getDay() + 6) % 7;
    cells[wd][r.hour] += r.turns;
    total += r.turns;
    if (cells[wd][r.hour] > max) max = cells[wd][r.hour];
  }
  return { cells, max, total };
}

function insightsFor({ cur, prev, trend, byAgent, byModel, heat, days, rangeLabel }) {
  const out = [];
  const add = (id, level, text) => out.push({ id, level, text });

  if (prev && prev.cost >= T.COST_CHANGE_MIN_PREV) {
    const ch = rel(cur.cost, prev.cost);
    if (ch !== null && Math.abs(ch) >= T.COST_CHANGE_PCT) {
      add('cost-change', ch > 0 ? 'warn' : 'good',
        `Spend is ${ch > 0 ? 'up' : 'down'} ${pct(Math.abs(ch))} vs the previous ${rangeLabel} (${money(prev.cost)} → ${money(cur.cost)}).`);
    }
  }

  if (trend.length > T.SPIKE_MIN_BASELINE) {
    const last = trend[trend.length - 1];
    const base = trend.slice(0, -1).filter((d) => d.cost > 0).slice(-T.SPIKE_BASELINE_DAYS);
    if (base.length >= T.SPIKE_MIN_BASELINE) {
      const avg = base.reduce((s, d) => s + d.cost, 0) / base.length;
      if (last.cost >= T.SPIKE_MIN_USD && last.cost >= T.SPIKE_FACTOR * avg) {
        add('cost-spike', 'warn', `Today's spend (${money(last.cost)}) is ${(last.cost / avg).toFixed(1)}× your recent daily average (${money(avg)}).`);
      }
    }
  }

  if (cur.cost >= T.MIN_COST_FOR_SHARE) {
    const top = byAgent[0];
    if (byAgent.filter((a) => a.cost > 0).length >= 2 && top && top.share >= T.AGENT_SHARE) {
      add('agent-concentration', 'info', `${top.key} accounts for ${pct(top.share)} of the spend.`);
    }
    const topM = byModel[0];
    if (byModel.filter((m) => m.cost > 0).length >= 2 && topM && topM.share >= T.MODEL_SHARE) {
      add('model-concentration', 'info', `Model ${topM.label} accounts for ${pct(topM.share)} of the spend.`);
    }
  }

  if (cur.turns >= T.MIN_TURNS && cur.cost / cur.turns >= T.EXPENSIVE_TURN_USD) {
    add('expensive-turns', 'warn', `Average cost is ${money(cur.cost / cur.turns)} per turn. A lower effort or a lighter model for routine work would cut it.`);
  }

  if (cur.cacheRatio !== null && cur.cacheRead + cur.input + cur.cacheWrite >= T.MIN_CACHE_VOLUME) {
    if (cur.cacheRatio < T.LOW_CACHE) {
      add('low-cache', 'warn', `Only ${pct(cur.cacheRatio)} of input came from the prompt cache. Frequent context clears or new chats re-pay the full context.`);
    } else if (cur.cacheRatio >= T.HIGH_CACHE) {
      add('high-cache', 'good', `${pct(cur.cacheRatio)} of input was served from the prompt cache.`);
    }
  }

  if (heat.total >= T.PEAK_MIN_TURNS) {
    let best = { wd: 0, h: 0, v: -1 };
    heat.cells.forEach((row, wd) => row.forEach((v, h) => { if (v > best.v) best = { wd, h, v }; }));
    add('peak-time', 'info', `Busiest time: ${WEEKDAYS[best.wd]} around ${String(best.h).padStart(2, '0')}:00 (${best.v} turns).`);
  }

  if (cur.naTurns > 0) {
    add('cost-na', 'info', `Spend is unavailable for ${cur.naTurns} turn${cur.naTurns === 1 ? '' : 's'}.`);
  }

  const order = { warn: 0, good: 1, info: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

const baseName = (p) => {
  const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return s.slice(s.lastIndexOf('/') + 1) || s;
};

/**
 * @param {object} o
 * @param {Array}  o.rows        ledger.rows()
 * @param {'chat'|'project'|'app'} o.scope
 * @param {string} [o.sessionId] required for 'chat'
 * @param {string} [o.projectPath] required for 'project'
 * @param {'7d'|'30d'|'90d'|'all'} [o.range='30d']
 * @param {number} [o.now]
 * @param {{sessions?:Object<string,string>}} [o.labels] chat titles by session id (missing = deleted chat)
 */
function buildReport({ rows = [], scope = 'app', sessionId = null, projectPath = null, range = '30d', now = Date.now(), labels = {} } = {}) {
  if (!['chat', 'project', 'app'].includes(scope)) scope = 'app';
  if (!(range in RANGES)) range = '30d';
  const sessionLabels = (labels && labels.sessions) || {};

  let scoped = rows;
  if (scope === 'chat') scoped = sessionId ? rows.filter((r) => r.session === sessionId) : [];
  else if (scope === 'project') { const k = projectKey(projectPath); scoped = k ? rows.filter((r) => projectKey(r.project) === k) : []; }

  const to = dayOf(now);
  let days = RANGES[range];
  if (days === null) { // 'all': from the first recorded day, trend capped to the last TREND_MAX_DAYS
    const first = scoped.reduce((m, r) => (r.day < m ? r.day : m), to);
    days = Math.min(TREND_MAX_DAYS, Math.round((dayStart(to) - dayStart(first)) / DAY_MS) + 1);
  }
  const from = addDays(to, -(days - 1));
  const hasPrev = RANGES[range] !== null;
  const prevFrom = hasPrev ? addDays(from, -days) : null;
  const prevTo = hasPrev ? addDays(from, -1) : null;

  const inRange = scoped.filter((r) => r.day >= from && r.day <= to);
  const prevRows = hasPrev ? scoped.filter((r) => r.day >= prevFrom && r.day <= prevTo) : [];

  const cur = totals(inRange);
  const prev = hasPrev ? totals(prevRows) : null;
  const trend = trendFor(inRange, from, days);
  const prevTrend = hasPrev ? trendFor(prevRows, prevFrom, days) : null;

  const byAgent = withShare(groupBy(inRange, (r) => r.agent).sort(byCostThenTokens));
  const byModel = withShare(groupBy(inRange, (r) => `${r.provider || ''}|${r.model || ''}`, (r) => ({ model: r.model, provider: r.provider, label: r.model || 'default' })).sort(byCostThenTokens));
  const byProvider = withShare(groupBy(inRange, (r) => r.provider || 'unknown').sort(byCostThenTokens));
  let byChat = null; let byProject = null;
  if (scope === 'project') {
    byChat = withShare(groupBy(inRange, (r) => r.session || '', (r) => ({ id: r.session })).sort(byCostThenTokens))
      .map((g) => ({ ...g, label: sessionLabels[g.id] || 'Deleted chat', deleted: !sessionLabels[g.id] }));
  } else if (scope === 'app') {
    byProject = withShare(groupBy(inRange, (r) => projectKey(r.project) || '', (r) => ({ path: r.project })).sort(byCostThenTokens))
      .map((g) => ({ ...g, label: g.path ? baseName(g.path) : 'Unknown project' }));
  }

  const heat = heatmapFor(inRange);
  const rangeLabel = range === 'all' ? 'period' : `${days} days`;

  const delta = prev ? {
    cost: rel(cur.cost, prev.cost),
    tokens: rel(cur.tokens, prev.tokens),
    turns: rel(cur.turns, prev.turns),
    cacheRatio: cur.cacheRatio !== null && prev.cacheRatio !== null ? cur.cacheRatio - prev.cacheRatio : null, // absolute (percentage points / 100)
  } : null;

  return {
    scope, range, sessionId: scope === 'chat' ? sessionId : null, projectPath: scope === 'project' ? projectPath : null,
    from, to, prevFrom, prevTo, days, generatedAt: now,
    hasData: inRange.length > 0,
    hasAnyData: scoped.length > 0, // data exists outside the chosen range
    kpi: {
      ...cur,
      activeDays: cur.activeDays,
      avgCostPerTurn: cur.turns > 0 ? cur.cost / cur.turns : 0,
      avgCostPerDay: days > 0 ? cur.cost / days : 0,
      prev, delta,
    },
    trend, prevTrend,
    byAgent, byModel, byProvider, byChat, byProject,
    heatmap: heat,
    insights: inRange.length ? insightsFor({ cur, prev, trend, byAgent, byModel, heat, days, rangeLabel }) : [],
  };
}

module.exports = { buildReport, totals, RANGES, THRESHOLDS: T };
