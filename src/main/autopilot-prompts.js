'use strict';
/**
 * Prompts of Autopilot mode (autopilot-store.js). aminDamon keeps his founder director prompt; in an Autopilot project
 * every task additionally gets the mission block below (rules, time and budget plan, brief, plan, schedule, last
 * reports), and the runs the app starts by itself (assessment, kickoff, check-in, final report) get the messages built here.
 */
const { paceOf, durationLabel, LIMITS, TARGET_SHARE } = require('./autopilot-store');

const { providerName, codexPower, codexTiers } = require('./providers/autopilot-policy');

const pad = (n) => String(n).padStart(2, '0');
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** Local "YYYY-MM-DD HH:MM (ddd)". */
function fmt(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (${DAYS[d.getDay()]})`;
}
/** "2h 15m", "3d 4h", "40m". */
function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`;
  return `${Math.floor(h / 24)}d${h % 24 ? ` ${h % 24}h` : ''}`;
}
const n = (x) => Math.round(Number(x) || 0).toLocaleString('en-US');
const clip = (s, max) => {
  const t = String(s || '').trim();
  return t.length > max ? `${t.slice(0, max)}\n…(cut: ${t.length - max} more characters)` : t;
};

/** How the power level of the mission steers his model/effort picks (the chat's power note says the same in short). */
const POWER_GUIDE = {
  low: 'POWER LOW (the user wants it cheap): route employees on the cheapest model that can do the task (claude-haiku-5-5; claude-sonnet-5 only for really complex work), effort low or medium. Never Opus/Fable.',
  medium: 'POWER MEDIUM: claude-sonnet-5-5 for most work, effort medium. Upgrade to claude-opus-5-5 (effort high, with an "upgrade_reason") for the parts that decide quality: architecture, the design system, complex logic, a bug that resisted one attempt. Simple lookups and edits on claude-haiku-5-5.',
  high: 'POWER HIGH (the user wants the best result): plan, architect, build the design system, the core features and the reviews on claude-opus-5-5 with effort high ("upgrade_reason": "autopilot power high: <why>"); claude-fable-5-2 or effort xhigh only for exceptionally hard work. Routine edits, docs and lookups may stay on claude-sonnet-5-5.',
};

const POWER_GUIDE_BY_PROVIDER = { claude: POWER_GUIDE, codex: codexPower() };
function powerGuide(provider, models, level) {
  const guide = provider === 'codex' && models ? codexPower(models) : POWER_GUIDE_BY_PROVIDER[provider] || POWER_GUIDE;
  return guide[level] || guide.medium;
}

/**
 * How much expertise and rigor a mission buys (mission.tier, his judgment at the assessment/kickoff). Light projects
 * keep the lean defaults; the extra specialists, skills and checks are for products other people use and for
 * critical software, and always within the budget.
 */
const TIER_GUIDE = `- PROJECT TIER: decide it from the brief, the budget, the time and the stakes (at the assessment, else at the kickoff),
  report it as "tier" in your "autopilot" object and change it only when the facts change. The tier sets how much
  expertise and rigor the mission buys, and it must fit the budget: specialists and extra checks together about 15% of
  the work budget at most for "product", 25% for "critical". When the budget cannot carry the tier, say so (assessment)
  and spend it on the checks that matter most.
  * personal: a tool for the user or a small team, local or private, no other people's accounts, no payments, no
    sensitive data (e.g. a desktop to-do app). Lean company (see STAFF). UI: give the UI builder "frontend-design"
    (and "ui-ux-pro-max" when building a design system). Hardening: the basics, a dependency audit (npm/cargo/pip
    audit) and one run with a realistic amount of data.
  * product: other people will use it (a public web/mobile app, accounts, multi-user data, a launch), or the budget and
    time clearly buy a polished result. On top: "ui-ux-pro-max" + "web-design-guidelines" for whoever builds the UI (a
    dedicated designer only for a large UI: many screens or a brand); a security pass by an employee equipped with
    "differential-review" + "sharp-edges" (+ "semgrep") after the auth/data features and before the handover;
    performance checks with realistic data volumes (queries and indexes, long lists, bundle size, startup time);
    accessibility checks; tests for every core flow.
  * critical: money, health, legal, personal or secret data, auth for others, regulated or security-sensitive software.
    Everything of "product", plus a dedicated security employee (read-only + scanners, audit skills,
    "supply-chain-risk-auditor") who writes a threat model BEFORE the code and reviews every auth/data/payment change;
    secrets and config checks; load and performance measured against stated targets; and a "needs a human review
    before release" list recorded with ask_user.
- HEAVY TASKS are treated strictly in ANY tier: auth, sessions and permissions, payments, cryptography, data model changes
  and migrations, file system/shell/IPC access driven by user input, deleting user data, public network endpoints. Use
  the stronger model for them, have the reviewer check them explicitly and add a test that proves the safe behaviour.
  Routine work (copy, styling, simple CRUD) stays light even in a "critical" project.
- RESEARCH: when a task needs current outside knowledge (library versions, API docs, UX patterns, competitors), give the
  employee doing it "WebSearch"/"WebFetch" (or hire a lean researcher for a research-heavy brief); builders do not keep
  web tools by default.
- FIT THE TOOLS TO THE WORK: attach only the MCP servers and skills the work uses (each one costs tokens on every turn);
  take off what turned out unused.`;

