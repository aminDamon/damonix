'use strict';
/**
 * Auto tasks (founder mode): scheduled work aminDamon proposes and the user approves, e.g. "make two videos a day by
 * these rules" or "publish this post once, on Friday at 18:00". Pure time logic + a runner with injected hooks, so it
 * is testable without Electron.
 *
 * Cadences:
 *   once      one or more fixed dates ("dates") at the given times; the task completes when every run is done
 *   daily     every day at "times"
 *   weekly    on weekdays "days" (0=sun..6=sat) at "times"
 *   monthly   on month days "monthDays" (1..31, -1 = last day; 31 in a short month = its last day) at "times"
 *   interval  every "every" minutes, optionally anchored at times[0] and limited to the daily window "between"
 *
 * Every (date|weekday|month day,) time pair is a SLOT (an interval task has one slot, "every"). A recurring slot becomes
 * due at its time and stays due until it is done or until the same slot comes round again. So a slot that cannot start
 * on time (no internet, app closed, no free task slot) moves to the first later moment the app is online and has room;
 * it never stacks up into a burst of catch-up runs. A one-time slot stays due until it runs (or is skipped as too late).
 *
 * Options (all optional): startDate / endDate ("YYYY-MM-DD", local, inclusive), maxRuns (stop after N scheduled runs),
 * skipIfLateMin (a run that would start more than N minutes late is skipped instead), retries + retryAfterMin (re-run a
 * failed or interrupted run). The user can also start a run at any time ("run now"); manual runs and retries do not
 * count towards maxRuns. A task with nothing left to run becomes 'completed'.
 *
 * Task shape (stored in founder-store under ProjectState.autoTasks):
 *   { id, title, prompt, cadence, times[], days[], monthDays[], dates[], every, between, startDate, endDate, maxRuns,
 *     skipIfLateMin, retries, retryAfterMin, reason, status: 'proposed'|'active'|'paused'|'completed', proposal|null,
 *     createdAt, updatedAt, activeSince, completedAt, done: { [slotKey]: occurrenceMs }, runCount,
 *     manual: null|{at}, retry: null|{key,time,occurrence,attempt,at}, runs: [Run], waiting: null|{reason,since} }
 *   Run = { at, slot, time, scheduledFor, kind: 'scheduled'|'manual'|'retry', attempt, sessionId,
 *           status: 'running'|'ok'|'error'|'interrupted'|'skipped', error, delayedMin, endedAt }
 */

const CADENCES = ['once', 'daily', 'weekly', 'monthly', 'interval'];
const CADENCE_ALIASES = { 'one-time': 'once', one_time: 'once', onetime: 'once', single: 'once', 'one time': 'once', day: 'daily', week: 'weekly', month: 'monthly', every: 'interval', repeat: 'interval', hourly: 'interval' };
const LIMITS = { PROMPT: 20000, TITLE: 120, REASON: 600, RUNS: 50, RETRIES: 5, MIN_EVERY_MIN: 5, MAX_EVERY_MIN: 31 * 1440, RETRY_AFTER_MIN: 10, MAX_RETRY_AFTER_MIN: 1440 };
const DAY_MS = 86400000;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

class AutoTaskError extends Error {
  constructor(message) { super(message); this.code = 'BAD_AUTO_TASK'; }
}

const str = (v) => String(v == null ? '' : v).trim();
const list = (v) => (Array.isArray(v) ? v : v != null && v !== '' ? [v] : []);
const pad = (n) => String(n).padStart(2, '0');

function parseTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(str(t));
  if (!m) return null;
  const h = Number(m[1]); const min = Number(m[2]);
  return h > 23 || min > 59 ? null : { h, min, text: `${pad(h)}:${pad(min)}` };
}

function parseDay(d) {
  if (Number.isInteger(d) && d >= 0 && d <= 6) return d;
  const i = DAY_NAMES.indexOf(str(d).toLowerCase().slice(0, 3));
  return i >= 0 ? i : null;
}

