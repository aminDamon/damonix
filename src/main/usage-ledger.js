// Persistent usage ledger: one record per finished agent turn (the payload of AgentManager's 'usage' event).
//
// Why separate from token-watcher.js: the watcher is per CHAT and is reset by "Clear context" / "Clear all" (it drives the
// context-budget meter). The ledger is the permanent record behind the Usage panel's three scopes (this chat / project / app):
// it is NOT touched by Clear context, and deleting a chat leaves its records, so project and app totals stay correct.
//
// Storage (one key in the per-user store, like tokenWatcher/creditMeter; no Electron, no network, no AI):
//   usageLedger = { v: 1, records: [raw...], daily: [aggregate...], lastCompactDay }
//   raw       { ts, session, project, agent, model, provider, in, out, cw, cr, turns, cost, costKnown }
//   aggregate { day: 'YYYY-MM-DD', session, project, agent, model, provider, in, out, cw, cr, turns, cost, n, naTurns }
// Raw records older than RAW_KEEP_DAYS are folded into one aggregate per (day, session, project, agent, model, provider).
// Aggregates keep everything the reports need except the hour of day (the heatmap only covers the raw window).
// Stored costs are provider-reported. Compute Codex estimates from recorded tokens when reading reports.

const { CODEX_PRICE, CODEX_DEFAULT_PRICE } = require('./providers/codex-runtime');

const STORE_KEY = 'usageLedger';
const RAW_KEEP_DAYS = 90;
const SAVE_DEBOUNCE_MS = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const pad = (n) => String(n).padStart(2, '0');

function reportCost(row, naTurns) {
  const cost = num(row.cost);
  if (row.provider !== 'codex' || !naTurns || cost || !(row.in || row.cr || row.out)) return { cost, naTurns };
  const price = CODEX_PRICE[row.model] || CODEX_DEFAULT_PRICE;
  // Use the same input and output rates as the credit meter, before its surcharge and rounding.
  return { cost: ((num(row.in) + num(row.cr)) * price.input + num(row.out) * price.output) / 1_000_000, naTurns: 0, estimated: true };
}

/** Local calendar day of a timestamp as 'YYYY-MM-DD' (the user's day, not UTC). */
function dayOf(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local noon of a 'YYYY-MM-DD' day (DST-safe anchor for day arithmetic). */
function dayStart(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).getTime();
}

/** Stable key for a project folder: slashes unified, no trailing slash, case-folded for Windows-style paths. */
function projectKey(p) {
  if (!p || typeof p !== 'string') return '';
  let s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[a-z]:(\/|$)/i.test(s)) s = s.toLowerCase();
  return s;
}

const emptyState = () => ({ v: 1, records: [], daily: [], lastCompactDay: null });

/**
 * `store` is { get, set } (the per-user store). `resolveProject(sessionId)` returns the chat's project folder (or null);
 * it is called once per record, so the project is frozen into the record and survives deleting the chat.
 */