const AUTOPILOT_RULES = `AUTOPILOT RULES (they override anything that says "the user approves" or "ask the user"):
- The user gave you this mission ONCE and left. Nobody watches, answers questions or approves anything until the mission
  ends. Everything you do is applied at once: staff ops, skills (skill_add / skill_write), MCP servers (mcp_add), auto
  tasks, cabinet and rules changes, extra hand-offs. You own the result end to end: decide, act, verify, record.
- Never stop to wait for the user. When something truly needs a human (an account, a payment, a secret, a legal choice),
  record it with {"op":"ask_user",...}, work around it (stub, mock, config placeholder, feature flag) and keep going.
  Questions your employees raise are yours to answer: decide with the brief and your judgment, and note the assumption.
- WORK LIKE A SENIOR TEAM (best practice, in this order; skip what the project already has):
  1. Understand: read the brief and the real project (stack, structure, conventions, how it builds and tests).
  2. Foundation: project structure, tooling, scripts (dev/build/test/lint), config, a README with how to run it.
  3. Design system (for anything with a UI): tokens (colours, type scale, spacing, radius, dark mode, RTL when the
     language needs it), base components and layout, BEFORE the screens; every screen reuses them.
  4. Data model and API/contracts, then features as thin vertical slices (data → logic → UI → test), one milestone
     at a time, each one runnable and checked before the next.
  5. Hardening: errors, empty/loading states, validation, accessibility, security, performance, at the depth the
     PROJECT TIER sets (below).
  6. Handover: docs, seed/demo data, how to run, known limits.
  In an existing project keep its conventions, change only what the brief needs, and add tests before risky refactors.
- THE BRIEF: deliver everything it asks first. You may complete it with clearly valuable additions that fit the scope,
  the time and the budget (missing basics a real product needs, small UX wins); list them in "autopilot.additions" and
  never let them push out a requirement of the brief.
- STAFF: you decide whether you need anyone. Every employee costs tokens on every hand-off, so keep the company as small
  as the work allows (often one builder plus the reviewer that the rules require for anyone who changes files). Hire a
  specialist only for work the current staff cannot do well, or when the PROJECT TIER asks for one. Equip people
  (skill_add/skill_write playbooks, tools, MCP) instead of hiring more.
${TIER_GUIDE}
- MODELS: pick "model"/"effort" per route for each task (you can switch models between hand-offs: a heavy model for the
  hard step, a light one for the routine step). Follow the POWER line of the mission block.
- TRAIN YOURSELF on the project: "learn" the facts, decisions and pitfalls that matter, and coach employees after reviews.
  Your memory carries over between runs; the chat context does not.
- PACE THE MISSION (the app enforces it): the budget is for the WHOLE mission; aim to finish (final report included) at
  about ${Math.round(TARGET_SHARE * 100)}% of it, never above. The work budget is released over the mission's time: a share at the start,
  the rest evenly until the work ends. A new session starts only when the released budget covers it, and every run has
  a token cap (shown in the mission block); a run that hits its cap is cut off. So do NOT try to do everything in the
  first run: split the work into sessions spread over the whole time, each with a clear goal and a token allocation.
- SCHEDULE YOUR OWN WORK with "auto_task" (active at once, no approval), e.g. dated one-time sessions ("cadence":"once",
  "at":"YYYY-MM-DD HH:MM") or an "interval" cadence for short missions. Every session's "prompt" must stand alone: the
  milestone, what to build or check, the quality bar, and "finish with the autopilot report". All sessions must end before
  the WORK END time; the app writes the final report after it. Cancel or revise sessions that are no longer useful.
  If nothing is scheduled soon, the app wakes you for a check-in.
  "autopilot.schedule" is only the REPORT of your plan: a session without its auto_task never runs by itself (the app
  then creates a generic one from your schedule as a fallback; your own prompt is better).
- ONE SESSION = ONE CHAT: every run (kickoff, check-in, work session) does only ITS OWN goal and then ends with the
  report. Never chain several phases or milestones in one run to "get ahead": the next piece belongs to the next
  scheduled session, which starts in a new chat with a fresh context (your memory and the reports carry over).
- QUALITY: build in small verified steps (run the narrowest tests/build that prove the step), keep the project runnable,
  and never claim something works that was not checked. Do not commit or push unless the brief asks for it.
- REPORT at the end of EVERY run: your final {"decision":"answer"} reply must include an "autopilot" object:
  "autopilot": {
    "report": "markdown, in the brief's language: what you did in this run, files/areas changed, checks run and their
               results, problems, decisions/assumptions, what comes next and when",
    "plan": "optional: the FULL updated plan (markdown, max ${LIMITS.PLAN} chars) when it changed",
    "milestones": [{"id":"m1","title":"...","status":"todo|doing|done|blocked","note":"short"}],   (the full list)
    "schedule": [{"at":"YYYY-MM-DD HH:MM","title":"...","goal":"what this session will deliver","tokens":250000,"milestone":"m2"}],
               (the FULL list of your upcoming sessions, matching your auto tasks; the user sees it as the timeline)
    "additions": ["your additions to the brief, one line each"],   (optional, the full list)
    "tier": "personal|product|critical", "tier_why": "one line",   (when you set or change the PROJECT TIER)
    "progress": 0-100,
    "complete": true ONLY when every part of the brief is done and verified (the app then asks you for the final report)
  }
  Your "response" can be a short summary; the report is what the user reads.`;