/** Day of month: 1..31, or -1 for the last day ("last", -1). */
function parseMonthDay(d) {
  if (d === -1 || /^(last|-1)$/i.test(str(d))) return -1;
  const n = Number(str(d));
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : null;
}

/** "YYYY-MM-DD" (local calendar date) -> { y, m, d, text } or null. */
function parseDate(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(str(s));
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return { y, m: mo, d, text: `${y}-${pad(mo)}-${pad(d)}` };
}
const dayStart = (text) => { const p = parseDate(text); return p ? new Date(p.y, p.m - 1, p.d).getTime() : null; };
const dayEnd = (text) => { const p = parseDate(text); return p ? new Date(p.y, p.m - 1, p.d + 1).getTime() - 1 : null; };

/** Minutes from 90, "90", "90m", "2h", "1.5 hours", "1d". */
function parseEvery(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  const m = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)?$/i.exec(str(v));
  if (!m) return null;
  const n = Number(m[1]); const u = (m[2] || 'm')[0].toLowerCase();
  return Math.round(n * (u === 'h' ? 60 : u === 'd' ? 1440 : 1));
}

function fmtEvery(min) {
  if (min % 1440 === 0) return `${min / 1440}d`;
  if (min % 60 === 0) return `${min / 60}h`;
  return min > 60 ? `${Math.floor(min / 60)}h${min % 60}m` : `${min}m`;
}

function optInt(v, name, lo, hi) {
  if (v == null || v === '' || v === false) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new AutoTaskError(`${name} must be a whole number from ${lo} to ${hi}`);
  return n;
}

function parseTimes(raw) {
  const times = [];
  for (const t of list(raw)) {
    const p = parseTime(t);
    if (!p) throw new AutoTaskError(`time "${t}" is not HH:MM (24h)`);
    if (!times.includes(p.text)) times.push(p.text);
  }
  return times.sort();
}

/**
 * Validates aminDamon's fields; returns the normalised schedule (see the task shape above). Throws AutoTaskError.
 * `now` (optional) rejects a one-time task whose every run is already in the past.
 */
