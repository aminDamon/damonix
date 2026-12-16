'use strict';
/**
 * Claude subscription limits ↔ token spend (main process).
 *
 * The Claude CLI reports how much of the account's limits is used (`get_usage`: the 5-hour window and the weekly window,
 * in whole percent, account-wide; see providers/account-limits.js). It never says which session used it. This module
 * learns how much spend 1% of each window is, so a mission's share can be computed from the mission's OWN tokens:
 *
 *   LogScanner   reads the new lines of every local Claude Code session log (~/.claude/projects/**.jsonl, written by every
 *                Claude Code process on this computer: the app's agents, other terminals, IDEs) and sums their spend as
 *                API-price-weighted dollars (anthropic-runtime PRICING), so Opus counts more than Sonnet or Haiku.
 *   ingest()     one sample = the account's 5-hour/weekly percent + the local spend since the last sample. Between two
 *                moments the percent ticks up (tick to tick = whole points), the local spend of that span is one
 *                SEGMENT: spend per 1%. Spans with a gap (app closed, a failed read, a window reset) are dropped.
 *   estimateRate()   median-filtered ratio of the recent segments. Use from claude.ai / the mobile app / another computer
 *                is invisible here: it raises the percent without local spend, so such segments come out as low outliers
 *                and are dropped by the median filter.
 *   trackers     per mission: the account's own weekly increase since the mission started and the local spend in the same
 *                time (a second, account-based estimate for comparison, and the fallback before any calibration).
 *
 * Persisted in the per-account store under `usageCalibration`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cost: priceOf, PRICING } = require('./providers/anthropic-runtime');

const STORE_KEY = 'usageCalibration';
const MIN_MS = 60000;
const SAMPLE_ACTIVE_MS = 5 * MIN_MS; // while a mission run is going
const SAMPLE_IDLE_MS = 15 * MIN_MS;
const MAX_GAP_MS = 40 * MIN_MS; // a longer gap between samples breaks the open segment (spend in between is unknown)
const RESET_TOLERANCE_MS = 10 * MIN_MS; // two readings of the same window report (almost) the same reset time
const SEGMENTS_KEPT = 60;
const SEGMENTS_USED = 30;
const SEGMENT_MAX_AGE_MS = 21 * 86400000;
const OUTLIER_HIGH = 2.5; // segments with more than this factor of the median spend per 1% are dropped
const OUTLIER_LOW = 0.55; // ... and with less than this share of it (use elsewhere raised the percent: it biases the rate low)
const SEEN_MAX = 20000;
const READ_CAP = 64 * 1024 * 1024; // bytes read per scan at most (a huge backlog is skipped, not counted)
const TRACKERS_KEPT = 12;

const KNOWN = Object.keys(PRICING).sort((a, b) => b.length - a.length);
/** Model id of a log line → a PRICING key ("claude-opus-5-5[1m]", "claude-sonnet-5-5-20261101" → the base id). */
function normModel(model) {
  const m = String(model || '').toLowerCase().replace(/\[.*?\]/g, '').trim();
  return KNOWN.find((k) => m === k || m.startsWith(`${k}-`)) || m || 'claude-sonnet-5';
}
/** API-price-weighted dollars of one turn ({ input, output, cacheWrite, cacheRead }). */
const weightOf = (model, u) => priceOf(normModel(model), {
  input: Math.max(0, Number(u.input) || 0), output: Math.max(0, Number(u.output) || 0),
  cacheWrite: Math.max(0, Number(u.cacheWrite) || 0), cacheRead: Math.max(0, Number(u.cacheRead) || 0),
});
const tokensOf = (u) => Math.max(0, Number(u.input) || 0) + Math.max(0, Number(u.output) || 0) + Math.max(0, Number(u.cacheWrite) || 0);

// ───────────────────────────── local session logs ─────────────────────────────
class LogScanner {
  constructor({ root = path.join(os.homedir(), '.claude', 'projects'), fsImpl = fs, maxDepth = 3 } = {}) {
    this.root = root;
    this.fs = fsImpl;
    this.maxDepth = maxDepth;
    this.offsets = new Map(); // file -> bytes already read
    this.seen = new Map(); // message id -> { usd, tokens } (the same reply is written once per content block)
    this.lastAt = 0;
    this.ready = false;
  }