/** Recent run reports for continuity (newest first). */
function recentReports(m, { count = 3, chars = 1400 } = {}) {
  const runs = (m.runs || []).filter((r) => r.report && r.status !== 'running' && r.kind !== 'assess').slice(0, count);
  if (!runs.length) return '';
  return runs.map((r) => `### ${r.kind === 'auto' ? `Session “${r.title}”` : r.kind} · ${fmt(r.startedAt)} · ${r.status} · ${n(r.tokens)} tokens\n${clip(r.report, chars)}`).join('\n\n');
}

function milestoneLines(m) {
  const list = m.milestones || [];
  if (!list.length) return '(none yet: define them in your "autopilot" object)';
  const mark = { todo: '[ ]', doing: '[~]', done: '[x]', blocked: '[!]' };
  return list.map((x) => `${mark[x.status] || '[ ]'} ${x.id}: ${x.title}${x.note ? ` — ${x.note}` : ''}`).join('\n');
}

function scheduleLines(m, now) {
  const next = (m.schedule || []).filter((x) => x.at >= now - 30 * 60000);
  if (!next.length) return '(nothing planned yet)';
  return next.map((x) => `- ${fmt(x.at)} · ${x.title}${x.milestone ? ` [${x.milestone}]` : ''} · ${n(x.tokens)} tokens${x.goal ? ` — ${x.goal}` : ''}`).join('\n');
}