function sanitize(raw, { now = null } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const title = str(r.title).replace(/\s+/g, ' ').slice(0, LIMITS.TITLE);
  if (title.length < 3) throw new AutoTaskError('title is required');
  const prompt = str(r.prompt);
  if (prompt.length < 20) throw new AutoTaskError('prompt is required (the full instructions of one run, at least 20 chars)');
  if (prompt.length > LIMITS.PROMPT) throw new AutoTaskError(`prompt is longer than ${LIMITS.PROMPT} chars`);

  let cadence = str(r.cadence).toLowerCase();
  if (!cadence) cadence = r.at || r.date || r.dates ? 'once' : r.every || r.every_minutes ? 'interval' : '';
  cadence = CADENCE_ALIASES[cadence] || cadence;
  if (!CADENCES.includes(cadence)) throw new AutoTaskError(`cadence must be one of ${CADENCES.map((c) => `"${c}"`).join(', ')}`);

  // "at": "2026-12-10 14:00" is shorthand for one date + one time.
  let rawTimes = r.times;
  let rawDates = r.dates ?? r.date;
  if (r.at != null && cadence === 'once') {
    const m = /^(\S+)[ T](\S+)$/.exec(str(r.at));
    if (!m) throw new AutoTaskError(`at "${r.at}" is not "YYYY-MM-DD HH:MM"`);
    rawDates = [...list(rawDates), m[1]];
    rawTimes = [...list(rawTimes), m[2]];
  }
  let times = parseTimes(rawTimes);
  let days = []; let monthDays = []; let dates = []; let every = null; let between = null;

  if (cadence === 'interval') {
    every = parseEvery(r.every_minutes ?? r.everyMinutes ?? r.every ?? (str(r.cadence).toLowerCase() === 'hourly' ? 60 : null));
    if (every == null) throw new AutoTaskError('interval needs "every_minutes" (or "every": "90m" / "2h" / "1d")');
    if (every < LIMITS.MIN_EVERY_MIN || every > LIMITS.MAX_EVERY_MIN) throw new AutoTaskError(`every must be from ${LIMITS.MIN_EVERY_MIN} minutes to ${LIMITS.MAX_EVERY_MIN / 1440} days`);
    times = times.slice(0, 1); // optional anchor: the grid runs through this time of day
    if (r.between != null && r.between !== '') {
      const parts = Array.isArray(r.between) ? r.between : str(r.between).split(/\s*[-–]\s*/);
      const a = parseTime(parts[0]); const b = parseTime(parts[1]);
      if (!a || !b || parts.length !== 2) throw new AutoTaskError('between must be ["HH:MM","HH:MM"] (the daily window runs may start in)');
      if (a.text === b.text) throw new AutoTaskError('between needs two different times');
      between = [a.text, b.text];
    }
  } else if (!times.length) {
    throw new AutoTaskError('times is required: one or more "HH:MM" (24h, local time)');
  }

  if (cadence === 'weekly') {
    for (const d of list(r.days)) {
      const p = parseDay(d);
      if (p === null) throw new AutoTaskError(`day "${d}" is not a weekday (sun..sat)`);
      if (!days.includes(p)) days.push(p);
    }
    if (!days.length) throw new AutoTaskError('weekly needs "days", e.g. ["mon","thu"]');
    days.sort((a, b) => a - b);
  }
  if (cadence === 'monthly') {
    for (const d of list(r.month_days ?? r.monthDays ?? r.days)) {
      const p = parseMonthDay(d);
      if (p === null) throw new AutoTaskError(`month day "${d}" is not 1..31 or "last"`);
      if (!monthDays.includes(p)) monthDays.push(p);
    }
    if (!monthDays.length) throw new AutoTaskError('monthly needs "month_days", e.g. [1, 15] or ["last"]');
    monthDays.sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b));
  }
  if (cadence === 'once') {
    for (const d of list(rawDates)) {
      const p = parseDate(d);
      if (!p) throw new AutoTaskError(`date "${d}" is not YYYY-MM-DD`);
      if (!dates.includes(p.text)) dates.push(p.text);
    }
    if (!dates.length) throw new AutoTaskError('once needs "date" ("YYYY-MM-DD") or "dates", or "at": "YYYY-MM-DD HH:MM"');
    dates.sort();
    if (now != null) {
      const future = slots({ cadence, dates, times }).some((s) => s.at > now - 60000);
      if (!future) throw new AutoTaskError('every run of this one-time task is in the past: pick a future date/time');
    }
  }

  const startDate = r.start_date ?? r.startDate ?? null;
  const endDate = r.end_date ?? r.endDate ?? r.until ?? null;
  if (startDate != null && startDate !== '' && !parseDate(startDate)) throw new AutoTaskError(`start_date "${startDate}" is not YYYY-MM-DD`);
  if (endDate != null && endDate !== '' && !parseDate(endDate)) throw new AutoTaskError(`end_date "${endDate}" is not YYYY-MM-DD`);
  const sd = startDate ? parseDate(startDate).text : null;
  const ed = endDate ? parseDate(endDate).text : null;
  if (sd && ed && ed < sd) throw new AutoTaskError('end_date is before start_date');

  const retries = optInt(r.retries, 'retries', 0, LIMITS.RETRIES) || 0;
  return {
    title, prompt, cadence, times, days, monthDays, dates, every, between,
    startDate: sd, endDate: ed,
    maxRuns: optInt(r.max_runs ?? r.maxRuns, 'max_runs', 1, 100000),
    skipIfLateMin: optInt(r.skip_if_late_min ?? r.skipIfLateMin, 'skip_if_late_min', 1, 100000),
    retries,
    retryAfterMin: retries ? optInt(r.retry_after_min ?? r.retryAfterMin, 'retry_after_min', 1, LIMITS.MAX_RETRY_AFTER_MIN) || LIMITS.RETRY_AFTER_MIN : null,
    reason: str(r.reason).slice(0, LIMITS.REASON),
  };
}

