'use strict';
/**
 * Autopilot mode: per-PROJECT mission state (main process only, pure + persistence).
 *
 * A project runs in one of three modes: Team (classic), Founder, or Autopilot. Autopilot is Founder mode without the
 * user in the loop: the user hands aminDamon ONE mission (a Markdown brief), a token budget for the WHOLE mission, a
 * duration (1 hour to 90 days) and a power level, and leaves. aminDamon first ASSESSES whether the time and tokens fit
 * the brief (if not, the mission waits for the user's decision; the clock has not started yet). Then he studies the
 * project, plans, hires (or not), schedules his own work sessions (auto tasks) spread over the time, and works until the
 * mission ends; nothing else waits for the user. Every run writes a report; the mission ends with a final report.
 * The company itself (staff, skills, memory, auto tasks) stays in founder-store.js.
 *
 * PACING (paceOf): the work is planned to end at about TARGET_SHARE of the budget, with a reserve for the final report,
 * and spread over the time: at any moment only a share of the work budget is released (a front share for the kickoff,
 * the rest linearly until the work ends). A new run starts only when the release covers it; each run gets a cap.
 * The work ends finalMargin before the deadline so the final report is delivered in time.
 *
 * Persisted in the per-account store under `autopilot`: { [projectKey]: ProjectState } with
 *   ProjectState = { projectPath, on, mission: Mission|null, archive: [Mission (trimmed)] }
 *   Mission = { id, title, brief, briefName, briefRev, briefSeenRev, budgetTokens, durationHours, power, createdAt,
 *     startedAt|null, endsAt|null (the clock starts after the assessment),
 *     status: 'assessing'|'review'|'kickoff'|'running'|'paused'|'finishing'|'completed'|'stopped', resumeTo, statusAt, endReason,
 *     assessment: null|{ at, verdict: 'ok'|'adjust'|'unknown', time, tokens, estimateTokens, estimateHours, suggestTokens,
 *                        suggestHours, summary, approach }, assessTries,
 *     plan, planAt, milestones: [{ id, title, status: 'todo'|'doing'|'done'|'blocked', note }], progress (0-100),
 *     additions: [string] (his additions to the brief), schedule: [{ at, title, goal, tokens, milestone }],
 *     tier: null|'personal'|'product'|'critical' (his judgment of how professional the result must be), tierWhy, tierAt,
 *     maxWeeklyPct: null|number (the most of the account's WEEKLY Claude limit the mission may use, in %),
 *     fiveHourGuard: null|number (no new run starts while the account's 5-hour window is at least this % used),
 *     usage: { total, costUsd, weightedUsd, fiveUsd, fiveReset }, kickoffTries, retryAt, resume (null | a cut-off run to continue: { runId, rootId, kind, sessionId, reason, notBefore, tries }), autoTaskIds, tasksReleased,
 *     runs: [Run], log: [{ at, kind, text }], final: null|{ at, report }, endedAt }
 *   Run = { id, kind: 'assess'|'kickoff'|'checkin'|'auto'|'final', title, sessionId, taskId, autoTaskId, startedAt, endedAt,
 *     status: 'running'|'ok'|'error'|'stopped'|'interrupted', error, stopReason, tokens, cap, costUsd, weightedUsd, report,
 *     live: [{ at, agent, text }] (what is happening right now, newest first) }
 *
 * Tokens are counted like the Usage panel (usage-report.js tokensOf): input + output + cache writes; cache reads are not
 * spent tokens.
 *
 * ACCOUNT LIMITS (usage-calibration.js): `weightedUsd` is the mission's spend at API list prices (cache reads included,
 * Opus weighs more than Sonnet). With the learned "spend per 1% of the weekly limit" (setQuota) it gives the mission's
 * share of the weekly limit; before any calibration the account's whole weekly increase since the mission began is used
 * (conservative). The weekly cap is paced like the token budget (released over the time, ~93% target, a final reserve).
 */

const STORE_KEY = 'autopilot';
const MIN_MS = 60000;
const HOUR_MS = 3600000;
const DAY_MS = 86400000;
const WEEK_MS = 7 * DAY_MS;
// How professional the result must be (aminDamon's judgment of the brief, budget, time; autopilot-prompts TIER_GUIDE).
const TIERS = ['personal', 'product', 'critical'];

const LIMITS = {
  BRIEF: 120000, // chars of the user's Markdown brief that are kept
  BRIEF_CONTEXT: 8000, // chars of the brief shown to aminDamon on every run (assessment and kickoff get it whole)
  PLAN: 6000, REPORT: 12000, FINAL: 30000, RUNS: 150, LOG: 300, MILESTONES: 30, TITLE: 80, NOTE: 300, ARCHIVE: 5,
  SCHEDULE: 40, ADDITIONS: 20, LIVE: 30, ASSESS_TEXT: 4000, PROMPT: 12000,
  MIN_BUDGET: 100000, MAX_BUDGET: 1000000000, MIN_HOURS: 1, MAX_HOURS: 90 * 24,
  MIN_PCT: 0.5, MAX_PCT: 100, MIN_GUARD: 30, MAX_GUARD: 100, DEFAULT_GUARD: 80,
};
const QUOTA_STALE_MS = 45 * 60000; // an account reading older than this does not hold runs back
const POWERS = ['low', 'medium', 'high'];
const STATUSES = ['assessing', 'review', 'kickoff', 'running', 'paused', 'finishing', 'completed', 'stopped'];
const ENDED = new Set(['completed', 'stopped']);
const PRESTART = new Set(['assessing', 'review']); // the clock has not started
const WORKING = new Set(['kickoff', 'running']);
const MILESTONE_STATUS = ['todo', 'doing', 'done', 'blocked'];
const LEVELS = ['ok', 'too_little', 'too_much'];
const TARGET_SHARE = 0.93; // plan the whole mission (final report included) to end at about this share of the budget
const RUN_MAX_SHARE = 0.45; // one run never gets more than this share of the work budget
const SLACK_SHARE = 0.08; // a run may go this far ahead of the released share
const FINAL_CAP = 150000;
const KICKOFF_RETRY_MS = 10 * MIN_MS;
const KICKOFF_TRIES = 3;
const KICKOFF_SHARE = 0.12; // the kickoff's token cap: this share of the work budget (at most the normal run cap)
// Resume of a cut-off run (app closed, network lost, Claude limit hit): the same work continues in the same chat.
const RESUME_TRIES = 4; // resumes of one run chain (the first run + its resumes) before it is given up
const RESUME_AFTER_RESTART_MS = 60 * 1000; // after the app was reopened (let it settle, the user may look first)
const RESUME_NETWORK_MS = 2 * 60 * 1000; // after a network error (the runner also waits until it is online)
const RESUME_LIMIT_MS = 30 * 60 * 1000; // after a Claude usage limit with no known reset time
const RESUME_ERROR_MS = 5 * 60 * 1000; // a final report that failed for another reason
const { providerName } = require('./providers/autopilot-policy');
const NETWORK_RE = /ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|network|connection (error|reset|refused|closed)|timed? ?out|offline|overloaded|\b(502|503|504|529)\b|api error: (5\d\d|connection)/i;
const LIMIT_RE = /usage limit|limit reached|rate.?limit|\b429\b|out of (credits|usage)|credit balance|quota exceeded|hit your limit|limit will reset|resets? (at|in)/i;

/** A run error that is worth resuming automatically: 'network' | 'limit' | null (with the reset time when the text has it). */
function transientOf(text, { provider, now = Date.now() } = {}) {
  const t = String(text || '');
  if (!t) return null;
  if (provider === 'codex') {
    if (/usage_limit_reached|rate_limit_exceeded|insufficient_quota|too many requests/i.test(t) || LIMIT_RE.test(t)) {
      const epoch = t.match(/resets?[_ ]at["']?\s*[:=]\s*["']?(\d{10,13})\b/i);
      const iso = t.match(/(?:resets?(?: at)?|try again (?:at|after))\s+(\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d:\d\d)?)/i);
      const delay = t.match(/(?:try again|resets?|retry)(?: after| in)\s+(\d+(?:\.\d+)?)\s*(seconds?|minutes?|hours?|s|m|h)\b/i);
      const clock = t.match(/try again at\s+(\d{1,2}):(\d{2})\s*(am|pm)?\b/i);
      let at = null;
      if (epoch) at = Number(epoch[1]) * (epoch[1].length === 10 ? 1000 : 1);
      else if (iso) at = Date.parse(iso[1]);
      else if (delay) at = now + Number(delay[1]) * ({ s: 1000, m: 60000, h: 3600000 }[delay[2][0].toLowerCase()]);
      else if (clock) {
        const d = new Date(now);
        const h = Number(clock[1]);
        d.setHours(clock[3] ? h % 12 + (/pm/i.test(clock[3]) ? 12 : 0) : h, Number(clock[2]), 0, 0);
        if (+d <= now) d.setDate(d.getDate() + 1);
        at = +d;
      }
      if (Number.isFinite(at) || !LIMIT_RE.test(t)) return { kind: 'limit', resetsAt: Number.isFinite(at) ? at : null };
    }
    if (/workspace routing discovery failed|stream disconnected|stream closed before|error sending request|connection (?:was )?(?:lost|terminated)|websocket.*(?:closed|disconnect)/i.test(t)) return { kind: 'network', resetsAt: null };
  }
  if (LIMIT_RE.test(t)) {
    const epoch = t.match(/limit reached\|(\d{10,13})/i);
    const at = epoch ? Number(epoch[1]) * (epoch[1].length === 10 ? 1000 : 1) : null;
    return { kind: 'limit', resetsAt: at && Number.isFinite(at) ? at : null };
  }
  if (NETWORK_RE.test(t)) return { kind: 'network', resetsAt: null };
  return null;
}
const ASSESS_RETRY_MS = 5 * MIN_MS;
const ASSESS_TRIES = 2;

class AutopilotError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const clip = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
const int = (v) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Math.round(Number(v)) : NaN);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const tokensOf = (u) => Math.max(0, Number(u && u.input) || 0) + Math.max(0, Number(u && u.output) || 0) + Math.max(0, Number(u && u.cacheWrite) || 0);
const newId = (p, now) => `${p}${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const fmtN = (x) => Math.round(Number(x) || 0).toLocaleString('en-US');

/** "3 hours", "1 day 6 hours", "2 weeks". */
function durationLabel(hours) {
  const h = Math.max(0, Math.round(Number(hours) || 0));
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'}`;
  if (h % 168 === 0) return `${h / 168} week${h === 168 ? '' : 's'}`;
  const d = Math.floor(h / 24);
  const r = h % 24;
  return `${d} day${d === 1 ? '' : 's'}${r ? ` ${r} hour${r === 1 ? '' : 's'}` : ''}`;
}