  _files() {
    const out = [];
    const walk = (dir, depth) => {
      let entries;
      try { entries = this.fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < this.maxDepth) walk(p, depth + 1); } else if (e.name.endsWith('.jsonl')) out.push(p);
      }
    };
    walk(this.root, 0);
    return out;
  }

  _size(file) { try { return this.fs.statSync(file).size; } catch { return -1; } }

  _read(file, from, to) {
    const len = to - from;
    const buf = Buffer.alloc(len);
    const fd = this.fs.openSync(file, 'r');
    try { this.fs.readSync(fd, buf, 0, len, from); } finally { this.fs.closeSync(fd); }
    return buf;
  }

  /** A log line → { id, usd, tokens, at } of an assistant reply with usage, else null. */
  static parseLine(line) {
    if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
    let o;
    try { o = JSON.parse(line); } catch { return null; }
    const msg = o && o.type === 'assistant' ? o.message : null;
    const u = msg && msg.usage;
    if (!u || msg.model === '<synthetic>') return null;
    const usage = { input: u.input_tokens, output: u.output_tokens, cacheWrite: u.cache_creation_input_tokens, cacheRead: u.cache_read_input_tokens };
    const at = Date.parse(o.timestamp);
    return { id: msg.id || o.requestId || o.uuid || null, usd: weightOf(msg.model, usage), tokens: tokensOf(usage), at: Number.isFinite(at) ? at : null };
  }

  /**
   * Spend written to the logs since the last scan: { usd, tokens, replies, baseline }. The first scan only records where
   * every file ends (baseline: true, nothing counted).
   */
  scan(now = Date.now()) {
    const files = this._files();
    const res = { usd: 0, tokens: 0, replies: 0, baseline: !this.ready };
    const since = this.lastAt ? this.lastAt - 2 * MIN_MS : 0; // lines copied from an older session (resume/fork) are not new
    let budget = READ_CAP;
    for (const file of files) {
      const size = this._size(file);
      if (size < 0) continue;
      const known = this.offsets.has(file);
      if (!this.ready) { this.offsets.set(file, size); continue; }
      let from = known ? this.offsets.get(file) : 0;
      if (size < from) from = 0; // rewritten: the seen-ids and the time filter keep it from counting twice
      if (size === from) continue;
      if (size - from > budget) { this.offsets.set(file, size); continue; }
      let buf;
      try { buf = this._read(file, from, size); } catch { continue; }
      const end = buf.lastIndexOf(0x0a);
      if (end < 0) continue; // no complete line yet
      budget -= end + 1;
      this.offsets.set(file, from + end + 1);
      for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
        const r = LogScanner.parseLine(line);
        if (!r || (r.at && since && r.at < since)) continue;
        const prev = r.id ? this.seen.get(r.id) : null;
        const usd = prev ? Math.max(0, r.usd - prev.usd) : r.usd;
        const tokens = prev ? Math.max(0, r.tokens - prev.tokens) : r.tokens;
        if (r.id) {
          this.seen.delete(r.id);
          this.seen.set(r.id, { usd: Math.max(r.usd, prev ? prev.usd : 0), tokens: Math.max(r.tokens, prev ? prev.tokens : 0) });
          if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.keys().next().value);
        }
        if (!prev) res.replies += 1;
        res.usd += usd;
        res.tokens += tokens;
      }
    }
    for (const f of [...this.offsets.keys()]) if (!files.includes(f)) this.offsets.delete(f);
    this.ready = true;
    this.lastAt = now;
    res.usd = Math.round(res.usd * 1e6) / 1e6;
    return res;
  }
}

// ───────────────────────────── calibration (pure) ─────────────────────────────
const WINDOWS = ['week', 'five'];
const emptyState = () => ({ last: null, open: { week: null, five: null }, segments: { week: [], five: [] }, trackers: {}, latest: null });

/**
 * Feed one sample into the calibration state (mutates and returns it).
 * sample = { at, week: { used, resetsAt }|null, five: { used, resetsAt }|null, usd, tokens, baseline }
 * usd/tokens: local spend since the previous sample.
 */