function monthDate(y, m, mday, h, min) {
  const first = new Date(y, m, 1);
  const Y = first.getFullYear(); const M = first.getMonth();
  const dim = new Date(Y, M + 1, 0).getDate();
  return new Date(Y, M, mday === -1 ? dim : Math.min(mday, dim), h, min, 0, 0).getTime();
}

function minuteOfDay(t) { const p = parseTime(t); return p ? p.h * 60 + p.min : null; }

function inWindow(win, ms) {
  if (!win) return true;
  const d = new Date(ms); const m = d.getHours() * 60 + d.getMinutes();
  return win.from <= win.to ? m >= win.from && m <= win.to : m >= win.from || m <= win.to;
}

function intervalAnchor(task, t0) {
  const base = task.startDate ? dayStart(task.startDate) : (task.activeSince || task.createdAt || 0);
  if (!t0) return base;
  const d = new Date(base);
  d.setHours(t0.h, t0.min, 0, 0);
  return d.getTime();
}

/** Every slot of a task: [{ key, kind, time, ... }]. */
function slots(task) {
  const out = [];
  const times = (task.times || []).map(parseTime).filter(Boolean);
  switch (task.cadence) {
    case 'once':
      for (const ds of task.dates || []) {
        const d = parseDate(ds);
        if (!d) continue;
        for (const t of times) out.push({ kind: 'once', key: `${d.text} ${t.text}`, time: `${d.text} ${t.text}`, at: new Date(d.y, d.m - 1, d.d, t.h, t.min, 0, 0).getTime() });
      }
      break;
    case 'weekly':
      for (const d of task.days || []) for (const t of times) out.push({ kind: 'weekly', key: `${DAY_NAMES[d]}-${t.text}`, day: d, h: t.h, min: t.min, time: t.text });
      break;
    case 'monthly':
      for (const md of task.monthDays || []) for (const t of times) out.push({ kind: 'monthly', key: `m${md === -1 ? 'last' : md}-${t.text}`, mday: md, h: t.h, min: t.min, time: t.text });
      break;
    case 'interval': {
      const every = (Number(task.every) || 0) * 60000;
      if (!every) break;
      const win = Array.isArray(task.between) ? { from: minuteOfDay(task.between[0]), to: minuteOfDay(task.between[1]) } : null;
      out.push({ kind: 'interval', key: 'every', time: `every ${fmtEvery(task.every)}`, every, anchor: intervalAnchor(task, times[0]), window: win && win.from != null && win.to != null ? win : null });
      break;
    }
    default:
      for (const t of times) out.push({ kind: 'daily', key: t.text, day: null, h: t.h, min: t.min, time: t.text });
  }
  return out;
}

const GRID_STEPS = 5000; // an interval window can exclude at most ~1 day of grid points (>= 5 min apart)

/** Most recent occurrence (ms) of a slot at or before `now` (local time), or null. */
function lastOccurrence(slot, now) {
  if (slot.kind === 'once') return slot.at <= now ? slot.at : null;
  if (slot.kind === 'interval') {
    let k = Math.floor((now - slot.anchor) / slot.every);
    for (let i = 0; i < GRID_STEPS; i++, k--) { const t = slot.anchor + k * slot.every; if (inWindow(slot.window, t)) return t; }
    return null;
  }
  if (slot.kind === 'monthly') {
    const d = new Date(now);
    for (let back = 0; back < 3; back++) { const c = monthDate(d.getFullYear(), d.getMonth() - back, slot.mday, slot.h, slot.min); if (c <= now) return c; }
    return null;
  }
  const d = new Date(now);
  d.setHours(slot.h, slot.min, 0, 0);
  if (slot.day == null) {
    if (d.getTime() > now) d.setDate(d.getDate() - 1);
  } else {
    d.setDate(d.getDate() - ((d.getDay() - slot.day + 7) % 7));
    if (d.getTime() > now) d.setDate(d.getDate() - 7);
  }
  return d.getTime();
}