/** Validate the user's mission fields. Returns { title, brief, briefName, budgetTokens, durationHours, power }. Throws AutopilotError. */
function sanitizeMission(raw, { partial = false } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  if (!partial || r.brief !== undefined) {
    const brief = String(r.brief == null ? '' : r.brief).replace(/\r\n/g, '\n').trim();
    if (brief.length < 20) throw new AutopilotError('BAD_BRIEF', 'The mission file is empty or too short (at least 20 characters).');
    if (brief.length > LIMITS.BRIEF) throw new AutopilotError('BAD_BRIEF', `The mission file is too long (max ${fmtN(LIMITS.BRIEF)} characters).`);
    out.brief = brief;
    out.briefName = clip(r.briefName, 120) || 'mission.md';
  }
  if (!partial || r.budgetTokens !== undefined) {
    const w = int(r.budgetTokens);
    if (!(w >= LIMITS.MIN_BUDGET && w <= LIMITS.MAX_BUDGET)) throw new AutopilotError('BAD_BUDGET', `The token budget must be between ${fmtN(LIMITS.MIN_BUDGET)} and ${fmtN(LIMITS.MAX_BUDGET)}.`);
    out.budgetTokens = w;
  }
  // Duration in hours (1 hour .. 90 days). An older caller may send durationDays.
  const hoursRaw = r.durationHours !== undefined ? r.durationHours : r.durationDays !== undefined ? int(r.durationDays) * 24 : undefined;
  if (!partial || hoursRaw !== undefined) {
    const h = int(hoursRaw);
    if (!(h >= LIMITS.MIN_HOURS && h <= LIMITS.MAX_HOURS)) throw new AutopilotError('BAD_DURATION', `The duration must be 1 hour to ${LIMITS.MAX_HOURS / 24} days.`);
    out.durationHours = h;
  }
  if (!partial || r.power !== undefined) {
    const p = String(r.power || 'medium').trim().toLowerCase();
    if (!POWERS.includes(p)) throw new AutopilotError('BAD_POWER', 'The power level must be low, medium or high.');
    out.power = p;
  }
  if (!partial || r.maxWeeklyPct !== undefined) {
    const v = r.maxWeeklyPct;
    if (v === null || v === undefined || v === '' || Number(v) === 0) out.maxWeeklyPct = null;
    else {
      const x = Math.round(Number(v) * 10) / 10;
      if (!(x >= LIMITS.MIN_PCT && x <= LIMITS.MAX_PCT)) throw new AutopilotError('BAD_PCT', `The weekly-limit share must be ${LIMITS.MIN_PCT}% to ${LIMITS.MAX_PCT}% (or empty for no cap).`);
      out.maxWeeklyPct = x;
    }
  }
  if (!partial || r.fiveHourGuard !== undefined) {
    const v = r.fiveHourGuard;
    if (v === undefined && !partial) out.fiveHourGuard = LIMITS.DEFAULT_GUARD;
    else if (v === null || v === '' || v === false || Number(v) === 0) out.fiveHourGuard = null;
    else {
      const x = int(v);
      if (!(x >= LIMITS.MIN_GUARD && x <= LIMITS.MAX_GUARD)) throw new AutopilotError('BAD_GUARD', `The 5-hour guard must be ${LIMITS.MIN_GUARD}% to ${LIMITS.MAX_GUARD}% (or off).`);
      out.fiveHourGuard = x;
    }
  }
  if (!partial || r.title !== undefined) {
    let title = clip(r.title, LIMITS.TITLE).replace(/\s+/g, ' ');
    if (!title && out.brief) title = titleFromBrief(out.brief, out.briefName);
    if (title) out.title = title;
    else if (!partial) out.title = 'Mission';
  }
  return out;
}

/** First Markdown heading of the brief, else the file name without extension. */
function titleFromBrief(brief, name = '') {
  const h = /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/m.exec(String(brief || ''));
  const t = (h ? h[1] : String(name || '').replace(/\.[a-z0-9]+$/i, '')).replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
  return t.slice(0, LIMITS.TITLE) || 'Mission';
}

/**
 * Budget and time plan of a mission at `now`:
 * { budget, used, left, target, finalReserve, workCap, workLeft, released, ahead, nextAt, runCap, minStart, assessCap,
 *   finalCap, started, durationMs, finalMargin, workEnd, finalAt, front, checkinGap, scheduleWindow, timeLeft }
 */
/**
 * The mission's share of the account's limits: { week: { used, source, crossCheck, confidence }, five: { missionPct } }.
 * quota (from setQuota): { at, week:{used,resetsAt}, five:{used,resetsAt}, rates:{ week:{usdPerPct,tokensPerPct,confidence}, five }, trackers }
 */
function shareOf(m, quota) {
  if (quota?.provider === 'codex') {
    const tr = quota.trackers?.[m.id];
    const rate = quota.week && quota.rates?.week;
    const tokens = m.usage?.codexTokens || 0;
    const acct = quota.week && tr?.lastUsed != null ? tr.acctPct : null;
    const used = rate?.tokensPerPct > 0 ? tokens / rate.tokensPerPct : acct;
    const fiveRate = quota.five && quota.rates?.five?.tokensPerPct;
    const sameFive = m.usage?.codexFiveReset && Math.abs(m.usage.codexFiveReset - (quota.five?.resetsAt || 0)) <= 10 * MIN_MS;
    return {
      week: { used, source: rate ? 'calibrated' : acct != null ? 'account' : null, crossCheck: null,
        confidence: rate?.confidence || null, tokensPerPct: rate?.tokensPerPct || null, usdPerPct: null },
      five: { missionPct: fiveRate && sameFive ? (m.usage.codexFiveTokens || 0) / fiveRate : null },
    };
  }
  const w = Math.max(0, Number(m.usage && m.usage.weightedUsd) || 0);
  const rate = quota && quota.rates && quota.rates.week && quota.rates.week.usdPerPct > 0 ? quota.rates.week : null;
  const tr = quota && quota.trackers ? quota.trackers[m.id] : null;
  const acct = tr && Number.isFinite(tr.acctPct) && tr.lastUsed != null ? tr.acctPct : null;
  const crossCheck = acct != null && tr.localUsd > 0 ? acct * Math.min(1, w / tr.localUsd) : null;
  const used = rate ? w / rate.usdPerPct : acct;
  const r5 = quota && quota.rates && quota.rates.five && quota.rates.five.usdPerPct > 0 ? quota.rates.five : null;
  const sameFive = quota && quota.five && m.usage && m.usage.fiveReset && Math.abs(m.usage.fiveReset - (quota.five.resetsAt || 0)) <= 10 * MIN_MS;
  return {
    week: { used, source: rate ? 'calibrated' : acct != null ? 'account' : null, crossCheck, confidence: rate ? rate.confidence : null, tokensPerPct: rate ? rate.tokensPerPct : null, usdPerPct: rate ? rate.usdPerPct : null },
    five: { missionPct: r5 && sameFive ? (m.usage.fiveUsd || 0) / r5.usdPerPct : null },
  };
}

const TIME_OVER = /time is over/i;
const NEAR_RUN_MS = 45 * MIN_MS;

/**
 * Can the user extend the mission time, and what would move? null when it does not apply. Applies when the time ran
 * out with work budget left (status paused + timeUp, or an older mission that ended by its time), or when planned
 * sessions were missed (downtime) on a running mission.
 * { timeUp, missed: [schedule items that did not run], downtimeMs, suggestHours, workLeft }
 */
function extendHint(m, now) {
  if (!m || !m.startedAt) return null;
  const endedByTime = m.status === 'completed' && TIME_OVER.test(m.endReason || '');
  if (!(m.timeUp || endedByTime || WORKING.has(m.status) || m.status === 'paused')) return null;
  const p = paceOf(m, now);
  // Missed = planned sessions after the last work run that did not start (the app was off, offline or held).
  const lastRun = (m.runs || []).filter((r) => r.kind !== 'final' && r.startedAt).reduce((t, r) => Math.max(t, r.startedAt), m.startedAt);
  const missed = (m.schedule || []).filter((x) => x.at > lastRun + NEAR_RUN_MS && x.at < now - 2 * MIN_MS).sort((a, b) => a.at - b.at);
  const timeUp = !!m.timeUp || endedByTime;
  if (!timeUp && !missed.length) return null;
  const workLeft = Math.max(0, p.workCap - p.used);
  if (endedByTime && workLeft < p.minStart) return null;
  const downtimeMs = missed.length ? now - missed[0].at : 0;
  // Enough time for the sessions that did not run (their planned span) plus the final report margin; at least 6 h.
  const span = missed.length ? Math.max(...(m.schedule || []).map((x) => x.at)) - missed[0].at : 0;
  const need = (missed.length ? span + 2 * HOUR_MS : 24 * HOUR_MS) + p.finalMargin;
  const suggestHours = Math.max(6, Math.ceil(need / HOUR_MS));
  return { timeUp, missed: missed.map((x) => ({ at: x.at, title: x.title })), downtimeMs, suggestHours, workLeft };
}

