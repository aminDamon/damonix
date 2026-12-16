'use strict';
// Scheduled tasks (idea_1): prompts that run on their own at a set time.
// Stored in electron-store under `schedules` as a flat array. Pure logic + injected callbacks, so it is testable
// without Electron. The caller supplies `run(schedule)` (starts the prompt, returns a promise of the result) and
// `canRun(schedule)` (false while the chat/app has no free task slot or the session is gone).

const crypto = require('crypto');

const KINDS = ['once', 'interval', 'daily'];
const MAX_PROMPT = 4000;
const MAX_SCHEDULES = 50;
const MIN_INTERVAL_MIN = 1;
const MAX_INTERVAL_MIN = 60 * 24 * 30;
const TICK_MS = 15000;

function fail(msg) { const e = new Error(msg); e.code = 'BAD_SCHEDULE'; return e; }

function parseTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
  if (!m) return null;
  const h = Number(m[1]); const min = Number(m[2]);
  return h > 23 || min > 59 ? null : { h, min };
}

/** Next run time (ms epoch) strictly after `from`, or null when a schedule never runs again. */
function computeNext(s, from) {
  if (s.kind === 'once') return s.runAt && s.runAt > from ? s.runAt : null;
  if (s.kind === 'interval') return from + s.everyMinutes * 60000;
  if (s.kind === 'daily') {
    const t = parseTime(s.time);
    if (!t) return null;
    const d = new Date(from);
    d.setHours(t.h, t.min, 0, 0);
    if (d.getTime() <= from) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}

/** Validates raw user input; returns the editable fields only. */
function sanitize(raw, now) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const kind = String(r.kind || '');
  if (!KINDS.includes(kind)) throw fail('kind must be once, interval or daily');
  const prompt = String(r.prompt || '').trim();
  if (!prompt) throw fail('prompt is required');
  if (prompt.length > MAX_PROMPT) throw fail(`prompt is longer than ${MAX_PROMPT} chars`);
  const out = { kind, prompt, title: String(r.title || '').trim().slice(0, 80), enabled: r.enabled !== false };
  if (kind === 'once') {
    const at = typeof r.runAt === 'number' ? r.runAt : Date.parse(r.runAt);
    if (!Number.isFinite(at)) throw fail('runAt is not a valid date');
    if (at <= now) throw fail('runAt must be in the future');
    out.runAt = at;
  } else if (kind === 'interval') {
    const n = Math.floor(Number(r.everyMinutes));
    if (!Number.isFinite(n) || n < MIN_INTERVAL_MIN || n > MAX_INTERVAL_MIN) throw fail(`everyMinutes must be ${MIN_INTERVAL_MIN}..${MAX_INTERVAL_MIN}`);
    out.everyMinutes = n;
  } else {
    const t = parseTime(r.time);
    if (!t) throw fail('time must be HH:MM');
    out.time = `${String(t.h).padStart(2, '0')}:${String(t.min).padStart(2, '0')}`;
  }
  return out;
}

class Scheduler {
  /**
   * @param {{get:Function,set:Function}} store electron-store (or a stub)
   * @param {{run:Function, canRun?:Function, now?:Function, onChange?:Function}} hooks
   */
  constructor(store, { run, canRun = () => true, now = Date.now, onChange = () => {} } = {}) {
    this.store = store;
    this.run = run;
    this.canRun = canRun;
    this.now = now;
    this.onChange = onChange;
    this.running = new Set(); // schedule ids whose last run is still in flight (no overlap)
    this.timer = null;
  }

  _all() { const v = this.store.get('schedules'); return Array.isArray(v) ? v : []; }
  _save(list) { this.store.set('schedules', list); this.onChange(); }

  list(sessionId) {
    return this._all().filter((s) => !sessionId || s.sessionId === sessionId).map((s) => ({ ...s, running: this.running.has(s.id) }));
  }