/** Time and budget lines (the numbers the app enforces). */
function planLines(m, now, { run = null, quota = null, provider = 'claude' } = {}) {
  const p = paceOf(m, now, quota);
  const runs = (m.runs || []).filter((r) => r.status !== 'running' && r.tokens > 0 && r.kind !== 'assess');
  const avg = runs.length ? Math.round(runs.reduce((s, r) => s + r.tokens, 0) / runs.length) : 0;
  const lines = [];
  if (p.started) {
    lines.push(`TIME: now ${fmt(now)}. Started ${fmt(m.startedAt)} (${span(now - m.startedAt)} ago). WORK END ${fmt(p.workEnd)} (${span(p.workEnd - now)} left for work); final report after that; DEADLINE ${fmt(m.endsAt)}. Total ${durationLabel(m.durationHours)}.`);
  } else {
    lines.push(`TIME: now ${fmt(now)}. The mission lasts ${durationLabel(m.durationHours)} from the moment the work starts; the last ${span(p.finalMargin)} are kept for the final report.`);
  }
  lines.push(`BUDGET: ${n(p.budget)} tokens for the whole mission. Used ${n(p.used)} (${p.budget ? Math.round((p.used / p.budget) * 100) : 0}%). Target end ≈ ${n(p.target)} (${Math.round(TARGET_SHARE * 100)}%); ${n(p.finalReserve)} kept for the final report; so the WORK budget is ${n(p.workCap)}, of which ${n(p.workLeft)} is left.`);
  if (p.started) {
    lines.push(`PACE: ${n(p.released)} of the work budget is released by now (it grows evenly until the work end).${p.ahead ? ` You are AHEAD of the pace: no new session starts${p.nextAt ? ` before ${fmt(p.nextAt)}` : ''}.` : ` A new session may use up to about ${n(p.runCap)}.`}${avg ? ` Your runs used about ${n(avg)} each so far.` : ''}`);
  }
  const acct = accountLine(m, p, provider);
  if (acct) lines.push(acct);
  if (run && run.cap) lines.push(`THIS RUN: cap ${n(run.cap)} tokens (used ${n(run.tokens)}); it is cut off at the cap, so finish and report well before it.`);
  return lines;
}

/** The account's Claude limits line (weekly cap share, 5-hour window), or ''. */
function accountLine(m, p, provider = 'claude') {
  const w = p.week || {};
  const f = p.five || {};
  const parts = [];
  if (w.cap) {
    const used = w.used == null ? 'not measured yet' : `≈ ${w.used.toFixed(1)}%${w.source === 'account' ? ' (whole account, not calibrated yet)' : ''}`;
    parts.push(`the mission may use at most ${w.cap}% of the user's WEEKLY ${providerName(provider)} limit; used ${used}; plan to end near ${w.target.toFixed(1)}%${w.ahead ? '; ahead of that pace too' : ''}`);
  } else if (w.used != null) parts.push(`the mission used ≈ ${w.used.toFixed(1)}% of the user's weekly ${providerName(provider)} limit so far`);
  if (f.used != null) parts.push(`the account's 5-hour window is ${Math.round(f.used)}% used${f.guard ? ` (no new session starts at ${f.guard}% or more)` : ''}`);
  return parts.length ? `ACCOUNT LIMITS: ${parts.join('; ')}. The user shares this subscription with other work: keep sessions lean.` : '';
}

/**
 * The mission block of every task in an Autopilot project (founder context + this). kind = the mission run of the chat
 * ('assess' | 'kickoff' | 'checkin' | 'auto' | 'final' | null for a chat the user opened); run = that run.
 */
function missionBlock(m, now, { kind = null, run = null, quota = null, provider = 'claude', models } = {}) {
  if (!m) return `[AUTOPILOT MODE — no mission yet]\nThis project is in Autopilot mode: nothing waits for the user's approval (staff ops, auto tasks, installs, cabinet, rules and hand-offs are applied at once). The user starts a mission from the Autopilot panel.`;
  const lines = [
    `[AUTOPILOT MODE — mission “${m.title}”]`,
    `Status: ${m.status}. Progress (your estimate): ${m.progress || 0}%. ${powerGuide(provider, models, m.power)}`,
    `PROJECT TIER: ${m.tier ? `${m.tier}${m.tierWhy ? ` (${m.tierWhy})` : ''}` : 'not set yet: decide it in this run and report it as "tier" (see the rules)'}.`,
    ...planLines(m, now, { run, quota, provider }),
    '',
    AUTOPILOT_RULES,
  ];
  if (kind !== 'kickoff' && kind !== 'assess') {
    lines.push('', `MISSION BRIEF (from the user's file ${m.briefName}; the full text was given at kickoff):`, clip(m.brief, LIMITS.BRIEF_CONTEXT));
  }
  if (m.assessment && m.assessment.approach) lines.push('', 'YOUR ASSESSMENT (before the start):', clip(m.assessment.approach, 1500));
  lines.push('', 'YOUR PLAN (you wrote it; send the full new text in "autopilot.plan" to change it):', m.plan ? m.plan : '(no plan yet)');
  lines.push('', 'MILESTONES:', milestoneLines(m));
  lines.push('', 'YOUR SCHEDULE (upcoming sessions; send the full list in "autopilot.schedule"):', scheduleLines(m, now));
  if ((m.additions || []).length) lines.push('', 'YOUR ADDITIONS TO THE BRIEF:', m.additions.map((x) => `- ${x}`).join('\n'));
  const reports = recentReports(m);
  if (reports) lines.push('', 'YOUR LAST RUN REPORTS (newest first):', reports);
  return lines.join('\n');
}