function paceOf(m, now, quota = null) {
  const budget = Math.max(0, Number(m.budgetTokens) || 0);
  const used = Math.max(0, Number(m.usage && m.usage.total) || 0);
  const durationMs = Math.max(HOUR_MS, (Number(m.durationHours) || 1) * HOUR_MS);
  const target = Math.floor(budget * TARGET_SHARE);
  const finalReserve = Math.round(clamp(budget * 0.04, 12000, FINAL_CAP));
  const workCap = Math.max(0, target - finalReserve);
  const workLeft = Math.max(0, workCap - used);
  const minStart = Math.round(clamp(budget * 0.02, 8000, 100000));
  const finalMargin = Math.round(clamp(durationMs * 0.06, 10 * MIN_MS, 3 * HOUR_MS));
  // Short missions may front-load more (there is no "later"); long ones release their budget more evenly.
  const front = durationMs <= 3 * HOUR_MS ? 0.5 : durationMs <= DAY_MS ? 0.3 : durationMs <= WEEK_MS ? 0.2 : 0.12;
  const started = !!m.startedAt;
  const workEnd = started ? m.endsAt - finalMargin : null;
  const workSpan = started ? Math.max(MIN_MS, workEnd - m.startedAt) : durationMs - finalMargin;
  const frac = started ? clamp((now - m.startedAt) / workSpan, 0, 1) : 0;
  const releasedAt = (f) => workCap * Math.min(1, front + (1 - front) * f);
  const released = Math.round(releasedAt(frac));
  const slack = workCap * SLACK_SHARE;
  const ahead = started && used + minStart > released;
  let nextAt = null;
  if (ahead && workLeft >= minStart && workCap > 0) {
    const f = ((used + minStart) / workCap - front) / (1 - front);
    nextAt = f <= 1 ? Math.round(m.startedAt + clamp(f, 0, 1) * workSpan) : null;
  }
  let runCap = Math.round(Math.max(minStart, Math.min(workLeft, released + slack - used, workCap * RUN_MAX_SHARE)));
  // The weekly-limit cap, paced the same way (released over the time, ~93% target, a final reserve).
  const share = shareOf(m, quota);
  const cap = (quota?.provider !== 'codex' || (quota.week && now - quota.at <= QUOTA_STALE_MS)) && Number(m.maxWeeklyPct) > 0 ? Number(m.maxWeeklyPct) : null;
  const week = { ...share.week, cap, target: null, work: null, released: null, ahead: false, left: null, nextAt: null, exhausted: false };
  if (cap) {
    week.target = cap * TARGET_SHARE;
    week.work = week.target - cap * 0.04;
    week.released = week.work * Math.min(1, front + (1 - front) * frac);
    const minPct = cap * 0.02;
    if (week.used != null) {
      week.left = Math.max(0, week.work - week.used);
      week.exhausted = week.left < minPct;
      week.ahead = started && week.used + minPct > week.released;
      if (week.ahead && !week.exhausted) {
        const f = ((week.used + minPct) / week.work - front) / (1 - front);
        week.nextAt = f <= 1 ? Math.round(m.startedAt + clamp(f, 0, 1) * workSpan) : null;
      }
      week.over = week.used >= cap;
      // The weekly cap is a warning only: it does not hold sessions, cut a run's cap, stop a run or end the mission.
    }
  }
  const qFresh = quota && quota.at && now - quota.at <= QUOTA_STALE_MS;
  const fiveUsed = qFresh && quota.five ? quota.five.used : null;
  const guard = Number(m.fiveHourGuard) > 0 ? Number(m.fiveHourGuard) : null;
  const fiveHold = guard && fiveUsed != null && fiveUsed >= guard && quota.five.resetsAt && quota.five.resetsAt > now ? quota.five.resetsAt : null;
  const five = { used: fiveUsed, resetsAt: qFresh && quota.five ? quota.five.resetsAt : null, guard, hold: fiveHold, missionPct: share.five.missionPct };
  const anyAhead = ahead;
  const nextStart = Math.max(ahead ? nextAt || 0 : 0, fiveHold || 0) || null;
  return {
    budget, used, left: Math.max(0, budget - used), target, finalReserve, workCap, workLeft, released, ahead: anyAhead, nextAt: nextStart,
    tokensAhead: ahead, week, five, accountAt: quota && quota.at ? quota.at : null,
    runCap: Math.min(runCap, Math.max(workLeft, minStart)), minStart,
    assessCap: Math.round(clamp(budget * 0.05, 15000, 120000)),
    finalCap: Math.round(Math.max(10000, Math.min(finalReserve * 2, budget - used))),
    started, durationMs, finalMargin, front, workEnd, finalAt: workEnd, endsAt: m.endsAt || null,
    timeLeft: started ? Math.max(0, m.endsAt - now) : durationMs,
    checkinGap: Math.round(clamp(durationMs / 8, 15 * MIN_MS, 6 * HOUR_MS)),
    scheduleWindow: Math.round(clamp(durationMs / 4, 30 * MIN_MS, 12 * HOUR_MS)),
  };
}