  create(sessionId, raw) {
    const list = this._all();
    if (list.length >= MAX_SCHEDULES) throw fail(`at most ${MAX_SCHEDULES} schedules`);
    const now = this.now();
    const f = sanitize(raw, now);
    const s = { id: crypto.randomUUID(), sessionId, ...f, createdAt: now, lastRunAt: null, lastStatus: null, lastError: null };
    s.nextRunAt = s.enabled ? computeNext(s, now) : null;
    list.push(s);
    this._save(list);
    return s;
  }

  update(id, patch) {
    const list = this._all();
    const i = list.findIndex((s) => s.id === id);
    if (i < 0) return null;
    const now = this.now();
    // Merge so partial patches (e.g. only `enabled`) keep the other fields; a `once` in the past is only OK when disabled.
    const merged = { ...list[i], ...(patch || {}) };
    const onlyToggle = patch && Object.keys(patch).every((k) => k === 'enabled');
    const f = onlyToggle && merged.kind === 'once' && merged.runAt <= now
      ? { ...list[i], enabled: merged.enabled !== false }
      : { ...list[i], ...sanitize(merged, now) };
    const s = { ...list[i], ...f };
    s.nextRunAt = s.enabled ? computeNext(s, now) : null;
    if (s.enabled && s.nextRunAt === null) s.enabled = false; // a finished one-shot cannot be re-armed without a new date
    list[i] = s;
    this._save(list);
    return s;
  }

  remove(id) {
    const list = this._all();
    const next = list.filter((s) => s.id !== id);
    if (next.length === list.length) return false;
    this._save(next);
    return true;
  }

  /** Drops every schedule of a deleted chat. */
  removeForSession(sessionId) {
    const list = this._all();
    const next = list.filter((s) => s.sessionId !== sessionId);
    if (next.length !== list.length) this._save(next);
  }

  /** Starts every due schedule once. A due schedule without a free slot simply waits for the next tick. */
  tick() {
    const now = this.now();
    const list = this._all();
    let changed = false;
    for (const s of list) {
      if (!s.enabled || !s.nextRunAt || s.nextRunAt > now) continue;
      if (this.running.has(s.id)) continue; // previous run still going: skip, do not stack
      let allowed = false;
      try { allowed = this.canRun(s); } catch { allowed = false; }
      if (!allowed) continue;
      // Missed runs (app was closed) fire once; the next time is computed from now, never as a burst of catch-ups.
      s.lastRunAt = now;
      s.lastStatus = 'running';
      s.lastError = null;
      s.nextRunAt = computeNext(s, now);
      if (s.kind === 'once' || s.nextRunAt === null) s.enabled = false;
      changed = true;
      this._launch(s.id, { ...s });
    }
    if (changed) this._save(list);
  }

  _launch(id, snapshot) {
    this.running.add(id);
    let p;
    try { p = Promise.resolve(this.run(snapshot)); } catch (e) { p = Promise.reject(e); }
    p.then((r) => (r && r.ok === false ? { status: 'error', error: r.error || r.code || 'failed' } : { status: 'ok', error: null }),
      (e) => ({ status: 'error', error: e && e.message ? e.message : String(e) }))
      .then(({ status, error }) => {
        this.running.delete(id);
        const list = this._all();
        const s = list.find((x) => x.id === id);
        if (!s) return;
        s.lastStatus = status;
        s.lastError = error;
        this._save(list);
      });
  }

  start() {
    if (this.timer) return;
    // A schedule left as 'running' by a crash/quit must not stay that way.
    const list = this._all();
    let dirty = false;
    for (const s of list) if (s.lastStatus === 'running') { s.lastStatus = 'interrupted'; dirty = true; }
    if (dirty) this._save(list);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    if (this.timer.unref) this.timer.unref();
    this.tick();
  }

  stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
}

module.exports = { Scheduler, computeNext, sanitize, parseTime, KINDS, MAX_PROMPT, MAX_SCHEDULES };