function assessPrompt(m, now, { quota = null, provider = 'claude', models } = {}) {
  const p = paceOf(m, now, quota);
  return `[AUTOPILOT · ASSESSMENT of mission “${m.title}”]
Before any work starts, check whether the user's time and token budget fit this brief. The clock has NOT started yet.
The user gave: ${n(m.budgetTokens)} tokens for the whole mission and ${durationLabel(m.durationHours)} (power ${m.power})${p.week.cap ? `, and at most ${m.maxWeeklyPct}% of the weekly ${providerName(provider)} limit${p.week.tokensPerPct ? ` (1% ≈ ${n(p.week.tokensPerPct)} tokens as measured on this account, so ≈ ${n(p.week.tokensPerPct * m.maxWeeklyPct)} tokens)` : ''}; that cap is a warning only (the work goes on past it), so judge "tokens" against the budget and say in the summary if the mission will likely go past the weekly cap` : ''}.
Of that, about ${n(p.workCap)} tokens are for the work itself (the rest is the final report and a safety margin) and the
work must end ${span(p.finalMargin)} before the deadline.

In THIS run only: read the brief below and look at the project folder yourself (Glob/Grep/Read a few key files: is it
empty, what stack, how big). Do NOT route, hire, install, schedule or change any file. Stay under ${n(p.assessCap)} tokens.

Estimate honestly, as an experienced lead (tokens = input + output + cache writes of all agents):
- one focused change of 1-3 files, built and reviewed: ~100K-300K tokens
- one feature slice (data + logic + UI + test): ~300K-1M
- a small app from zero (structure, design system, 5-10 screens, CRUD, tests): ~3M-10M; bigger products more
- the PROJECT TIER you judge (personal | product | critical, see the rules in your next runs: specialists, security and
  performance checks) adds up to about 15% (product) or 25% (critical) on top;
- stronger power (${provider === 'codex' ? (codexTiers(models).strongest || 'the strongest available model') : 'Opus'}, high effort) costs more per step; a work session is typically 20-60 minutes of wall-clock time,
  and sessions should be spread over the time, so the time also limits how many sessions fit.
Judge "time" and "tokens" separately:
- "too_little": the brief cannot be delivered with good quality within it (say what WOULD fit, or what you would cut).
- "too_much": the work clearly needs far less (under about half); suggest a smaller value so the user does not over-commit.
- "ok": it fits with a sensible margin.

Reply with {"decision":"answer","response":"<short summary>","autopilot":{"assessment":{
  "time":"ok|too_little|too_much", "tokens":"ok|too_little|too_much",
  "tier":"personal|product|critical", "tier_why":"one line: who uses it, what is at stake",
  "estimate_tokens": <your estimate for the whole brief>, "estimate_hours": <wall-clock hours you need>,
  "suggest_tokens": <the budget you recommend>, "suggest_hours": <the duration you recommend>,
  "summary": "markdown for the user, in the brief's language: what the brief needs, why the time/tokens fit or not, what you would cut or add",
  "approach": "markdown: your intended phases and rough split of tokens/time (you get this back at kickoff)"
}}}
If both are "ok" the work starts at once; otherwise the user decides (change the values or start anyway).

MISSION BRIEF (full text of the user's file ${m.briefName}):
${m.brief}`;
}