function createUsageLedger({ store, resolveProject = () => null, now = Date.now, keepDays = RAW_KEEP_DAYS } = {}) {
  let st = emptyState();
  let timer = null;

  const load = () => {
    st = emptyState();
    try {
      const saved = store && typeof store.get === 'function' ? store.get(STORE_KEY) : null;
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        st = { ...emptyState(), ...saved, records: Array.isArray(saved.records) ? saved.records : [], daily: Array.isArray(saved.daily) ? saved.daily : [] };
      }
    } catch { /* corrupt entry: start with an empty ledger */ }
  };

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (store && typeof store.set === 'function') store.set(STORE_KEY, st);
  }
  function save() {
    if (timer) return;
    timer = setTimeout(flush, SAVE_DEBOUNCE_MS);
    if (timer.unref) timer.unref();
  }

  /**
   * Fold raw records older than `keepDays` into daily aggregates. Idempotent; runs at load and at most once per calendar day
   * after that (record() checks lastCompactDay). Returns the number of raw records folded.
   */
  function compact(at = now()) {
    const cutoff = at - keepDays * DAY_MS;
    const keep = [];
    const old = [];
    for (const r of st.records) (r && r.ts >= cutoff ? keep : old).push(r);
    st.lastCompactDay = dayOf(at);
    if (!old.length) return 0;
    const index = new Map(st.daily.map((a, i) => [aggKey(a), i]));
    for (const r of old) {
      if (!r) continue;
      const a = { day: dayOf(r.ts), session: r.session, project: r.project, agent: r.agent, model: r.model, provider: r.provider, in: r.in, out: r.out, cw: r.cw, cr: r.cr, turns: r.turns, cost: r.cost, n: 1, naTurns: r.costKnown === false ? r.turns : 0 };
      const k = aggKey(a);
      const at2 = index.get(k);
      if (at2 === undefined) { index.set(k, st.daily.length); st.daily.push(a); } else mergeAgg(st.daily[at2], a);
    }
    st.records = keep;
    save();
    return old.length;
  }

  load();
  try { compact(); } catch (err) { console.error('[usage-ledger] compact failed:', err.message); }

  return {
    /** Re-read from the store (the per-user store switched on sign-in / sign-out). Drops any pending write of the old user. */
    reload() { if (timer) { clearTimeout(timer); timer = null; } load(); try { compact(); } catch { /* best effort */ } },
    flush,
    compact,

    /**
     * Record one finished turn. `u` is the 'usage' event: { sessionId, agent, input, output, cacheWrite, cacheRead, turns,
     * costUsd (THIS TURN's cost), costKnown, provider, model }. Returns the stored record, or null when there was nothing to count.
     */
    record(u) {
      if (!u || !u.agent) return null;
      const r = {
        ts: now(),
        session: u.sessionId || null,
        project: null,
        agent: String(u.agent),
        model: u.model ? String(u.model) : null,
        provider: u.provider ? String(u.provider) : null,
        in: num(u.input), out: num(u.output), cw: num(u.cacheWrite), cr: num(u.cacheRead),
        turns: Math.max(1, Math.round(num(u.turns)) || 1),
        cost: u.costKnown === false ? 0 : num(u.costUsd),
        costKnown: u.costKnown !== false,
      };
      if (!(r.in || r.out || r.cw || r.cr || r.cost)) return null;
      try { r.project = (u.sessionId && resolveProject(u.sessionId)) || null; } catch { /* project stays unknown */ }
      if (st.lastCompactDay !== dayOf(r.ts)) { try { compact(r.ts); } catch { /* best effort */ } }
      st.records.push(r);
      save();
      return r;
    },

    /**
     * Every row as one uniform shape for usage-report.js (raw and aggregated). `hour` is null for aggregates.
     * { ts, day, hour, session, project, agent, model, provider, in, out, cw, cr, turns, cost, naTurns }
     */
    rows() {
      const out = [];
      for (const a of st.daily) {
        if (!a || !a.day) continue;
        out.push({ ts: dayStart(a.day), day: a.day, hour: null, session: a.session, project: a.project, agent: a.agent, model: a.model, provider: a.provider, in: num(a.in), out: num(a.out), cw: num(a.cw), cr: num(a.cr), turns: num(a.turns), ...reportCost(a, num(a.naTurns)) });
      }
      for (const r of st.records) {
        if (!r || !r.ts) continue;
        out.push({ ts: r.ts, day: dayOf(r.ts), hour: new Date(r.ts).getHours(), session: r.session, project: r.project, agent: r.agent, model: r.model, provider: r.provider, in: num(r.in), out: num(r.out), cw: num(r.cw), cr: num(r.cr), turns: num(r.turns) || 1, ...reportCost(r, r.costKnown === false ? (num(r.turns) || 1) : 0) });
      }
      return out;
    },

    /** Counts for diagnostics/tests. */
    size() { return { raw: st.records.length, daily: st.daily.length }; },
  };
}

function aggKey(a) { return [a.day, a.session || '', a.project || '', a.agent, a.model || '', a.provider || ''].join('|'); }
function mergeAgg(t, a) {
  for (const k of ['in', 'out', 'cw', 'cr', 'turns', 'cost', 'n', 'naTurns']) t[k] = num(t[k]) + num(a[k]);
}

module.exports = { createUsageLedger, dayOf, dayStart, projectKey, RAW_KEEP_DAYS, STORE_KEY };