/** Next occurrence (ms) of a slot strictly after `now`, or null. */
function nextOccurrence(slot, now) {
  if (slot.kind === 'once') return slot.at > now ? slot.at : null;
  if (slot.kind === 'interval') {
    let k = Math.floor((now - slot.anchor) / slot.every) + 1;
    for (let i = 0; i < GRID_STEPS; i++, k++) { const t = slot.anchor + k * slot.every; if (t > now && inWindow(slot.window, t)) return t; }
    return null;
  }
  if (slot.kind === 'monthly') {
    const d = new Date(now);
    for (let f = 0; f < 3; f++) { const c = monthDate(d.getFullYear(), d.getMonth() + f, slot.mday, slot.h, slot.min); if (c > now) return c; }
    return null;
  }
  const d = new Date(lastOccurrence(slot, now));
  d.setDate(d.getDate() + (slot.day == null ? 1 : 7));
  return d.getTime();
}

const reachedMax = (task) => !!task.maxRuns && (task.runCount || 0) >= task.maxRuns;
function inBounds(task, ms) {
  if (task.startDate && ms < dayStart(task.startDate)) return false;
  if (task.endDate && ms > dayEnd(task.endDate)) return false;
  return true;
}

/**
 * Due slots of a task, manual first, then oldest first: [{ key, time, occurrence, manual?, attempt? }].
 * A recurring slot is due when its latest occurrence is after the task was (re)activated, lies inside the start/end
 * dates and was not done yet (older missed occurrences are superseded by the latest one). A one-time slot is due from
 * its time until it ran. A "run now" request is due even while the task is paused or completed.
 */
function dueSlots(task, now) {
  if (!task || task.status === 'proposed') return [];
  const manual = task.manual && task.manual.at ? [{ key: 'manual', time: 'now', occurrence: task.manual.at, manual: true }] : [];
  if (task.status !== 'active') return manual;
  const out = [];
  if (task.retry && task.retry.at <= now) out.push({ key: task.retry.key, time: task.retry.time, occurrence: task.retry.occurrence, attempt: task.retry.attempt });
  if (!reachedMax(task)) {
    const since = task.activeSince || 0;
    const done = task.done || {};
    for (const s of slots(task)) {
      const occurrence = lastOccurrence(s, now);
      if (occurrence == null) continue;
      if (s.kind !== 'once' && occurrence < since) continue;
      if (!inBounds(task, occurrence)) continue;
      if ((done[s.key] || 0) >= occurrence) continue;
      out.push({ key: s.key, time: s.time, occurrence });
    }
  }
  return [...manual, ...out.sort((a, b) => a.occurrence - b.occurrence)];
}

/** Next planned start (ms) for the UI: now-ish when a slot is already due, else the earliest future slot, else null. */
function nextRunAt(task, now) {
  if (!task || task.status === 'proposed') return null;
  const due = dueSlots(task, now);
  if (due.length) return due[0].occurrence;
  if (task.status !== 'active') return null;
  let best = task.retry ? task.retry.at : null;
  if (!reachedMax(task)) {
    const startMs = task.startDate ? dayStart(task.startDate) : null;
    const endMs = task.endDate ? dayEnd(task.endDate) : null;
    for (const s of slots(task)) {
      const n = nextOccurrence(s, startMs != null ? Math.max(now, startMs - 1) : now);
      if (n == null || (endMs != null && n > endMs)) continue;
      if (best === null || n < best) best = n;
    }
  }
  return best;
}