function ingest(state, sample) {
  const st = state || emptyState();
  const prev = st.last;
  const broken = !prev || sample.baseline || sample.at - prev.at > MAX_GAP_MS || sample.at <= prev.at;
  for (const w of WINDOWS) {
    const cur = sample[w];
    const was = prev && prev[w];
    let open = st.open[w];
    if (!cur || !Number.isFinite(cur.used)) { st.open[w] = null; continue; }
    const sameWindow = was && Number.isFinite(was.used) && Math.abs((cur.resetsAt || 0) - (was.resetsAt || 0)) <= RESET_TOLERANCE_MS && cur.used >= was.used;
    if (broken || !sameWindow) { st.open[w] = null; open = null; }
    if (open) { open.usd += sample.usd; open.tokens += sample.tokens; }
    const ticked = !broken && sameWindow && cur.used > was.used;
    if (ticked) {
      if (open && cur.used - open.from >= 1) {
        st.segments[w].push({ at: sample.at, since: open.at, pct: cur.used - open.from, usd: Math.round(open.usd * 1e6) / 1e6, tokens: open.tokens });
        if (st.segments[w].length > SEGMENTS_KEPT) st.segments[w].splice(0, st.segments[w].length - SEGMENTS_KEPT);
        st.open[w] = { at: sample.at, from: cur.used, usd: 0, tokens: 0 };
      } else if (!open) st.open[w] = { at: sample.at, from: cur.used, usd: 0, tokens: 0 };
    }
  }
  // Mission trackers: the account's own weekly increase and the local spend since each mission began.
  for (const t of Object.values(st.trackers)) {
    if (t.endedAt) continue;
    const cur = sample.week;
    if (!cur || !Number.isFinite(cur.used)) continue;
    if (t.lastUsed == null || broken) {
      if (t.lastUsed != null && broken) t.gaps = (t.gaps || 0) + 1;
    } else if (Math.abs((cur.resetsAt || 0) - (t.lastReset || 0)) <= RESET_TOLERANCE_MS) {
      t.acctPct += Math.max(0, cur.used - t.lastUsed);
    } else t.acctPct += Math.max(0, cur.used); // a new weekly window started in between
    if (!broken) t.localUsd = Math.round((t.localUsd + sample.usd) * 1e6) / 1e6;
    t.lastUsed = cur.used;
    t.lastReset = cur.resetsAt || 0;
  }
  st.last = { at: sample.at, week: sample.week || null, five: sample.five || null };
  st.latest = { at: sample.at, week: sample.week || null, five: sample.five || null };
  return st;
}

/** Spend per 1% of a window from recent segments: { usdPerPct, tokensPerPct, segments, confidence } or null. */
function estimateRate(segments, now = Date.now(), metric = 'usd') {
  const recent = (segments || []).filter((s) => s.pct >= 1 && now - s.at <= SEGMENT_MAX_AGE_MS).slice(-SEGMENTS_USED);
  if (!recent.length) return null;
  const rates = recent.map((s) => s[metric] / s.pct).sort((a, b) => a - b);
  const median = rates.length % 2 ? rates[(rates.length - 1) / 2] : (rates[rates.length / 2 - 1] + rates[rates.length / 2]) / 2;
  if (!(median > 0)) return null;
  const kept = recent.filter((s) => { const r = s[metric] / s.pct; return r >= median * OUTLIER_LOW && r <= median * OUTLIER_HIGH; });
  const pct = kept.reduce((a, s) => a + s.pct, 0);
  if (!pct) return null;
  const usd = kept.reduce((a, s) => a + s.usd, 0);
  const tokens = kept.reduce((a, s) => a + s.tokens, 0);
  const n = kept.length;
  return {
    usdPerPct: metric === 'usd' ? usd / pct : null, tokensPerPct: Math.round(tokens / pct), segments: n, dropped: recent.length - n,
    confidence: n >= 8 ? 'high' : n >= 3 ? 'medium' : 'low',
  };
}

// ───────────────────────────── the sampler ─────────────────────────────
class UsageCalibrator {
  /**
   * readLimits: async () => { windows: [{ label, remaining, resetsAt }] } (providers/account-limits.js readAccountLimits).
   * store: electron-store-like (optional). enabled(): the active provider is Claude Code. active(): a mission run is going.
   */
  constructor({ readLimits, provider = 'claude', store = null, scanner = null, now = () => Date.now(), enabled = () => true, active = () => false, log = () => {} } = {}) {
    this.readLimits = readLimits;
    this.provider = provider;
    this.storeKey = provider === 'codex' ? 'usageCalibrationCodex' : STORE_KEY;
    this.metric = provider === 'codex' ? 'tokens' : 'usd';
    this.store = store;
    this.scanner = scanner || new LogScanner();
    this.now = now;
    this.enabled = enabled;
    this.active = active;
    this.log = log;
    this.state = this._load();
    this.listeners = new Set();
    this.busy = null;
    this.timer = null;
    this.lastTry = 0;
    this.error = null;
  }