/** Parse "YYYY-MM-DD HH:MM" (local time) or an ISO string / ms number. NaN when unreadable. */
function parseWhen(v) {
  if (typeof v === 'number') return v;
  const s = String(v || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0).getTime();
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

/** Older missions (weekly budget, days) → the current shape. Mutates and returns m. */
function migrateMission(m) {
  if (!m || typeof m !== 'object') return m;
  if (m.budgetTokens == null && m.weeklyTokens != null) {
    const days = Number(m.durationDays) || 7;
    m.budgetTokens = Math.round(m.weeklyTokens * Math.max(1, Math.ceil(days / 7)));
  }
  if (m.durationHours == null && m.durationDays != null) m.durationHours = Math.round(Number(m.durationDays) * 24);
  if (m.resume === undefined) m.resume = null;
  delete m.weeklyTokens; delete m.durationDays;
  if (m.status === 'budget') m.status = 'running';
  if (m.resumeTo === 'budget') m.resumeTo = 'running';
  if (!POWERS.includes(m.power)) m.power = 'medium';
  if (m.usage && m.usage.windows) delete m.usage.windows;
  for (const k of ['additions', 'schedule', 'milestones', 'runs', 'log', 'autoTaskIds', 'madeTaskIds', 'caughtUp']) if (!Array.isArray(m[k])) m[k] = [];
  if (m.assessment === undefined) m.assessment = null;
  if (!TIERS.includes(m.tier)) { m.tier = null; m.tierWhy = ''; m.tierAt = null; }
  if (m.maxWeeklyPct === undefined) m.maxWeeklyPct = null;
  if (m.fiveHourGuard === undefined) m.fiveHourGuard = null;
  if (m.usage && m.usage.weightedUsd === undefined) m.usage.weightedUsd = 0;
  return m;
}

class AutopilotStore {
  /** store: electron-store-like { get, set } (optional); keyOf(projectPath) -> stable project key. */
  constructor({ store = null, keyOf = (p) => String(p || ''), now = () => Date.now() } = {}) {
    this.store = store;
    this.keyOf = keyOf;
    this.now = now;
    this.projects = new Map(Object.entries((store && store.get(STORE_KEY)) || {}).filter(([, v]) => v && typeof v === 'object'));
    for (const st of this.projects.values()) { if (st.mission) migrateMission(st.mission); for (const a of st.archive || []) migrateMission(a); }
    this.listeners = new Set();
    this.quotaByProvider = new Map();
    this.quota = null; // account limits + calibration (usage-calibration.js), set by the main process
  }

  /** The account's latest limit reading, the learned rates and the mission trackers (see shareOf). */
  setQuota(quota) {
    this.quota = quota && typeof quota === 'object' ? quota : null;
    if (this.quota) this.quotaByProvider.set(this.quota.provider || 'claude', this.quota);
    else this.quotaByProvider.clear();
    for (const fn of this.listeners) { try { fn(null); } catch { /* ignore */ } }
  }

  quotaFor(provider = 'claude') {
    return this.quotaByProvider.get(provider) || null;
  }

  _pace(m, now = this.now()) { return paceOf(m, now, this.quota); }

  _save(key) {
    if (this.store) this.store.set(STORE_KEY, Object.fromEntries(this.projects));
    const st = key ? this.projects.get(key) : null;
    for (const fn of this.listeners) { try { fn(st ? st.projectPath : null); } catch { /* listener errors never break the store */ } }
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  _state(projectPath, create = false) {
    if (!projectPath) return null;
    const key = this.keyOf(projectPath);
    let st = this.projects.get(key);
    if (!st && create) { st = { projectPath, on: false, mission: null, archive: [] }; this.projects.set(key, st); }
    if (st) { st.projectPath = projectPath; if (!Array.isArray(st.archive)) st.archive = []; }
    return st ? { key, st } : null;
  }

  _mission(projectPath) {
    const s = this._state(projectPath);
    return s && s.st.mission ? { ...s, m: s.st.mission } : null;
  }

  _log(m, kind, text) {
    m.log = [{ at: this.now(), kind, text: clip(text, LIMITS.NOTE) }, ...(m.log || [])].slice(0, LIMITS.LOG);
  }

  _setStatus(m, status, text) {
    if (m.status === status) return;
    m.status = status;
    m.statusAt = this.now();
    if (text) this._log(m, 'status', text);
  }

  /** The clock starts: the work begins with the kickoff. */
  _startClock(m, why) {
    const now = this.now();
    m.startedAt = now;
    m.endsAt = now + m.durationHours * HOUR_MS;
    m.retryAt = null;
    this._setStatus(m, 'kickoff', `${why} The clock starts now: ${durationLabel(m.durationHours)} until ${new Date(m.endsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
  }

  // ---- mode ---------------------------------------------------------------------------------------------------------
  isOn(projectPath) { return !!this._state(projectPath)?.st.on; }

  /** Turn Autopilot mode on/off for a project. Off pauses a live mission (it resumes only when the user says so). */
  setOn(projectPath, on) {
    const { key, st } = this._state(projectPath, true);
    if (st.on === !!on) return this.get(projectPath);
    st.on = !!on;
    const m = st.mission;
    if (!on && m && !ENDED.has(m.status) && m.status !== 'paused') {
      m.resumeTo = m.status === 'finishing' ? 'running' : m.status;
      this._setStatus(m, 'paused', 'Paused: the project left Autopilot mode.');
    }
    this._save(key);
    return this.get(projectPath);
  }

  /** UI copy: the project state plus the mission's pace (budget/time plan). null when never used. */
  get(projectPath) {
    const s = this._state(projectPath);
    if (!s) return null;
    const out = clone(s.st);
    if (out.mission) {
      out.mission.pace = this._pace(s.st.mission);
      out.mission.running = (s.st.mission.runs || []).some((r) => r.status === 'running');
      out.mission.extendHint = extendHint(s.st.mission, this.now());
    }
    return out;
  }

  mission(projectPath) {
    const f = this._mission(projectPath);
    return f ? clone(f.m) : null;
  }

  /** A live (not ended) mission of a project in Autopilot mode, or null. */
  liveMission(projectPath) {
    const f = this._mission(projectPath);
    return f && f.st.on && !ENDED.has(f.m.status) ? clone(f.m) : null;
  }

  /** Every project in Autopilot mode with a live mission (for the runner). */
  liveMissions() {
    const out = [];
    for (const st of this.projects.values()) {
      if (st && st.on && st.mission && !ENDED.has(st.mission.status)) out.push({ projectPath: st.projectPath, mission: clone(st.mission) });
    }
    return out;
  }

  // ---- mission lifecycle (the user) ---------------------------------------------------------------------------------
  start(projectPath, raw, provider = 'claude') {
    const f = sanitizeMission(raw);
    const { key, st } = this._state(projectPath, true);
    if (st.mission && !ENDED.has(st.mission.status)) throw new AutopilotError('MISSION_LIVE', 'A mission is already running in this project. Finish or stop it first.');
    if (st.mission) st.archive = [trimForArchive(st.mission), ...st.archive].slice(0, LIMITS.ARCHIVE);
    const now = this.now();
    const m = {
      id: newId('ms', now), ...(provider !== 'claude' && { provider }), ...f, briefRev: 1, briefSeenRev: 0,
      createdAt: now, startedAt: null, endsAt: null,
      status: 'assessing', resumeTo: null, statusAt: now, endReason: null,
      assessment: null, assessTries: 0,
      plan: '', planAt: null, milestones: [], progress: 0, additions: [], schedule: [], tier: null, tierWhy: '', tierAt: null,
      usage: { total: 0, costUsd: 0, weightedUsd: 0, fiveUsd: 0, fiveReset: null }, kickoffTries: 0, retryAt: null, resume: null,
      autoTaskIds: [], madeTaskIds: [], caughtUp: [], tasksReleased: false,
      runs: [], log: [], final: null, endedAt: null,
    };
    this._log(m, 'start', `Mission created: “${m.title}” — ${fmtN(m.budgetTokens)} tokens${m.maxWeeklyPct ? ` and at most ${m.maxWeeklyPct}% of the weekly ${providerName(provider)} limit` : ''} for ${durationLabel(m.durationHours)}, power ${m.power}, from ${m.briefName}. aminDamon first checks whether the time and tokens fit.`);
    st.on = true;
    st.mission = m;
    this._save(key);
    return this.get(projectPath);
  }

  /** The user changes the budget, the duration, the power, the title or replaces the brief of the live mission. */
  update(projectPath, raw) {
    const f = this._mission(projectPath);
    if (!f || ENDED.has(f.m.status)) throw new AutopilotError('NO_MISSION', 'No running mission in this project.');
    const p = sanitizeMission(raw, { partial: true });
    const { m } = f;
    const changes = [];
    if (p.budgetTokens !== undefined && p.budgetTokens !== m.budgetTokens) {
      if (p.budgetTokens <= (m.usage?.total || 0)) throw new AutopilotError('BAD_BUDGET', `The mission already used ${fmtN(m.usage.total)} tokens: the budget must be larger.`);
      changes.push(`budget ${fmtN(m.budgetTokens)} → ${fmtN(p.budgetTokens)} tokens`);
      m.budgetTokens = p.budgetTokens;
    }
    if (p.durationHours !== undefined && p.durationHours !== m.durationHours) {
      if (m.startedAt) {
        const endsAt = m.startedAt + p.durationHours * HOUR_MS;
        if (endsAt <= this.now() + 15 * MIN_MS) throw new AutopilotError('BAD_DURATION', 'That duration has (almost) passed. Use "Finish now" to end the mission.');
        m.endsAt = endsAt;
      }
      changes.push(`duration ${durationLabel(m.durationHours)} → ${durationLabel(p.durationHours)}`);
      m.durationHours = p.durationHours;
    }
    if (p.power !== undefined && p.power !== m.power) { changes.push(`power ${m.power} → ${p.power}`); m.power = p.power; }
    if (p.maxWeeklyPct !== undefined && p.maxWeeklyPct !== (m.maxWeeklyPct ?? null)) { changes.push(`weekly-limit cap ${m.maxWeeklyPct ? `${m.maxWeeklyPct}%` : 'none'} → ${p.maxWeeklyPct ? `${p.maxWeeklyPct}%` : 'none'}`); m.maxWeeklyPct = p.maxWeeklyPct; }
    if (p.fiveHourGuard !== undefined && p.fiveHourGuard !== (m.fiveHourGuard ?? null)) { changes.push(`5-hour guard ${m.fiveHourGuard ? `${m.fiveHourGuard}%` : 'off'} → ${p.fiveHourGuard ? `${p.fiveHourGuard}%` : 'off'}`); m.fiveHourGuard = p.fiveHourGuard; }
    if (p.title && p.title !== m.title) { changes.push(`title “${p.title}”`); m.title = p.title; }
    if (p.brief !== undefined && p.brief !== m.brief) {
      m.brief = p.brief;
      m.briefName = p.briefName;
      m.briefRev = (m.briefRev || 1) + 1;
      changes.push(`new brief (${p.briefName})`);
    }
    if (!changes.length) return this.get(projectPath);
    this._log(m, 'user', `The user changed the mission: ${changes.join(', ')}.`);
    this._save(f.key);
    return this.get(projectPath);
  }

  /**
   * pause | resume | finish (final report now) | stop (end without a report) |
   * accept (after the assessment: start with the current values) | reassess (check the current values again).
   */
  control(projectPath, action) {
    const f = this._mission(projectPath);
    if (!f) throw new AutopilotError('NO_MISSION', 'No mission in this project.');
    const { m } = f;
    if (ENDED.has(m.status)) throw new AutopilotError('ENDED', 'The mission has already ended.');
    if (action === 'pause') {
      if (m.status === 'paused') throw new AutopilotError('BAD_STATE', 'The mission is already paused.');
      m.resumeTo = m.status === 'finishing' ? 'running' : m.status;
      this._setStatus(m, 'paused', `Paused by the user.${m.startedAt ? ' The deadline does not move.' : ''}`);
    } else if (action === 'resume') {
      if (m.status !== 'paused') throw new AutopilotError('BAD_STATE', 'Only a paused mission can be resumed.');
      if (!f.st.on) throw new AutopilotError('BAD_STATE', 'Switch the project to Autopilot mode first.');
      if (m.startedAt && this.now() >= this._pace(m).workEnd) throw new AutopilotError('TIME_OVER', 'The mission time is over: extend the time first (or finish now).');
      this._setStatus(m, m.resumeTo && m.resumeTo !== 'paused' ? m.resumeTo : (m.startedAt ? 'running' : 'assessing'), 'Resumed by the user.');
      m.resumeTo = null;
      m.retryAt = null;
    } else if (action === 'accept') {
      if (m.status !== 'review') throw new AutopilotError('BAD_STATE', 'There is no assessment waiting for your decision.');
      this._startClock(m, `The user started the mission with ${fmtN(m.budgetTokens)} tokens and ${durationLabel(m.durationHours)}.`);
    } else if (action === 'reassess') {
      if (m.status !== 'review') throw new AutopilotError('BAD_STATE', 'Only a mission waiting for your decision can be checked again.');
      m.assessment = null;
      m.assessTries = 0;
      m.retryAt = null;
      this._setStatus(m, 'assessing', `The user asked for a new check with ${fmtN(m.budgetTokens)} tokens and ${durationLabel(m.durationHours)}.`);
    } else if (action === 'finish') {
      if (!m.startedAt) throw new AutopilotError('BAD_STATE', 'The work has not started yet: use Stop to cancel the mission.');
      if (m.status === 'finishing') throw new AutopilotError('BAD_STATE', 'The final report is already being written.');
      m.endReason = m.timeUp ? 'the mission time is over (the user chose to finish)' : 'finished early by the user';
      m.timeUp = null;
      this._setStatus(m, 'finishing', 'The user asked to finish now: writing the final report.');
    } else if (action === 'stop') {
      m.endReason = 'stopped by the user';
      m.endedAt = this.now();
      this._setStatus(m, 'stopped', 'Stopped by the user (no final report).');
    } else throw new AutopilotError('BAD_ACTION', 'Unknown action.');
    this._save(f.key);
    return this.get(projectPath);
  }

  /**
   * Extend the mission time by `hours` from now (after downtime, or when the time ran out with budget left). The
   * planned sessions that did not run move to after now (same spacing, squeezed into the new work time if needed).
   * Reopens a mission that ended because its time was over. Returns { state, moved, downtimeMs }.
   */
  extend(projectPath, { hours } = {}) {
    const f = this._mission(projectPath);
    if (!f) throw new AutopilotError('NO_MISSION', 'No mission in this project.');
    const { m } = f;
    const now = this.now();
    if (!m.startedAt) throw new AutopilotError('BAD_STATE', 'The clock has not started yet: change the time in the form instead.');
    if (m.status === 'stopped' || (m.status === 'completed' && !TIME_OVER.test(m.endReason || ''))) throw new AutopilotError('ENDED', 'Only a mission that ended because its time was over can be extended.');
    if ((m.runs || []).some((r) => r.status === 'running')) throw new AutopilotError('BUSY', 'A mission run is going: extend the time when it ends.');
    const h = Number(hours);
    if (!Number.isFinite(h) || h < 1) throw new AutopilotError('BAD_DURATION', 'Extend by at least 1 hour.');
    const durationHours = Math.ceil((now + h * HOUR_MS - m.startedAt) / HOUR_MS);
    if (durationHours > LIMITS.MAX_HOURS) throw new AutopilotError('BAD_DURATION', `A mission can last at most ${durationLabel(LIMITS.MAX_HOURS)} in total.`);
    const hint = extendHint(m, now) || { missed: [], downtimeMs: 0 };
    const oldEnds = m.endsAt;
    m.durationHours = durationHours;
    m.endsAt = m.startedAt + durationHours * HOUR_MS;
    const workEnd = paceOf(m, now).workEnd;
    // Move the missed sessions (and every later one) to after now, keeping their spacing.
    let moved = 0;
    const first = hint.missed[0];
    if (first) {
      const start = now + 10 * MIN_MS;
      const delta = start - first.at;
      const later = (m.schedule || []).filter((x) => x.at >= first.at);
      for (const x of later) x.at += delta;
      const last = Math.max(...later.map((x) => x.at));
      const room = workEnd - 15 * MIN_MS - start;
      if (last - start > room && last > start) for (const x of later) x.at = Math.round(start + (x.at - start) * (Math.max(0, room) / (last - start)));
      m.schedule.sort((a, b) => a.at - b.at);
      moved = later.length;
    }
    const was = m.status;
    Object.assign(m, { timeUp: null, endReason: null, endedAt: null, resume: null, retryAt: null, resumeTo: null });
    if (ENDED.has(was)) Object.assign(m, { final: null, tasksReleased: false });
    if (was !== 'kickoff') this._setStatus(m, 'running', 'Time extended by the user: the mission is running again.');
    this._log(m, 'user', `The user extended the time by ${durationLabel(h)}${hint.downtimeMs ? ` after ≈ ${durationLabel(Math.round(hint.downtimeMs / HOUR_MS) || 1)} of downtime` : ''}: deadline ${new Date(oldEnds).toISOString().slice(0, 16)} → ${new Date(m.endsAt).toISOString().slice(0, 16)} (UTC)${moved ? `, ${moved} planned session(s) moved to after now` : ''}.`);
    this._save(f.key);
    return { state: this.get(projectPath), moved, downtimeMs: hint.downtimeMs };
  }

  // ---- what runs next (the runner) -----------------------------------------------------------------------------------
  /**
   * Advance the mission's state at `now` and say which mission run is due: 'assess' | 'kickoff' | 'checkin' | 'final' | null.
   * ctx.autoTasksActive: a session of his own is scheduled soon (then no check-in is needed).
   */
  nextAction(projectPath, now = this.now(), { autoTasksActive = false } = {}) {
    const f = this._mission(projectPath);
    if (!f || !f.st.on || ENDED.has(f.m.status)) return null;
    const { m } = f;
    const busy = (m.runs || []).some((r) => r.status === 'running');
    if (m.status === 'assessing') return busy || (m.retryAt && now < m.retryAt) ? null : 'assess';
    if (m.status === 'review' || m.status === 'paused') return null;
    const p = this._pace(m, now);
    if (WORKING.has(m.status) && m.startedAt) {
      if (now >= p.workEnd && p.workLeft >= p.minStart) {
        // Time is over but the budget is not: the final report waits for the token budget. Ask the user to extend
        // the time (downtime); the remaining sessions move after it (extend()).
        if (!busy) {
          m.timeUp = now;
          m.resumeTo = 'running';
          this._setStatus(m, 'paused', `The mission time is over with ${fmtN(p.workLeft)} tokens of the work budget left: waiting for you to extend the time (the remaining sessions move to after now) or to finish now.`);
          this._save(f.key);
        }
      } else if (now >= p.workEnd) {
        m.endReason = m.endReason || 'the mission time is over';
        this._setStatus(m, 'finishing', 'The work time and the work budget are over: writing the final report.');
        this._save(f.key);
      } else if (p.workLeft < p.minStart && !busy) {
        m.endReason = m.endReason || 'the work budget is used up';
        this._setStatus(m, 'finishing', `The work budget is used up (${fmtN(p.used)} of ${fmtN(p.budget)} tokens): writing the final report.`);
        this._save(f.key);
      }
    }
    if (busy) return null;
    if (m.resume) {
      // Work time is over: a cut-off work run is not resumed, the final report comes next.
      if (m.status === 'finishing' && m.resume.kind !== 'final') { m.resume = null; this._save(f.key); }
      else if (m.status === 'finishing' || WORKING.has(m.status)) {
        const otherAccount = m.resume.reason === 'limit' && (m.provider || 'claude') !== (this.quota?.provider || 'claude');
        if (!otherAccount && now < m.resume.notBefore) return null; // nothing else starts before the cut-off run continues
        if (m.resume.kind !== 'final' && p.five.hold) return null;
        return 'resume';
      }
    }
    if (m.status === 'finishing') return (m.runs || []).some((r) => r.kind === 'final' && (r.status === 'running' || r.status === 'ok')) ? null : 'final';
    if (p.five.hold) return null; // the account's 5-hour window is nearly full: leave it to the user until it resets
    if (m.status === 'kickoff') return m.retryAt && now < m.retryAt ? null : 'kickoff';
    if (m.status !== 'running') return null;
    if ((m.briefSeenRev || 0) < (m.briefRev || 1)) return 'checkin'; // the user replaced the brief: replan now
    if (autoTasksActive || p.ahead) return null;
    const last = (m.runs || []).reduce((t, r) => Math.max(t, r.endedAt || r.startedAt || 0), 0);
    return now - last >= p.checkinGap ? 'checkin' : null;
  }

  /** May an auto task of this project start now (mission running, its pace allows it, no mission run going)? */
  canRunAuto(projectPath, now = this.now()) {
    const f = this._mission(projectPath);
    if (!f || !f.st.on || f.m.status !== 'running') return false;
    if ((f.m.runs || []).some((r) => r.status === 'running')) return false;
    if (f.m.resume) return false; // a cut-off run continues first
    const p = this._pace(f.m, now);
    return now < p.workEnd && !p.ahead && !p.five.hold && p.workLeft >= p.minStart;
  }

  /** Runs that went past their time (work runs past the work end, the final run past the deadline). Marks them. */
  overdueRuns(now = this.now()) {
    const out = [];
    for (const [key, st] of this.projects) {
      const m = st && st.mission;
      if (!m || !m.startedAt || ENDED.has(m.status)) continue;
      const p = paceOf(m, now);
      const grace = Math.min(20 * MIN_MS, p.finalMargin / 2);
      let dirty = false;
      for (const r of m.runs || []) {
        if (r.status !== 'running' || r.timeHit || r.kind === 'assess') continue;
        const late = r.kind === 'final' ? now >= Math.max(m.endsAt, (r.startedAt || 0) + 30 * MIN_MS) + 15 * MIN_MS : now >= p.workEnd + grace;
        if (!late) continue;
        r.timeHit = true;
        dirty = true;
        out.push({ projectPath: st.projectPath, run: clone(r) });
      }
      if (dirty) this._save(key);
    }
    return out;
  }

  // ---- runs ---------------------------------------------------------------------------------------------------------
  beginRun(projectPath, { kind, title = '', sessionId = null, autoTaskId = null, resumeOf = null, prompt = '', provider = 'claude' } = {}) {
    const f = this._mission(projectPath);
    if (!f || ENDED.has(f.m.status)) return null;
    const { m } = f;
    const now = this.now();
    const p = this._pace(m, now);
    // The kickoff plans and does only the first session's piece: a small cap, so the rest goes to scheduled sessions
    // (each in its own chat with a fresh context) instead of piling every phase into the kickoff chat.
    const cap = kind === 'assess' ? p.assessCap : kind === 'final' ? p.finalCap
      : kind === 'kickoff' ? Math.round(Math.min(p.runCap, Math.max(p.minStart, p.workCap * KICKOFF_SHARE))) : p.runCap;
    if ((m.provider || 'claude') !== provider) {
      this._log(m, 'provider', `Provider switched from ${providerName(m.provider)} to ${providerName(provider)} for this run.`);
      m.provider = provider;
    }
    const run = { id: newId('r', now), ...(provider !== 'claude' && { provider }), kind, title: clip(title, 120), sessionId, taskId: null, autoTaskId, startedAt: now, endedAt: null, status: 'running', error: null, stopReason: null, tokens: 0, cap, costUsd: 0, weightedUsd: 0, report: '', live: [] };
    if (prompt) run.prompt = clip(prompt, LIMITS.PROMPT);
    if (resumeOf) {
      // This run continues a cut-off one: same chain, the pending resume is taken.
      run.resumeOf = resumeOf.runId;
      run.rootId = resumeOf.rootId || resumeOf.runId;
      run.resumeTry = resumeOf.tries || 1;
      m.resume = null;
    }
    m.runs = [run, ...(m.runs || [])].slice(0, LIMITS.RUNS);
    if (kind === 'kickoff') m.kickoffTries = (m.kickoffTries || 0) + 1;
    if (kind === 'assess') m.assessTries = (m.assessTries || 0) + 1;
    if (kind === 'kickoff' || kind === 'checkin') m.briefSeenRev = m.briefRev || 1;
    this._save(f.key);
    return clone(run);
  }

  /** The chat of a run was created after beginRun (or a prompt of it started): remember its ids. */
  attachRun(projectPath, runId, { sessionId, taskId } = {}) {
    const f = this._mission(projectPath);
    const run = f && (f.m.runs || []).find((r) => r.id === runId);
    if (!run) return;
    if (sessionId) run.sessionId = sessionId;
    if (taskId && !run.taskId) run.taskId = taskId;
    this._save(f.key);
  }

  /** The task text a run was started with (kept for a resume of it). */
  setRunPrompt(projectPath, runId, prompt) {
    const f = this._mission(projectPath);
    const run = f && (f.m.runs || []).find((r) => r.id === runId);
    if (!run || !prompt) return;
    run.prompt = clip(prompt, LIMITS.PROMPT);
    this._save(f.key);
  }

  /** The running mission run of a chat (any live mission), or null: { projectPath, missionId, run }. */
  runOfSession(sessionId) {
    if (!sessionId) return null;
    for (const st of this.projects.values()) {
      const m = st && st.mission;
      if (!m) continue;
      const run = (m.runs || []).find((r) => r.sessionId === sessionId && r.status === 'running');
      if (run) return { projectPath: st.projectPath, missionId: m.id, run: clone(run) };
    }
    return null;
  }

  /** Was this chat created for a run of a mission (counts its tokens)? Returns { projectPath, missionId } or null. */
  missionOfSession(sessionId) {
    if (!sessionId) return null;
    for (const st of this.projects.values()) {
      const m = st && st.mission;
      if (m && (m.runs || []).some((r) => r.sessionId === sessionId)) return { projectPath: st.projectPath, missionId: m.id };
    }
    return null;
  }

  /** What the running run of a chat is doing right now (orchestrator progress events). */
  activity(sessionId, ev) {
    if (!sessionId || !ev) return;
    const text = activityText(ev);
    if (!text) return;
    for (const [key, st] of this.projects) {
      const m = st && st.mission;
      const run = m && (m.runs || []).find((r) => r.sessionId === sessionId && r.status === 'running');
      if (!run) continue;
      const item = { at: this.now(), agent: clip(ev.agent, 40) || 'aminDamon', text: clip(text, 220) };
      const prev = (run.live || [])[0];
      if (prev && prev.agent === item.agent && prev.text === item.text) return;
      run.live = [item, ...(run.live || [])].slice(0, LIMITS.LIVE);
      this._save(key);
      return;
    }
  }

  /**
   * A run ended. `response` (aminDamon's final answer) is the report when he wrote none with "autopilot.report".
   * The assessment decides whether the clock starts or the user decides; the final run's report ends the mission. Idempotent.
   */
  finishRun(projectPath, runId, { ok = true, error = null, response = '', stopReason = null } = {}) {
    const f = this._mission(projectPath);
    const run = f && (f.m.runs || []).find((r) => r.id === runId);
    if (!run || run.status !== 'running') return null;
    const { m } = f;
    const now = this.now();
    run.endedAt = now;
    run.stopReason = stopReason || null;
    run.status = stopReason ? 'stopped' : ok ? 'ok' : 'error';
    run.error = ok && !stopReason ? null : clip(error || (stopReason ? `stopped (${stopReason})` : 'failed'), LIMITS.NOTE);
    if (!run.report && response) run.report = clip(response, run.kind === 'final' ? LIMITS.FINAL : LIMITS.REPORT);
    const label = { assess: 'Assessment', kickoff: 'Kickoff', checkin: 'Check-in', auto: 'Work session', final: 'Final report' }[run.kind] || 'Run';
    this._log(m, 'run', `${label}${run.title && run.kind === 'auto' ? ` “${run.title}”` : ''} ${run.status}${run.error ? ` — ${run.error}` : ''} (${fmtN(run.tokens)} tokens).`);
    // A run cut off by the network or a Claude limit continues later in the same chat (not for a stop by a cap/the user).
    const transient = run.status === 'error' && run.kind !== 'assess' && !ENDED.has(m.status)
      ? transientOf(error, { provider: run.provider || 'claude', now }) || (String(response || '').length < 600 ? transientOf(response, { provider: run.provider || 'claude', now }) : null) : null;
    if (transient) {
      const q = this.quotaFor(run.provider);
      let at = now + (transient.kind === 'limit' ? RESUME_LIMIT_MS : RESUME_NETWORK_MS);
      if (transient.kind === 'limit') {
        const resets = [transient.resetsAt, q && q.five && q.five.used >= 90 ? q.five.resetsAt : null, q && q.week && q.week.used >= 99 ? q.week.resetsAt : null].filter((x) => x && x > now);
        if (resets.length) at = Math.max(...resets) + 2 * MIN_MS;
      }
      if (this._queueResume(m, run, transient.kind, at)) {
        this._save(f.key);
        return clone(run);
      }
    }
    if (run.kind === 'final' && run.status === 'error' && !ENDED.has(m.status) && this._queueResume(m, run, 'error', now + RESUME_ERROR_MS)) {
      this._save(f.key);
      return clone(run);
    }
    if (run.kind === 'assess' && !ENDED.has(m.status)) this._afterAssess(m, run);
    if (run.kind === 'kickoff' && !ENDED.has(m.status)) {
      // A kickoff cut off by a cap (or cancelled) did real work: carry on with check-ins instead of starting it over.
      if (run.status === 'ok' || run.status === 'stopped' || (m.kickoffTries || 0) >= KICKOFF_TRIES) {
        if (m.status === 'kickoff') this._setStatus(m, 'running', run.status === 'ok' ? 'Kickoff done: the mission is running.' : `Kickoff ${run.status}: continuing with the scheduled sessions and check-ins.`);
        if (m.status === 'paused' && m.resumeTo === 'kickoff') m.resumeTo = 'running';
        m.retryAt = null;
      } else m.retryAt = now + KICKOFF_RETRY_MS;
    }
    if (run.kind === 'final') {
      // aminDamon sometimes puts the report in his answer and only a pointer ("see above") in "report": keep the answer.
      const full = clip(response, LIMITS.FINAL);
      const report = run.report && !(full && full.length > 400 && run.report.length < 200) ? run.report : full || run.report;
      if (report !== run.report) run.report = report;
      m.final = { at: now, report: report || `The final report could not be written (${run.error || 'no answer'}). See the run reports.` };
      m.endedAt = now;
      this._setStatus(m, 'completed', 'Mission completed: the final report is ready.');
    }
    this._save(f.key);
    return clone(run);
  }

  /**
   * Remember that a cut-off run must continue: { runId, rootId, kind, title, autoTaskId, sessionId, reason, at, notBefore,
   * tries }. Returns false when the chain was resumed too often already (then it is given up).
   */
  _queueResume(m, run, reason, notBefore) {
    const tries = (run.resumeTry || 0) + 1;
    if (tries > RESUME_TRIES) {
      this._log(m, 'run', `${run.kind === 'final' ? 'The final report' : 'The cut-off run'} was resumed ${RESUME_TRIES} times without finishing: given up.`);
      return false;
    }
    m.resume = {
      runId: run.id, rootId: run.rootId || run.id, kind: run.kind, title: run.title || '', autoTaskId: run.autoTaskId || null,
      sessionId: run.sessionId || null, reason, at: this.now(), notBefore: Math.max(this.now(), notBefore || 0), tries,
    };
    const why = { restart: 'the app was closed during it', network: 'the network was lost', limit: `a ${providerName(run.provider)} usage limit was hit`, error: 'it failed' }[reason] || reason;
    this._log(m, 'run', `Run cut off (${why}): it continues from where it stopped ${notBefore > this.now() + MIN_MS ? `at ${new Date(m.resume.notBefore).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'shortly'}${reason === 'network' ? ', once the internet is back' : ''}.`);
    return true;
  }

  /** The pending resume of a mission (copy) or null. */
  pendingResume(projectPath) {
    const f = this._mission(projectPath);
    return f && f.m.resume ? clone(f.m.resume) : null;
  }

  /** A resume could not even start (e.g. the chat could not be created): try again later, counting it. */
  delayResume(projectPath, ms = RESUME_NETWORK_MS) {
    const f = this._mission(projectPath);
    if (!f || !f.m.resume) return;
    f.m.resume.notBefore = this.now() + ms;
    f.m.resume.tries += 1;
    if (f.m.resume.tries > RESUME_TRIES) { this._log(f.m, 'run', 'The cut-off run could not be resumed: given up.'); f.m.resume = null; }
    this._save(f.key);
  }

  _afterAssess(m, run) {
    const a = m.assessment;
    if (a && a.verdict === 'ok') {
      if (m.status === 'assessing') this._startClock(m, `Assessment: the time and tokens fit the brief.`);
      else if (m.status === 'paused') m.resumeTo = 'review'; // the user decides after the pause
      return;
    }
    if (a) {
      if (m.status === 'assessing') this._setStatus(m, 'review', 'Assessment: the time or tokens do not fit the brief. Waiting for your decision (the clock has not started).');
      else if (m.status === 'paused') m.resumeTo = 'review';
      return;
    }
    // No usable assessment: retry once, then the user decides.
    if (run.status !== 'stopped' && (m.assessTries || 0) < ASSESS_TRIES) { m.retryAt = this.now() + ASSESS_RETRY_MS; return; }
    m.assessment = { at: this.now(), verdict: 'unknown', time: null, tokens: null, estimateTokens: null, estimateHours: null, suggestTokens: null, suggestHours: null, summary: `The assessment did not finish (${run.error || 'no assessment in the answer'}).${run.report ? `\n\n${clip(run.report, 1500)}` : ''}`, approach: '' };
    if (m.status === 'assessing') this._setStatus(m, 'review', 'The assessment could not be completed. Waiting for your decision.');
    else if (m.status === 'paused') m.resumeTo = 'review';
  }

  /** After an app restart, runs still marked 'running' were cut off. */
  interruptRuns() {
    for (const [key, st] of this.projects) {
      const m = st && st.mission;
      let dirty = false;
      for (const r of (m && m.runs) || []) {
        if (r.status !== 'running') continue;
        Object.assign(r, { status: 'interrupted', endedAt: this.now(), error: 'the app was closed during the run' });
        if (r.kind === 'assess' && m.status === 'assessing') m.retryAt = null;
        else if (!ENDED.has(m.status)) this._queueResume(m, r, 'restart', this.now() + RESUME_AFTER_RESTART_MS);
        dirty = true;
      }
      if (dirty) this._save(key);
    }
  }

  /**
   * Count one agent turn of a mission chat (usage event: { input, output, cacheWrite, costUsd }). Returns null when the
   * chat is not a mission chat, else { projectPath, over: null|'budget'|'run'|'final'|'assess', runId, cap } — over = this
   * run went past a cap (reported once per run).
   */
  recordUsage(sessionId, u) {
    const tokens = tokensOf(u);
    const cost = Math.max(0, Number(u && u.costUsd) || 0);
    const weighted = Math.max(0, Number(u && u.weightedUsd) || 0);
    if (!sessionId || (!tokens && !cost && !weighted)) return null;
    for (const [key, st] of this.projects) {
      const m = st && st.mission;
      if (!m || !(m.runs || []).some((r) => r.sessionId === sessionId)) continue;
      m.usage = m.usage || { total: 0, costUsd: 0 };
      m.usage.total += tokens;
      if (u.provider === 'codex') m.usage.codexTokens = (m.usage.codexTokens || 0) + tokens;
      m.usage.costUsd = Math.round((m.usage.costUsd + cost) * 1e6) / 1e6;
      m.usage.weightedUsd = Math.round(((m.usage.weightedUsd || 0) + weighted) * 1e6) / 1e6;
      // Spend in the account's current 5-hour window (a new window starts the count again).
      const fiveReset = u.provider !== 'codex' ? this.quotaFor(u.provider)?.five?.resetsAt || null : null;
      if (fiveReset && (!m.usage.fiveReset || Math.abs(m.usage.fiveReset - fiveReset) > 10 * MIN_MS)) { m.usage.fiveReset = fiveReset; m.usage.fiveUsd = 0; }
      m.usage.fiveUsd = Math.round(((m.usage.fiveUsd || 0) + weighted) * 1e6) / 1e6;
      const turnProvider = u.provider || 'claude';
      const quota = this.quotaFor(turnProvider);
      if (turnProvider === 'codex' && quota?.five?.resetsAt) {
        const reset = quota.five.resetsAt;
        if (!m.usage.codexFiveReset || Math.abs(m.usage.codexFiveReset - reset) > 10 * MIN_MS) {
          m.usage.codexFiveReset = reset;
          m.usage.codexFiveTokens = 0;
        }
        m.usage.codexFiveTokens = (m.usage.codexFiveTokens || 0) + tokens;
      }
      const p = paceOf(m, this.now(), quota);
      const run = (m.runs || []).find((r) => r.sessionId === sessionId && r.status === 'running');
      const wk = p.week;
      let over = null;
      if (run) {
        run.tokens += tokens;
        run.costUsd = Math.round((run.costUsd + cost) * 1e6) / 1e6;
        run.weightedUsd = Math.round(((run.weightedUsd || 0) + weighted) * 1e6) / 1e6;
        const cap = run.cap || p.runCap;
        if (run.kind === 'final') { if (run.tokens >= cap || p.used >= p.budget) over = 'final'; }
        else if (run.kind === 'assess') { if (run.tokens >= cap) over = 'assess'; }
        else if (p.used >= p.workCap) over = 'budget';
        else if (run.tokens >= cap) over = 'run';
        // Reported once per run: the stop is already on its way (the wrap-up turn after it must not be stopped again).
        if (over && run.capHit) over = null;
        else if (over) run.capHit = over;
      }
      // Past the user's weekly cap: one warning per cap value; the work goes on (only the token budget ends it).
      if (wk.cap && wk.used != null && wk.used >= wk.cap && m.weekWarned !== wk.cap) {
        m.weekWarned = wk.cap;
        this._log(m, 'budget', `Warning: the mission has used ≈ ${wk.used.toFixed(1)}% of the weekly ${providerName(turnProvider)} limit, past your cap of ${wk.cap}%. The work goes on; only the token budget or the time ends the mission. Lower the budget or pause the mission to stop it.`);
      }
      this._save(key);
      return { projectPath: st.projectPath, over, runId: run ? run.id : null, cap: run ? run.cap : null };
    }
    return null;
  }

  // ---- aminDamon's "autopilot" field ---------------------------------------------------------------------------------
  /**
   * Apply the "autopilot" object of one of aminDamon's replies in a chat of this project:
   *   { assessment, report, plan, milestones, progress, additions, schedule, complete }
   * The report goes to the running run of that chat (or a journal entry for a user's own chat). Returns notes.
   */
  applyDecision(projectPath, sessionId, obj) {
    const a = obj && obj.autopilot;
    if (!a || typeof a !== 'object' || Array.isArray(a)) return [];
    const f = this._mission(projectPath);
    if (!f || ENDED.has(f.m.status)) return ['autopilot: no running mission; the field was ignored.'];
    const { m } = f;
    const notes = [];
    const now = this.now();
    const run = (m.runs || []).find((r) => r.sessionId === sessionId && r.status === 'running')
      || (m.runs || []).find((r) => r.sessionId === sessionId);
    if (a.assessment && typeof a.assessment === 'object' && (!m.startedAt || (run && run.kind === 'assess'))) {
      m.assessment = parseAssessment(a.assessment, now);
      notes.push(`assessment saved (${m.assessment.verdict === 'ok' ? 'the time and tokens fit: the work starts' : 'the user decides before the work starts'}).`);
    }
    const tier = parseTier(a.tier ?? (a.assessment && typeof a.assessment === 'object' ? a.assessment.tier : undefined), a.tier_why ?? a.tierWhy ?? (a.assessment && (a.assessment.tier_why ?? a.assessment.tierWhy)));
    if (tier) {
      if (tier.level !== m.tier) this._log(m, 'tier', `Project tier: ${tier.level}${m.tier ? ` (was ${m.tier})` : ''}${tier.why ? ` — ${tier.why}` : ''}`);
      if (tier.level !== m.tier || tier.why) { m.tier = tier.level; m.tierWhy = tier.why || m.tierWhy || ''; m.tierAt = now; }
      notes.push(`project tier: ${m.tier}.`);
    }
    if (typeof a.plan === 'string' && a.plan.trim()) {
      m.plan = clip(a.plan, LIMITS.PLAN);
      m.planAt = now;
      notes.push(`plan saved (${m.plan.length} chars${a.plan.trim().length > LIMITS.PLAN ? `, cut to ${LIMITS.PLAN}: keep it shorter` : ''}).`);
    }
    if (Array.isArray(a.milestones)) {
      const next = [];
      for (const raw of a.milestones.slice(0, LIMITS.MILESTONES)) {
        if (!raw || typeof raw !== 'object') continue;
        const title = clip(raw.title, 140);
        const id = clip(raw.id, 24).toLowerCase().replace(/[^a-z0-9_-]/g, '') || null;
        const prev = m.milestones.find((x) => (id && x.id === id) || (title && x.title.toLowerCase() === title.toLowerCase()));
        const status = MILESTONE_STATUS.includes(String(raw.status || '').toLowerCase()) ? String(raw.status).toLowerCase() : prev ? prev.status : 'todo';
        if (!title && !prev) continue;
        next.push({ id: id || (prev && prev.id) || `m${next.length + 1}`, title: title || prev.title, status, note: raw.note !== undefined ? clip(raw.note, 300) : (prev ? prev.note : '') });
      }
      if (next.length) {
        const done = (list) => new Set(list.filter((x) => x.status === 'done').map((x) => x.id));
        const before = done(m.milestones);
        const newlyDone = next.filter((x) => x.status === 'done' && !before.has(x.id));
        m.milestones = next;
        for (const x of newlyDone) this._log(m, 'milestone', `Milestone done: ${x.title}`);
        notes.push(`milestones saved (${next.filter((x) => x.status === 'done').length}/${next.length} done).`);
      }
    }
    if (Array.isArray(a.additions)) {
      m.additions = a.additions.map((x) => clip(typeof x === 'string' ? x : x && (x.text || x.title), 240)).filter(Boolean).slice(0, LIMITS.ADDITIONS);
      notes.push(`additions to the brief saved (${m.additions.length}).`);
    }
    if (Array.isArray(a.schedule)) {
      const items = [];
      for (const raw of a.schedule.slice(0, LIMITS.SCHEDULE * 2)) {
        if (!raw || typeof raw !== 'object') continue;
        const at = parseWhen(raw.at);
        if (!Number.isFinite(at)) continue;
        items.push({ at, title: clip(raw.title, 120) || 'Work session', goal: clip(raw.goal, 400), tokens: Math.max(0, int(raw.tokens) || 0), milestone: clip(raw.milestone, 24) });
      }
      items.sort((x, y) => x.at - y.at);
      m.schedule = items.slice(0, LIMITS.SCHEDULE);
      const p = this._pace(m, now);
      const planned = m.schedule.filter((x) => x.at >= now).reduce((s, x) => s + x.tokens, 0);
      const late = m.startedAt ? m.schedule.filter((x) => x.at > p.workEnd).length : 0;
      notes.push(`schedule saved (${m.schedule.length} sessions, ${fmtN(planned)} tokens planned of ${fmtN(p.workLeft)} left for work).`);
      if (planned > p.workLeft) notes.push(`WARNING: the schedule plans more tokens (${fmtN(planned)}) than the work budget left (${fmtN(p.workLeft)}). Trim it.`);
      if (late) notes.push(`WARNING: ${late} session(s) are after the work end (${new Date(p.workEnd).toISOString().slice(0, 16)}Z) and will not run. Move them earlier.`);
    }
    const pr = int(a.progress);
    if (Number.isFinite(pr)) m.progress = Math.max(0, Math.min(100, pr));
    if (typeof a.report === 'string' && a.report.trim()) {
      if (run) {
        run.report = clip(a.report, run.kind === 'final' ? LIMITS.FINAL : LIMITS.REPORT);
        notes.push('run report saved.');
      } else {
        // A chat the user opened himself in this project: keep the report as a journal entry.
        this._log(m, 'report', a.report);
        notes.push('report saved to the mission journal.');
      }
    }
    if (a.complete === true && WORKING.has(m.status)) {
      m.endReason = 'aminDamon reported the mission complete';
      this._setStatus(m, 'finishing', 'aminDamon reported the mission complete: writing the final report.');
      notes.push('mission marked complete: the app will ask you for the final report next.');
    }
    this._save(f.key);
    return notes;
  }

  // ---- auto tasks scheduled during the mission (they live in founder-store; the mission remembers which are its own) --
  /** Auto tasks the APP made from the schedule (aminDamon listed a session but did not create its auto_task). */
  /** Remember that the planned session at `at` (ms) was missed and got its one catch-up run. */
  markCaughtUp(projectPath, at) {
    const f = this._mission(projectPath);
    if (!f) return;
    f.m.caughtUp = [...(f.m.caughtUp || []), at].slice(-LIMITS.SCHEDULE);
    this._save(f.key);
  }

  setMadeTasks(projectPath, { add = [], remove = [] } = {}) {
    const f = this._mission(projectPath);
    if (!f) return;
    const set = new Set(f.m.madeTaskIds || []);
    add.forEach((id) => set.add(id));
    remove.forEach((id) => set.delete(id));
    f.m.madeTaskIds = [...set];
    if (remove.length) f.m.autoTaskIds = (f.m.autoTaskIds || []).filter((id) => !remove.includes(id));
    this._save(f.key);
  }

  addAutoTask(projectPath, id) {
    const f = this._mission(projectPath);
    if (!f || !id) return;
    f.m.autoTaskIds = f.m.autoTaskIds || [];
    if (f.m.autoTaskIds.includes(id)) return;
    f.m.autoTaskIds.push(id);
    this._save(f.key);
  }

  /** Is this auto task one of a mission that cannot run now (paused, ahead of its pace, ended, project left Autopilot)? */
  holdsAutoTask(projectPath, id, now = this.now()) {
    const s = this._state(projectPath);
    if (!s) return false;
    const { st } = s;
    if (st.on) return !this.canRunAuto(projectPath, now); // Autopilot mode: every auto task follows the mission's state
    // Founder mode again: the own tasks of a LIVE (paused) mission wait for it. Tasks of an ended mission were paused by
    // the sweep; one the user resumes by hand in Founder mode runs normally.
    const m = st.mission;
    return !!m && !ENDED.has(m.status) && (m.autoTaskIds || []).includes(id);
  }

  /** Ended missions whose auto tasks were not paused yet: [{ projectPath, ids }]. */
  toRelease() {
    const out = [];
    for (const st of this.projects.values()) {
      const m = st && st.mission;
      if (m && ENDED.has(m.status) && !m.tasksReleased) out.push({ projectPath: st.projectPath, ids: [...(m.autoTaskIds || [])] });
    }
    return out;
  }

  markReleased(projectPath) {
    const f = this._mission(projectPath);
    if (!f || f.m.tasksReleased) return;
    f.m.tasksReleased = true;
    this._save(f.key);
  }

  /** A journal line from the app (auto-approved installs, budget stops, ...). */
  note(projectPath, kind, text) {
    const f = this._mission(projectPath);
    if (!f || ENDED.has(f.m.status)) return;
    this._log(f.m, kind, text);
    this._save(f.key);
  }

  drop(projectPath) {
    const s = this._state(projectPath);
    if (!s) return false;
    this.projects.delete(s.key);
    this._save(null);
    return true;
  }
}

/** "tier" as a string ("product") or { level, why } → { level, why } | null. */
function parseTier(raw, why) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const level = String((obj ? obj.level ?? obj.tier : raw) || '').trim().toLowerCase();
  if (!TIERS.includes(level)) return null;
  return { level, why: clip(obj ? obj.why ?? obj.reason ?? why : why, 300) };
}

/** aminDamon's "assessment" object → the stored shape (verdict ok only when both time and tokens are "ok"). */
function parseAssessment(raw, now) {
  const lv = (v) => { const s = String(v || '').trim().toLowerCase().replace(/[\s-]+/g, '_'); return LEVELS.includes(s) ? s : null; };
  const num = (v) => { const x = int(v); return Number.isFinite(x) && x > 0 ? x : null; };
  const time = lv(raw.time);
  const tokens = lv(raw.tokens);
  return {
    at: now,
    verdict: time === 'ok' && tokens === 'ok' ? 'ok' : time && tokens ? 'adjust' : 'unknown',
    time, tokens,
    estimateTokens: num(raw.estimate_tokens ?? raw.estimateTokens),
    estimateHours: num(raw.estimate_hours ?? raw.estimateHours),
    suggestTokens: num(raw.suggest_tokens ?? raw.suggestTokens),
    suggestHours: num(raw.suggest_hours ?? raw.suggestHours),
    summary: clip(raw.summary, LIMITS.ASSESS_TEXT),
    approach: clip(raw.approach, LIMITS.ASSESS_TEXT),
  };
}

/** One readable line for an orchestrator progress event (null = not worth showing). */
function activityText(ev) {
  const task = ev.data && typeof ev.data.task === 'string' ? ev.data.task.replace(/\s+/g, ' ').trim() : '';
  if (ev.type === 'working') return task ? `${ev.agent}: ${task}` : ev.agent === 'aminDamon' ? null : String(ev.message || `${ev.agent} is working`);
  if (ev.type === 'agent_done') return `${ev.agent} finished`;
  if (ev.type === 'routing') return 'aminDamon is deciding the next step';
  if (ev.type === 'info') return ev.message ? String(ev.message) : null;
  return null;
}

/** A finished mission kept in the archive: its reports stay, the bulky brief is shortened. */
function trimForArchive(m) {
  const c = clone(m);
  c.brief = clip(c.brief, 4000);
  c.runs = (c.runs || []).slice(0, 40).map((r) => ({ ...r, live: [] }));
  c.log = (c.log || []).slice(0, 60);
  if (!ENDED.has(c.status)) { c.status = 'stopped'; c.endedAt = c.endedAt || Date.now(); }
  return c;
}

module.exports = {
  extendHint,
  AutopilotStore, AutopilotError, sanitizeMission, titleFromBrief, paceOf, shareOf, tokensOf, trimForArchive, migrateMission,
  parseAssessment, parseTier, parseWhen, durationLabel, activityText, TIERS,
  STORE_KEY, LIMITS, POWERS, STATUSES, ENDED, PRESTART, MILESTONE_STATUS, TARGET_SHARE, RUN_MAX_SHARE, FINAL_CAP,
  KICKOFF_RETRY_MS, KICKOFF_TRIES, KICKOFF_SHARE, RESUME_TRIES, RESUME_AFTER_RESTART_MS, RESUME_NETWORK_MS, RESUME_LIMIT_MS, transientOf, ASSESS_RETRY_MS, ASSESS_TRIES, MIN_MS, HOUR_MS, WEEK_MS, DAY_MS,
};