/** Why an active task has nothing left to run (it should become 'completed'), or null while it still has work. */
function finishedReason(task, now) {
  if (!task || task.status !== 'active' || task.manual || task.retry) return null;
  if (dueSlots(task, now).length || nextRunAt(task, now) !== null) return null;
  if (reachedMax(task)) return `reached ${task.maxRuns} run${task.maxRuns === 1 ? '' : 's'}`;
  if (task.cadence === 'once') return 'every one-time run is done';
  if (task.endDate) return `end date ${task.endDate} passed`;
  return 'nothing left to run';
}

/** Human summary of the schedule (English, for logs, aminDamon's context and the run header). */
function describe(t) {
  const times = (t.times || []).join(', ');
  let s;
  switch (t.cadence) {
    case 'once': s = `once on ${(t.dates || []).join(', ')} at ${times}`; break;
    case 'weekly': s = `weekly on ${(t.days || []).map((d) => DAY_NAMES[d]).join(',')} at ${times}`; break;
    case 'monthly': s = `monthly on day ${(t.monthDays || []).map((d) => (d === -1 ? 'last' : d)).join(',')} at ${times}`; break;
    case 'interval': s = `every ${fmtEvery(t.every || 0)}${times ? ` from ${times}` : ''}${Array.isArray(t.between) ? ` between ${t.between[0]}-${t.between[1]}` : ''}`; break;
    default: s = `daily at ${times}`;
  }
  const opts = [];
  if (t.startDate) opts.push(`from ${t.startDate}`);
  if (t.endDate) opts.push(`until ${t.endDate}`);
  if (t.maxRuns) opts.push(`max ${t.maxRuns} runs`);
  if (t.skipIfLateMin) opts.push(`skip if >${t.skipIfLateMin} min late`);
  if (t.retries) opts.push(`${t.retries} retr${t.retries === 1 ? 'y' : 'ies'} after ${t.retryAfterMin || LIMITS.RETRY_AFTER_MIN} min`);
  return opts.length ? `${s} (${opts.join(', ')})` : s;
}

/** The message aminDamon gets for one run. The header tells him the run is unattended. */
function runPrompt(task, slot, now) {
  const late = Math.round((now - slot.occurrence) / 60000);
  let when;
  if (slot.manual) when = 'extra run started by the user ("run now")';
  else {
    when = task.cadence === 'once' ? `one-time run at ${slot.time}` : `${describe({ ...task, startDate: null, endDate: null, maxRuns: null, skipIfLateMin: null, retries: 0 })}, slot ${slot.time}`;
    if (task.maxRuns && !slot.attempt) when += `, run ${Math.min((task.runCount || 0) + 1, task.maxRuns)} of ${task.maxRuns}`;
    if (slot.attempt) when += `, retry ${slot.attempt} of ${task.retries} after a failed run`;
    if (late >= 5) when += `, started ${late} min late`;
  }
  const kind = task.cadence === 'once' ? 'a one-time task' : 'a recurring task';
  return `[AUTO TASK “${task.title}” · ${when}]\n`
    + `This is a scheduled run of ${kind} the user approved. Nobody is watching: do the whole job end to end with your staff, `
    + 'do not ask the user questions (record anything only a human can do with "ask_user"), and finish with a short report of what was produced.'
    + (slot.attempt ? ' The previous attempt failed: check what it left behind and finish the job instead of starting over blindly.' : '')
    + '\n\n'
    + task.prompt;
}

/**
 * Periodic runner. Hooks:
 *   list()                  -> [{ projectPath, task }] of every runnable auto task (all founder projects)
 *   isOnline()              -> Promise<boolean>
 *   canStart()              -> boolean (a free app-wide task slot, app ready)
 *   start(projectPath, task, slot) -> Promise<{ sessionId, done: Promise<{ok,error}> }>
 *       creates the chat and starts the prompt; resolves once started, `done` settles when the run ends
 *   began(projectPath, taskId, slot, sessionId|null)   the slot is consumed (recorded as a 'running' run)
 *   finished(projectPath, taskId, slot, { ok, error }) the run ended
 *   setWaiting(projectPath, taskId, { reason: 'offline'|'busy', since } | null)
 *   skipped(projectPath, taskId, slot, lateMin)        optional: the slot was too late (skipIfLateMin) and is dropped
 *   complete(projectPath, taskId, reason)              optional: the task has nothing left to run
 */