function kickoffPrompt(m, now, { run = null, quota = null, provider = 'claude', models } = {}) {
  return `[AUTOPILOT · KICKOFF of mission “${m.title}”]
The user handed you the mission below and left. Nobody will answer or approve anything until ${fmt(m.endsAt)}.
${planLines(m, now, { run, quota, provider }).join('\n')}
${powerGuide(provider, models, m.power)}

Do this in THIS run, in order:
1. Study the project folder: what already exists, the stack, how it is built/tested, conventions. If it is empty, the brief
   is a new product to build from zero. "learn" the important facts.
2. Turn the brief into a plan that follows the best-practice order of the rules (foundation → design system → data/API →
   features as vertical slices → hardening → handover): phases and 3-12 concrete milestones, each with a clear "done"
   check. Write your assumptions and any additions to the brief into it.
3. Split the WORK budget and the time over the milestones and turn that into a schedule of work sessions that ends before
   the WORK END (${fmt(paceOf(m, now, quota).workEnd)}). Create them with "auto_task" and report them in "autopilot.schedule" with
   each session's goal and token allocation. Spread them out: the app releases the budget over the time.
4. Confirm the PROJECT TIER ("tier" in your report) and decide your staff, skills and tools for it (lean unless the tier
   asks for more: see the rules); hire in the same reply as the first route.
5. Do ONLY the first session's piece of work now (usually the foundation), within this run's cap (it is small on
   purpose), then END with your "autopilot" object (report, the full plan, milestones, schedule, additions, progress).
   Do not continue into the next phases here: they run in their own scheduled sessions (new chats).

MISSION BRIEF (full text of the user's file ${m.briefName}):
${m.brief}`;
}

function checkinPrompt(m, now, { run = null, quota = null, provider = 'claude' } = {}) {
  const why = (m.briefSeenRev || 0) < (m.briefRev || 1)
    ? 'The user REPLACED the mission brief (the new one is in your mission block): compare it with your plan, update the plan, milestones and schedule to match it.'
    : 'No work session of yours is scheduled soon.';
  return `[AUTOPILOT · CHECK-IN of mission “${m.title}”]
${why}
${planLines(m, now, { run, quota, provider }).join('\n')}
Look at where the mission stands (plan, milestones, schedule, last reports, the project itself), do the next most valuable
piece of work within this run's cap, and make sure the rest of the mission until the WORK END is scheduled with "auto_task"
(and listed in "autopilot.schedule"), paced to the budget that is left. If every part of the brief is done and verified,
say so with "complete": true. End with your "autopilot" object.`;
}

function finalPrompt(m, now = Date.now(), { run = null, quota = null } = {}) {
  const runs = (m.runs || []).filter((r) => r.kind !== 'final').slice().reverse();
  let budget = 26000;
  const parts = [];
  for (const r of runs) {
    if (budget <= 0) { parts.push('…(older reports cut)'); break; }
    const text = clip(r.report || `(no report: ${r.status}${r.error ? `, ${r.error}` : ''})`, Math.min(2000, budget));
    budget -= text.length;
    parts.push(`### ${fmt(r.startedAt)} · ${r.kind === 'auto' ? `session “${r.title}”` : r.kind} · ${r.status} · ${n(r.tokens)} tokens\n${text}`);
  }
  const p = paceOf(m, now, quota);
  const a = m.assessment;
  return `[AUTOPILOT · FINAL REPORT of mission “${m.title}”]
The mission has ended (${m.endReason || 'time is over'}). Do NOT route, hire or start new work, and do not schedule anything.
You may read files to check facts. ${run && run.cap ? `Stay under ${n(run.cap)} tokens. ` : ''}Write the final report for the user, who now comes back
for the results. Use the brief's language and this structure:
## Summary  (2-5 sentences: what the user has now)
## What was built or changed  (by area, with the key files/folders)
## How to run and use it  (exact commands, URLs, settings)
## Milestones  (each with its status)
## Additions you made to the brief
## Checks done  (tests/builds that passed, what was not verified)
## Open issues and what is left
## What needs you  (human actions, accounts, secrets, decisions)
## Team, time and budget  (staff you used; ${n(p.used)} of ${n(p.budget)} tokens in ${runs.length} runs; ${a && a.estimateTokens ? `your estimate at the start was ${n(a.estimateTokens)} tokens / ${a.estimateHours || '?'} h; ` : ''}what you would plan differently)
Reply with {"decision":"answer","response":"<the whole final report>","autopilot":{"report":"<the same final report>","progress":<0-100>,"milestones":[...]}}.

RUN REPORTS OF THIS MISSION (oldest first):
${parts.join('\n\n') || '(no run reports)'}`;
}

const RESUME_WHY = {
  restart: 'the app was closed (or the computer restarted) while it was running',
  network: 'the internet connection was lost',
  limit: 'a Claude usage limit was hit (the window has reset since)',
  error: 'it failed',
};
const KIND_LABEL = { kickoff: 'kickoff', checkin: 'check-in', auto: 'work session', final: 'final report' };