  _load() {
    const raw = this.store && this.store.get(this.storeKey);
    const st = emptyState();
    if (raw && typeof raw === 'object') {
      for (const w of WINDOWS) if (Array.isArray(raw.segments?.[w])) st.segments[w] = raw.segments[w].filter((s) => s && s.pct >= 1);
      if (raw.trackers && typeof raw.trackers === 'object') st.trackers = raw.trackers;
      if (raw.latest) st.latest = raw.latest;
    }
    // `last` and the open segments are not restored: the log scanner starts with a baseline after a restart.
    return st;
  }

  _save() {
    if (this.store) {
      const { segments, trackers, latest } = this.state;
      this.store.set(this.storeKey, { segments, trackers, latest });
    }
    for (const fn of this.listeners) { try { fn(); } catch { /* ignore */ } }
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /** Read the account's limits and the logs once. Resolves to the new state's view (or null when skipped). */
  sample() {
    if (this.busy) return this.busy;
    this.lastTry = this.now();
    this.busy = (async () => {
      let lim;
      try { lim = await this.readLimits(); } catch (err) { this.error = err.message || String(err);
        if (this.provider === 'codex') {
          this.state.last = this.state.latest = null;
          this._save();
        }
        return null; }
      const win = (label) => (lim?.windows || []).find((w) => w.label === label);
      const wk = win('Weekly');
      const fh = win('5-hour');
      if (!wk && !fh && this.provider !== 'codex') { this.error = 'The Claude CLI did not report the account limits.'; return null; }
      const scan = this.scanner.scan(this.now());
      const asWin = (w) => (w ? { used: Math.max(0, Math.min(100, 100 - w.remaining)), resetsAt: w.resetsAt || null } : null);
      ingest(this.state, { at: this.now(), week: asWin(wk), five: asWin(fh), usd: scan.usd, tokens: scan.tokens, baseline: scan.baseline });
      this.error = null;
      this._save();
      return this.view();
    })().finally(() => { this.busy = null; });
    return this.busy;
  }

  /** Every minute: sample when due (5 min while a mission run is going, else 15 min). */
  start() {
    if (this.timer) return;
    const tick = () => {
      if (!this.enabled()) return;
      const due = this.active() ? SAMPLE_ACTIVE_MS : SAMPLE_IDLE_MS;
      if (this.now() - this.lastTry >= due) this.sample().catch((err) => this.log(`sample failed: ${err.message}`));
    };
    this.timer = setInterval(tick, MIN_MS);
    if (this.timer.unref) this.timer.unref();
    setTimeout(tick, 20000);
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  /** Start counting the account's increase for a mission (idempotent). */
  track(id) {
    if (!id) return;
    const old = this.state.trackers[id];
    // A reopened mission (extended after its time ran out) counts again from the next reading.
    if (old) { if (old.endedAt) { old.endedAt = null; old.lastUsed = null; this._save(); } return; }
    const latest = this.state.latest;
    const fresh = latest && this.now() - latest.at <= MAX_GAP_MS;
    this.state.trackers[id] = { since: this.now(), acctPct: 0, localUsd: 0, lastUsed: fresh && latest.week ? latest.week.used : null, lastReset: fresh && latest.week ? latest.week.resetsAt : 0, gaps: 0, endedAt: null };
    const ids = Object.keys(this.state.trackers);
    if (ids.length > TRACKERS_KEPT) {
      ids.sort((a, b) => this.state.trackers[a].since - this.state.trackers[b].since).slice(0, ids.length - TRACKERS_KEPT).forEach((x) => delete this.state.trackers[x]);
    }
    this._save();
  }

  untrack(id) {
    const t = this.state.trackers[id];
    if (t && !t.endedAt) { t.endedAt = this.now(); this._save(); }
  }

  tracker(id) { const t = this.state.trackers[id]; return t ? { ...t } : null; }

  rates() {
    const now = this.now();
    return { week: estimateRate(this.state.segments.week, now, this.metric), five: estimateRate(this.state.segments.five, now, this.metric) };
  }

  /** For the UI / the store: the latest reading, the learned rates, the sampler's health. */
  view() {
    return { ...(this.provider === 'codex' ? { provider: 'codex' } : {}), latest: this.state.latest, rates: this.rates(), lastTry: this.lastTry || null, error: this.error, counts: { week: this.state.segments.week.length, five: this.state.segments.five.length } };
  }
}

module.exports = {
  LogScanner, UsageCalibrator, ingest, estimateRate, emptyState, weightOf, normModel, STORE_KEY,
  SAMPLE_ACTIVE_MS, SAMPLE_IDLE_MS, MAX_GAP_MS,
};