class AutoTaskRunner {
  constructor(hooks, { now = Date.now, tickMs = 30000 } = {}) {
    this.h = hooks;
    this.now = now;
    this.tickMs = tickMs;
    this.running = new Set(); // task ids with a run in flight: one run per task at a time
    this.timer = null;
    this.ticking = false;
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      const due = [];
      for (const { projectPath, task } of this.h.list() || []) {
        const d = dueSlots(task, now);
        if (d.length) { due.push({ projectPath, task, slot: d[0] }); continue; }
        if (task.waiting) this.h.setWaiting(projectPath, task.id, null);
        if (!this.running.has(task.id) && this.h.complete) {
          const why = finishedReason(task, now);
          if (why) this.h.complete(projectPath, task.id, why);
        }
      }
      if (!due.length) return;
      due.sort((a, b) => (b.slot.manual ? 1 : 0) - (a.slot.manual ? 1 : 0) || a.slot.occurrence - b.slot.occurrence);
      let online = null;
      for (const item of due) {
        const { projectPath, task, slot } = item;
        if (this.running.has(task.id)) continue; // the previous run of this task is still going
        const lateMin = Math.round((now - slot.occurrence) / 60000);
        if (task.skipIfLateMin && !slot.manual && !slot.attempt && lateMin > task.skipIfLateMin && this.h.skipped) {
          this.h.skipped(projectPath, task.id, slot, lateMin);
          continue;
        }
        if (online === null) { try { online = !!(await this.h.isOnline()); } catch { online = false; } }
        if (!online) { this._wait(projectPath, task, 'offline'); continue; }
        let free = false;
        try { free = !!this.h.canStart(); } catch { free = false; }
        if (!free) { this._wait(projectPath, task, 'busy'); continue; }
        await this._launch(projectPath, task, slot);
      }
    } finally {
      this.ticking = false;
    }
  }

  _wait(projectPath, task, reason) {
    if (task.waiting && task.waiting.reason === reason) return;
    this.h.setWaiting(projectPath, task.id, { reason, since: this.now() });
  }

  async _launch(projectPath, task, slot) {
    this.running.add(task.id);
    const msg = (e) => (e && e.message ? e.message : String(e));
    let started;
    try {
      started = await this.h.start(projectPath, task, slot);
    } catch (err) {
      // Could not even create the chat: the slot is consumed with the error, so it does not retry every tick.
      this.h.began(projectPath, task.id, slot, null);
      this.running.delete(task.id);
      this.h.finished(projectPath, task.id, slot, { ok: false, error: msg(err) });
      return;
    }
    // The slot counts as done once the run has started, so a restart in the middle never runs it twice.
    this.h.began(projectPath, task.id, slot, started && started.sessionId);
    Promise.resolve(started && started.done)
      .then((r) => (r && r.ok === false ? { ok: false, error: r.error || 'failed' } : { ok: true, error: null }), (e) => ({ ok: false, error: msg(e) }))
      .then((r) => {
        this.running.delete(task.id);
        this.h.finished(projectPath, task.id, slot, r);
      });
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, this.tickMs);
    if (this.timer.unref) this.timer.unref();
    this.tick().catch(() => {});
  }

  stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
}

module.exports = {
  AutoTaskRunner, AutoTaskError, sanitize, slots, dueSlots, nextRunAt, finishedReason, describe, lastOccurrence, nextOccurrence,
  runPrompt, parseTime, parseDate, parseEvery, fmtEvery, CADENCES, LIMITS, DAY_MS, DAY_NAMES,
};