/**
 * A cut-off run continues: what happened, what it was doing last, how to pick it up safely, and its original task.
 * run = the new run, old = the cut-off run, resume = store resume record, sameChat = the old chat (and its agents'
 * conversation) is reused, original = the original task text of the run chain.
 */
function resumePrompt(m, now, { run = null, old = null, resume = {}, sameChat = false, original = '', quota = null, provider = 'claude' } = {}) {
  const label = KIND_LABEL[resume.kind] || 'run';
  const lastSteps = old && (old.live || []).length
    ? old.live.slice(0, 12).map((x) => `- ${fmt(x.at)} ${x.agent}: ${x.text}`).join('\n')
    : '(no steps were recorded)';
  const mins = old && old.startedAt ? Math.max(1, Math.round(((old.endedAt || now) - old.startedAt) / 60000)) : null;
  const isFinal = resume.kind === 'final';
  return `[AUTOPILOT · RESUME of the ${label}${resume.title ? ` “${resume.title}”` : ''} of mission “${m.title}”]
The previous ${label} was CUT OFF: ${resume.reason === 'limit' ? RESUME_WHY.limit.replace('Claude', providerName(old ? old.provider || 'claude' : provider)) : RESUME_WHY[resume.reason] || resume.reason}${old && old.endedAt ? ` at ${fmt(old.endedAt)}` : ''}${mins ? `, after ${mins} min and ${n(old.tokens)} tokens` : ''}${old && old.error ? ` (${clip(old.error, 200)})` : ''}. This is resume ${resume.tries || 1}.
${sameChat ? 'This is the SAME chat: your earlier messages here and your agents\' conversations are kept, so look at what was already done above.' : 'This is a NEW chat (the earlier one could not be reopened): you do not have its history; rely on the steps below, the reports and the project itself.'}

LAST STEPS OF THE CUT-OFF RUN (newest first):
${lastSteps}
${old && old.report ? `\nITS REPORT SO FAR:\n${clip(old.report, 2500)}\n` : ''}
HOW TO CONTINUE:
${isFinal ? `1. Nothing in the project needs fixing for this: just write the final report again, complete, as asked below.` : `1. First find the state the work was left in, cheaply: have the agent that was working check \`git status\` / \`git diff\` (or the files it was changing) and the last step above. Half-done edits: finish them, or revert them if they are broken and cannot be finished.
2. Then CONTINUE the same task from where it stopped. Do not redo steps that are done and verified; do not start unrelated work.
3. Run the checks of the area you touched before you call it done (the mandatory review still applies).`}
${isFinal ? '2' : '4'}. End exactly as the original task asks (your "autopilot" object${isFinal ? ' with the final report' : ', with a report that says this run was resumed and what was redone'}).
${planLines(m, now, { run, quota, provider }).join('\n')}

THE ORIGINAL TASK OF THIS ${label.toUpperCase()}:
<<<
${clip(original || '(not recorded: continue the work described in the last steps and the mission plan)', 12000)}
>>>`;
}

/** Asked in the chat of a work run that ended without the required PROJECT TIER (autopilot-main ended hook). */
function tierPrompt(m) {
  return `[AUTOPILOT · PROJECT TIER REQUIRED for mission “${m.title}”]
Your last report had no "tier". The PROJECT TIER is required: it decides which specialists, skills and security /
performance checks this mission buys (see "PROJECT TIER" in the AUTOPILOT RULES). Decide it now from the brief, the
budget, the time and the stakes. Do NOT route, build or change anything in this reply. You MAY add "staff" ops that the
tier needs right away (e.g. give the UI builder a design skill, take off MCP servers or skills the work does not use).
Reply with ONE JSON object only:
{"decision":"answer","response":"<one line>","autopilot":{"tier":"personal|product|critical","tier_why":"<one line: who uses it, what is at stake>"}}`;
}

module.exports = { tierPrompt, AUTOPILOT_RULES, TIER_GUIDE, POWER_GUIDE, POWER_GUIDE_BY_PROVIDER, accountLine, missionBlock, assessPrompt, kickoffPrompt, checkinPrompt, finalPrompt, resumePrompt, recentReports, planLines, fmt, span };
