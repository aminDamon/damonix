'use strict';
/**
 * Autopilot mode, main-process glue (index.js creates ONE of these). It connects autopilot-store.js (the mission) to the
 * prompt pipeline (sendPromptImpl / orchestrator runPrompt), the founder company (founder-store.js), the auto-task runner
 * and the renderer.
 *
 *   promptHooks()      per task of an Autopilot project: no approvals (cabinet, rules, installs, auto tasks, hand-offs,
 *                      agent questions are decided automatically), the mission block in aminDamon's context, his
 *                      "autopilot" field (report/plan/milestones/complete), and the run bookkeeping when the task ends.
 *   onUsage()          every agent turn: counts mission tokens and stops a run that goes past its cap or the work budget.
 *   holdAutoTask()     the auto-task runner asks whether a task must wait (mission paused, ahead of its pace, ended).
 *   autoTaskBegan() / autoTaskFinished()   an auto task of an Autopilot project is a mission work session ("auto" run).
 *   runner             AutopilotRunner: assessment, kickoff, check-ins and the final report (+ stops overdue runs).
 *   registerIpc()      autopilot:get | start | update | control | export | account-refresh (+ autopilot:changed events),
 *                      and the advisor chat: autopilot:advisor-get | -send | -model | -reset | -compact | -apply | -save.
 *   calibrator         (usage-calibration.js) the account's 5-hour/weekly limit readings and the learned spend per 1%:
 *                      pushed into the store (setQuota) for the weekly-limit cap, the 5-hour guard and the reports.
 */
const fs = require('fs');
const path = require('path');
const { AutopilotStore, AutopilotError, LIMITS, POWERS, ENDED, paceOf, durationLabel } = require('./autopilot-store');
const { AutopilotRunner } = require('./autopilot-runner');
const prompts = require('./autopilot-prompts');

const MISSION_FIELDS = ['title', 'brief', 'briefName', 'budgetTokens', 'durationHours', 'power', 'maxWeeklyPct', 'fiveHourGuard'];
const RUN_TITLES = { assess: '🔎 Assessment', kickoff: '🚀 Kickoff', checkin: '🧭 Check-in', final: '🏁 Final report', auto: '⏰ Work session' };

const { providerName } = require('./providers/autopilot-policy');

function createAutopilotMain({
  founders, // () => FounderStore of the signed-in account
  keyOf,
  createChat, // async (projectPath, opts) => { ok, session } (same path as "New chat")
  runScheduled, // ({ id, sessionId, prompt, title }) => Promise<result>
  isOnline = async () => true,
  canStart = () => true,
  send = () => {},
  stopTask = () => {},
  releaseSession = () => {}, // (sessionId) stop the idle agent processes of a finished run chat (RAM)
  chatExists = () => true, // (sessionId) is this chat still there (a resumed run continues in it)?
  setChatPower = () => {}, // (sessionId, power) the power level of a mission chat follows the mission
  cabinet = null, // { apply(projectPath, proposal, agent) -> Promise<{ok,message}>, changed(projectPath) }
  rules = null, // { apply(projectPath, proposal, agent) -> {ok,message}, changed(projectPath) }
  getProvider = () => 'claude',
  modelsFor = () => undefined,
  calibrator = null, // UsageCalibrator (usage-calibration.js) or null
  weightOf = null, // (model, usage) => API-price-weighted dollars of one turn (Claude Code turns only)
  advisor = null, // createAdvisor(...) (autopilot-advisor.js) or null
  now = () => Date.now(),
  log = (...a) => console.warn('[autopilot]', ...a),
} = {}) {
  let store = new AutopilotStore({ keyOf, now });
  let unbind = () => {};

  /** The calibrator's view → the store (weekly-limit share, 5-hour guard). */
  function pushQuota() {
    if (!calibrator) return;
    const v = calibrator.view();
    const trackers = {};
    for (const { mission } of store.liveMissions()) { const t = calibrator.tracker(mission.id); if (t) trackers[mission.id] = t; }
    for (const st of store.projects.values()) { const id = st && st.mission && st.mission.id; if (id && !trackers[id]) { const t = calibrator.tracker(id); if (t) trackers[id] = t; } }
    store.setQuota({ ...(v.provider && { provider: v.provider }), at: v.latest ? v.latest.at : null, week: v.latest ? v.latest.week : null, five: v.latest ? v.latest.five : null, rates: v.rates, trackers });
  }

  function providerChanged() {
    if (!calibrator?.switched?.()) return;
    for (const { mission } of store.liveMissions()) calibrator.track(mission.id);
    pushQuota();
    send('autopilot:changed', {});
    calibrator.sample().catch((err) => log(err.message));
  }

  function bind(accountStore) {
    unbind();
    store = new AutopilotStore({ store: accountStore, keyOf, now });
    // Runs still marked 'running' in this user's data were cut off when the app last closed: nothing of theirs can run
    // now (no user is signed in at start-up, and every agent process is stopped when the user changes; sign-out is
    // refused while tasks run). The start-up sweep alone saw only the empty signed-out store, so missions stayed stuck.
    try { store.interruptRuns(); } catch (err) { log(`interrupt on bind failed: ${err.message}`); }
    const offStore = store.onChange((projectPath) => send('autopilot:changed', { projectPath }));
    const offCal = calibrator ? calibrator.onChange(() => { pushQuota(); send('autopilot:changed', {}); }) : () => {};
    unbind = () => { offStore(); offCal(); };
    if (getProvider() === 'codex' && calibrator) {
      for (const { mission } of store.liveMissions()) calibrator.track(mission.id);
    }
    if (advisor) advisor.bind(accountStore);
    pushQuota();
  }

  const isAutopilot = (projectPath) => !!projectPath && store.isOn(projectPath) && !!founders()?.isEnabled(projectPath);

  /** Every auto task still waiting for approval becomes active at once (Autopilot: no approvals). Returns notes. */
  function approvePendingAutoTasks(projectPath) {
    const notes = [];
    const fsStore = founders();
    const mission = store.liveMission(projectPath);
    for (const t of fsStore?.get(projectPath)?.autoTasks || []) {
      if (t.status !== 'proposed' && !t.proposal) continue;
      try {
        fsStore.decideAutoTask(projectPath, t.id, 'approve');
        if (mission) store.addAutoTask(projectPath, t.id);
        notes.push(`auto task “${t.title}” is active now (autopilot: no approval needed).`);
        store.note(projectPath, 'schedule', `Scheduled work session “${t.title}”.`);
      } catch (err) { notes.push(`auto task “${t.title}”: ${err.message}`); }
    }
    return notes;
  }

  /**
   * SAFETY NET for "one session = one chat": every future session of aminDamon's schedule ("autopilot.schedule") that
   * has no auto task near its time becomes a one-time auto task made by the app, so it runs in its own new chat with a
   * fresh context. (Seen: he wrote a schedule but never created the auto tasks, then did every phase in the kickoff
   * chat.) App-made tasks that are no longer in the schedule (he moved the session) or that his own auto task replaced
   * are removed. Idempotent; runs after every run's decision and on every runner tick. Returns notes.
   */
  const SLOT_MS = 45 * 60000;
  const tierAsked = new Set(); // run ids whose chat was asked for the missing PROJECT TIER (once each)
  const CATCHUP_MS = 6 * 3600000; // a missed planned session older than this gets no catch-up run
  function ensureScheduled(projectPath) {
    const notes = [];
    const m = store.liveMission(projectPath);
    const fsStore = founders();
    if (!m || !m.startedAt || !['running', 'kickoff'].includes(m.status) || !fsStore) return notes;
    const t = now();
    const workEnd = paceOf(m, t, store.quota).workEnd;
    const mine = new Set(m.autoTaskIds || []);
    const made = new Set(m.madeTaskIds || []);
    const tasks = (fsStore.get(projectPath)?.autoTasks || []).filter((x) => mine.has(x.id) && (x.status === 'active' || x.status === 'proposed'));
    const running = (x) => (x.runs || []).some((r) => r.status === 'running');
    const near = (a, b) => a && b && Math.abs(a - b) <= SLOT_MS;
    const future = (m.schedule || []).filter((x) => x.at > t + 60000 && x.at < workEnd - 10 * 60000);
    // 1. Drop app-made tasks his own task replaced, or whose session left the schedule. A task that is due, late or
    //    about to start is never dropped (its schedule item is no longer "future" then: that once deleted a session
    //    a minute before its slot), and the whole schedule counts as "planned", not only the future part.
    const remove = [];
    for (const x of tasks.filter((y) => made.has(y.id) && !running(y) && y.nextRunAt && y.nextRunAt > t + SLOT_MS)) {
      const replaced = tasks.some((y) => !made.has(y.id) && near(y.nextRunAt, x.nextRunAt));
      const item = (m.schedule || []).filter((s) => near(s.at, x.nextRunAt)).sort((a, b) => Math.abs(a.at - x.nextRunAt) - Math.abs(b.at - x.nextRunAt))[0];
      // He rewrote that slot (new title or goal): the app-made task is made again below with the new text.
      const stale = item && !/\(catch-up\)$/.test(x.title) && (x.title !== item.title.slice(0, 80) || (item.goal && !String(x.prompt || '').includes(item.goal)));
      if (replaced || !item || stale) remove.push(x);
    }
    if (remove.length) {
      fsStore.applyOps(projectPath, remove.map((x) => ({ op: 'auto_task_cancel', id: x.id, reason: 'no longer in the mission schedule, or changed in it' })), { by: 'autopilot' });
      store.setMadeTasks(projectPath, { remove: remove.map((x) => x.id) });
      notes.push(`removed or refreshed ${remove.length} app-made session(s) (left the schedule or changed in it).`);
    }
    const left = tasks.filter((x) => !remove.includes(x));
    // 2. Create the missing sessions.
    const pad = (n) => String(n).padStart(2, '0');
    const local = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    // While the PROJECT TIER is missing, the session settles it FIRST (it decides the skills and checks of this very work).
    const tierFirst = m.tier ? '' : 'FIRST: the PROJECT TIER is not set. Decide it (see the rules), report "tier" and "tier_why" in the "autopilot" object of your FIRST reply, and equip the staff for it (skills, tools; take off unused MCP servers) before you route the work.\n';
    const ops = [];
    for (const s of future) {
      if (left.some((x) => near(x.nextRunAt, s.at))) continue;
      ops.push({
        op: 'auto_task', cadence: 'once', at: local(s.at), title: s.title.slice(0, 80),
        prompt: `[AUTOPILOT WORK SESSION of mission “${m.title}” · made by the app from YOUR schedule]
`
          + `This is "${s.title}" from the schedule you wrote${s.milestone ? ` (milestone ${s.milestone})` : ''}. Planned goal: ${s.goal || '(see the plan)'}. `
          + `Token share: about ${Math.round(s.tokens || 0).toLocaleString('en-US')} tokens (the run cap in the mission block wins).
`
          + tierFirst
          + "Do ONLY this session's work, in this chat. First check the milestones in the mission block: if this goal is already done, take the "
          + 'next milestone that is not done instead (do not redo finished work). Build in small verified steps, run the checks of the area '
          + 'you touched, then end with your "autopilot" report. Next time create the remaining sessions yourself with "auto_task".',
      });
    }
    // 3. A planned session whose slot passed without any run (deleted, app closed, the PC asleep) gets ONE catch-up run
    //    soon: only the latest missed one, only within CATCHUP_MS, and only when no session of his is due soon anyway.
    const ranNear = (at) => (m.runs || []).some((r) => r.kind !== 'assess' && r.startedAt && r.startedAt >= at - SLOT_MS && r.startedAt <= at + CATCHUP_MS);
    const missed = (m.schedule || []).filter((s) => s.at >= m.startedAt && s.at < t - 2 * 60000 && s.at > t - CATCHUP_MS
      && !(m.caughtUp || []).includes(s.at) && !ranNear(s.at) && !tasks.some((x) => near(x.nextRunAt, s.at))).pop();
    const dueSoon = left.some((x) => x.nextRunAt && x.nextRunAt <= t + 2 * SLOT_MS) || future.some((x) => x.at <= t + 2 * SLOT_MS);
    if (missed && !dueSoon && t + 15 * 60000 < workEnd) {
      store.markCaughtUp(projectPath, missed.at);
      ops.push({
        op: 'auto_task', cadence: 'once', at: local(t + 2 * 60000), title: `${missed.title.slice(0, 66)} (catch-up)`,
        prompt: `[AUTOPILOT WORK SESSION of mission “${m.title}” · CATCH-UP made by the app]
`
          + `Your planned session "${missed.title}" (${local(missed.at)}) did not run. Planned goal: ${missed.goal || '(see the plan)'}. `
          + `Token share: about ${Math.round(missed.tokens || 0).toLocaleString('en-US')} tokens (the run cap in the mission block wins).
`
          + tierFirst
          + "Do ONLY this session's work, in this chat. First check the milestones in the mission block: if this goal is already done, take the "
          + 'next milestone that is not done instead (do not redo finished work). Build in small verified steps, run the checks of the area '
          + 'you touched, then end with your "autopilot" report, and keep the rest of the schedule realistic.',
      });
      notes.push(`missed session "${missed.title}" gets a catch-up run.`);
    }
    if (ops.length) {
      const before = new Set((fsStore.get(projectPath)?.autoTasks || []).map((x) => x.id));
      const r = fsStore.applyOps(projectPath, ops, { by: 'autopilot' });
      const created = (fsStore.get(projectPath)?.autoTasks || []).filter((x) => !before.has(x.id)).map((x) => x.id);
      notes.push(...approvePendingAutoTasks(projectPath));
      created.forEach((id) => store.addAutoTask(projectPath, id));
      store.setMadeTasks(projectPath, { add: created });
      if (created.length) store.note(projectPath, 'schedule', `${created.length} planned session(s) had no auto task: the app scheduled them (each runs in its own chat).`);
      for (const n of r.notes || []) notes.push(`schedule: ${n}`);
    }
    return notes;
  }

  /** The mission run of a chat, for the context block. */
  const runOf = (sessionId) => store.runOfSession(sessionId)?.run || null;

  /**
   * Hooks for one task of a project in Autopilot mode, or null for any other project.
   * Returns { autonomous: true, power, wrapFounder(h), cabinet(agent, proposals), rules(agent, proposals),
   *           journal(kind, text), activity(ev), ended({ ok, response, error, stopReason }) }.
   * power: the mission's power level (low|medium|high) for every task of the project while a mission is live, else null.
   */
  function promptHooks({ projectPath, sessionId, taskId, provider = getProvider() }) {
    if (!isAutopilot(projectPath)) return null;
    const run = store.runOfSession(sessionId);
    if (run && !run.run.taskId) store.attachRun(projectPath, run.run.id, { taskId });
    const journal = (kind, text) => { try { store.note(projectPath, kind, text); } catch { /* best effort */ } };
    const live = store.liveMission(projectPath);
    return {
      autonomous: true,
      power: live && POWERS.includes(live.power) ? live.power : null,
      journal,
      /** An orchestrator progress event of this chat: the live "what is happening now" feed of the mission run. */
      activity(ev) { try { store.activity(sessionId, ev); } catch { /* best effort */ } },
      wrapFounder(h) {
        if (!h) return h;
        return {
          ...h,
          context: () => {
            const base = h.context ? h.context() : '';
            const m = store.liveMission(projectPath);
            const r = runOf(sessionId);
            return `${base}\n\n${prompts.missionBlock(m, now(), { kind: r ? r.kind : null, run: r, provider, models: modelsFor(provider), quota: store.quotaFor(provider) })}`;
          },
          applyDecision: async (o) => {
            const r = h.applyDecision ? await h.applyDecision(o) : { notes: [], summary: [], staffChanged: false };
            const notes = [...(r.notes || []), ...approvePendingAutoTasks(projectPath)];
            try { notes.push(...store.applyDecision(projectPath, sessionId, o).map((x) => `autopilot: ${x}`)); } catch (err) { notes.push(`autopilot: ${err.message}`); }
            try { notes.push(...ensureScheduled(projectPath).map((x) => `autopilot: ${x}`)); } catch (err) { notes.push(`autopilot: schedule check failed: ${err.message}`); }
            return { ...r, notes };
          },
        };
      },
      // Cabinet proposals are applied at once (the user approves nothing in Autopilot mode).
      async cabinet(agent, proposals) {
        if (!cabinet) return [];
        const notes = [];
        for (const p of proposals) {
          try {
            const r = await cabinet.apply(projectPath, p, agent);
            notes.push(`📌 Cabinet: ${r.ok ? r.message : `failed — ${r.message}`} (autopilot).`);
            if (r.ok) journal('cabinet', `Cabinet (${agent}): ${r.message}`);
          } catch (err) { notes.push(`📌 Cabinet: failed — ${err.message}.`); }
        }
        try { cabinet.changed(projectPath); } catch { /* best effort */ }
        return notes;
      },
      rules(agent, proposals) {
        if (!rules) return [];
        const notes = [];
        for (const p of proposals) {
          try {
            const r = rules.apply(projectPath, p, agent);
            notes.push(`📏 Rules: ${r.ok ? r.message : `failed — ${r.message}`} (autopilot).`);
            if (r.ok) journal('rules', `Rules (${agent}): ${r.message}`);
          } catch (err) { notes.push(`📏 Rules: failed — ${err.message}.`); }
        }
        try { rules.changed(projectPath); } catch { /* best effort */ }
        return Promise.resolve(notes);
      },
      /** The task of this chat ended: its mission run (if it is one) ends with it. */
      ended({ ok = true, response = '', error = null, stopReason = null } = {}) {
        const r = store.runOfSession(sessionId);
        if (!r || (r.run.taskId && r.run.taskId !== taskId)) return;
        store.finishRun(r.projectPath, r.run.id, { ok, response, error, stopReason });
        const release = () => setTimeout(() => { try { releaseSession(sessionId); } catch { /* best effort */ } }, 5000);
        // The PROJECT TIER is required: a work run that ended without it is asked once more, in the same chat (cheap:
        // a tier-only reply, the context is still cached). Never for the assessment or the final report.
        const m = store.liveMission(r.projectPath);
        if (ok && !stopReason && m && !m.tier && ['kickoff', 'checkin', 'auto'].includes(r.run.kind) && !tierAsked.has(r.run.id)) {
          tierAsked.add(r.run.id);
          setTimeout(() => {
            Promise.resolve(runScheduled({ id: `autopilot:${m.id}`, sessionId, prompt: prompts.tierPrompt(m), title: m.title }))
              .catch(() => {}).finally(release);
          }, 1500);
          return;
        }
        release();
      },
    };
  }

  /** Usage event of any agent turn: count mission tokens; stop a run that went past its cap. */
  function onUsage(data) {
    if (!data || !data.sessionId) return;
    // Spend at API list prices (cache reads included): only Claude Code turns count toward the Claude subscription limits.
    calibrator?.record?.(data);
    let weightedUsd = 0;
    if (weightOf && (!data.provider || data.provider === 'claude')) { try { weightedUsd = weightOf(data.model, data) || 0; } catch { weightedUsd = 0; } }
    const r = store.recordUsage(data.sessionId, { ...data, weightedUsd });
    if (!r || !r.over) return;
    const cap = r.cap ? r.cap.toLocaleString('en-US') : '?';
    const why = { budget: 'the work budget of the mission is used up', final: `the final report reached its cap (${cap} tokens)`, assess: `the assessment reached its cap (${cap} tokens)` }[r.over] || `the run reached its cap (${cap} tokens, paced to the mission's time)`;
    store.note(r.projectPath, 'budget', `Run stopped: ${why}.`);
    if (data.taskId) stopTask(data.sessionId, data.taskId, 'budget');
  }

  // ---- auto tasks of an Autopilot project are mission work sessions -----------------------------------------------
  const holdAutoTask = (projectPath, taskId) => store.holdsAutoTask(projectPath, taskId);

  function autoTaskBegan(projectPath, taskId, title, sessionId) {
    if (!sessionId || !isAutopilot(projectPath)) return;
    const m = store.liveMission(projectPath);
    if (!m) return;
    let prompt = '';
    try { prompt = founders()?.get(projectPath)?.autoTasks?.find((t) => t.id === taskId)?.prompt || ''; } catch { prompt = ''; }
    store.beginRun(projectPath, { kind: 'auto', provider: getProvider(), title, sessionId, autoTaskId: taskId, prompt });
    try { setChatPower(sessionId, m.power); } catch { /* best effort */ }
  }

  function autoTaskFinished(projectPath, taskId, r = {}) {
    const m = store.mission(projectPath);
    const run = (m?.runs || []).find((x) => x.autoTaskId === taskId && x.status === 'running');
    if (run) store.finishRun(projectPath, run.id, { ok: r.ok !== false, error: r.error || null });
  }

  // ---- the runner: assessment, kickoff, check-ins, final report ---------------------------------------------------
  async function launch(projectPath, kind) {
    if (kind === 'resume') return launchResume(projectPath);
    const m = store.liveMission(projectPath);
    if (!m) throw new Error('No live mission.');
    const run = store.beginRun(projectPath, { kind, provider: getProvider(), title: m.title });
    if (!run) throw new Error('The mission ended.');
    const fail = (err) => { store.finishRun(projectPath, run.id, { ok: false, error: err && err.message ? err.message : String(err) }); };
    let chat;
    try {
      const pad = (x) => String(x).padStart(2, '0');
      const d = new Date(now());
      const title = `${RUN_TITLES[kind] || '🤖 Autopilot'} · ${m.title.slice(0, 50)} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      chat = await createChat(projectPath, { newChat: true, title, activate: false, autoTask: { id: `autopilot:${m.id}`, slot: run.id } });
      if (!chat || !chat.ok) throw new Error(chat && chat.error ? chat.error : 'Could not create the chat');
    } catch (err) { fail(err); throw err; }
    store.attachRun(projectPath, run.id, { sessionId: chat.session.id });
    try { setChatPower(chat.session.id, m.power); } catch { /* best effort */ }
    send('autotask:chat', { session: { ...chat.session, power: m.power } });
    const live = store.mission(projectPath);
    const t = now();
    const provider = run.provider || 'claude';
    const options = { run, quota: store.quotaFor(provider), provider, models: modelsFor(provider) };
    const message = kind === 'assess' ? prompts.assessPrompt(live, t, options)
      : kind === 'kickoff' ? prompts.kickoffPrompt(live, t, options)
      : kind === 'final' ? prompts.finalPrompt(live, t, options)
      : prompts.checkinPrompt(live, t, options);
    store.setRunPrompt(projectPath, run.id, message);
    const done = Promise.resolve(runScheduled({ id: `autopilot:${m.id}`, sessionId: chat.session.id, prompt: message, title: m.title }))
      .then((res) => {
        // Normally the task's own end already closed the run (promptHooks.ended); this covers a run that never started.
        const still = (store.mission(projectPath)?.runs || []).find((x) => x.id === run.id && x.status === 'running');
        if (still) store.finishRun(projectPath, run.id, { ok: !!(res && res.ok !== false), error: res && res.error, response: res && res.response, stopReason: res && res.stopReason });
      }, fail);
    return { done };
  }

  /**
   * Continue a cut-off run (app closed, network lost, Claude limit): in the SAME chat when it still exists, so aminDamon
   * and his agents get their own conversation back (the CLI resumes it), with a prompt that says what happened, what the
   * run was doing last and what its task was. Otherwise in a new chat with the same information.
   */
  async function launchResume(projectPath) {
    const m = store.liveMission(projectPath);
    const r = store.pendingResume(projectPath);
    if (!m || !r) throw new Error('Nothing to resume.');
    const old = (m.runs || []).find((x) => x.id === r.runId) || null;
    const root = (m.runs || []).find((x) => x.id === r.rootId) || old;
    let original = (root && root.prompt) || (old && old.prompt) || '';
    const run = store.beginRun(projectPath, { kind: r.kind, provider: getProvider(), title: r.title || m.title, autoTaskId: r.autoTaskId, resumeOf: r, prompt: original });
    if (!run) throw new Error('The mission ended.');
    const fail = (err) => { store.finishRun(projectPath, run.id, { ok: false, error: err && err.message ? err.message : String(err) }); };
    let sessionId = null;
    let sameChat = false;
    try {
      if ((old?.provider || 'claude') === (run.provider || 'claude') && r.sessionId && chatExists(r.sessionId)) { sessionId = r.sessionId; sameChat = true; }
      else {
        const pad = (x) => String(x).padStart(2, '0');
        const d = new Date(now());
        const title = `↻ ${RUN_TITLES[r.kind] || '🤖 Autopilot'} (resumed) · ${(r.title || m.title).slice(0, 50)} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        const chat = await createChat(projectPath, { newChat: true, title, activate: false, autoTask: { id: `autopilot:${m.id}`, slot: run.id } });
        if (!chat || !chat.ok) throw new Error(chat && chat.error ? chat.error : 'Could not create the chat');
        sessionId = chat.session.id;
        send('autotask:chat', { session: { ...chat.session, power: m.power } });
      }
    } catch (err) { fail(err); throw err; }
    store.attachRun(projectPath, run.id, { sessionId });
    try { setChatPower(sessionId, m.power); } catch { /* best effort */ }
    const live = store.mission(projectPath);
    const t = now();
    const provider = run.provider || 'claude';
    const options = { run, quota: store.quotaFor(provider), provider, models: modelsFor(provider) };
    // The final report and the kickoff/check-in are rebuilt with today's numbers; a work session keeps its task text.
    if ((root?.provider || 'claude') !== provider && r.kind !== 'auto') original = '';
    if (r.kind === 'final') original = prompts.finalPrompt(live, t, options);
    else if (!original && r.kind === 'kickoff') original = prompts.kickoffPrompt(live, t, options);
    else if (!original && r.kind === 'checkin') original = prompts.checkinPrompt(live, t, options);
    const message = prompts.resumePrompt(live, t, { ...options, old, resume: r, sameChat, original });
    const done = Promise.resolve(runScheduled({ id: `autopilot:${m.id}`, sessionId, prompt: message, title: r.title || m.title }))
      .then((res) => {
        const still = (store.mission(projectPath)?.runs || []).find((x) => x.id === run.id && x.status === 'running');
        if (still) store.finishRun(projectPath, run.id, { ok: !!(res && res.ok !== false), error: res && res.error, response: res && res.response, stopReason: res && res.stopReason });
      }, fail);
    return { done };
  }

  /** Housekeeping on every runner tick: stop runs past their time; pause the auto tasks of missions that ended. */
  /**
   * The user extends the time (after downtime / the time ran out with budget left): the store moves the deadline and the
   * missed sessions; here the app-made tasks of the old slots go (a paused or held once-task would otherwise run at
   * once), the mission's other paused tasks are resumed, the weekly tracker counts again, and the schedule is re-made.
   */
  function extendMission(projectPath, hours) {
    const out = store.extend(projectPath, { hours });
    const m = store.mission(projectPath);
    const fsStore = founders();
    if (fsStore && m) {
      const made = new Set(m.madeTaskIds || []);
      const tasks = (fsStore.get(projectPath)?.autoTasks || []).filter((x) => (m.autoTaskIds || []).includes(x.id) && x.status !== 'completed');
      const old = tasks.filter((x) => made.has(x.id));
      if (old.length) {
        try { fsStore.applyOps(projectPath, old.map((x) => ({ op: 'auto_task_cancel', id: x.id, reason: 'the mission time was extended: the session moves to after now' })), { by: 'autopilot' }); } catch (err) { log(`could not cancel old sessions: ${err.message}`); }
        store.setMadeTasks(projectPath, { remove: old.map((x) => x.id) });
      }
      for (const x of tasks.filter((t) => !made.has(t.id) && t.status === 'paused')) {
        try { fsStore.decideAutoTask(projectPath, x.id, 'resume'); } catch (err) { log(`could not resume ${x.id}: ${err.message}`); }
      }
    }
    if (calibrator && m) { try { calibrator.track(m.id); } catch {} }
    try { ensureScheduled(projectPath); } catch (err) { log(`schedule check failed: ${err.message}`); }
    return { state: store.get(projectPath), moved: out.moved };
  }

  function sweep() {
    for (const { projectPath } of store.liveMissions()) {
      try { ensureScheduled(projectPath); } catch (err) { log(`schedule check failed: ${err.message}`); }
    }
    for (const { projectPath, run } of store.overdueRuns()) {
      store.note(projectPath, 'time', `Run stopped: ${run.kind === 'final' ? 'the deadline passed' : 'the work time is over (the final report must be ready by the deadline)'}.`);
      if (run.sessionId && run.taskId) stopTask(run.sessionId, run.taskId, 'time');
    }
    for (const { projectPath, ids } of store.toRelease()) {
      const fsStore = founders();
      for (const id of ids) {
        const t = fsStore?.get(projectPath)?.autoTasks?.find((x) => x.id === id);
        if (t && t.status === 'active') { try { fsStore.decideAutoTask(projectPath, id, 'pause'); } catch (err) { log(`could not pause ${id}: ${err.message}`); } }
      }
      store.markReleased(projectPath);
    }
    // The account trackers of ended missions stop counting.
    if (calibrator) {
      for (const st of store.projects.values()) {
        const m = st && st.mission;
        if (m && ENDED.has(m.status) && calibrator.tracker(m.id) && !calibrator.tracker(m.id).endedAt) calibrator.untrack(m.id);
      }
    }
  }

  /** Is a mission run going anywhere (the calibrator samples more often then)? */
  const anyRunning = () => store.liveMissions().some(({ mission }) => (mission.runs || []).some((r) => r.status === 'running'));

  const runner = new AutopilotRunner({
    list: () => store.liveMissions().filter((x) => isAutopilot(x.projectPath)),
    next: (projectPath, t) => {
      // "Scheduled" = an active auto task of this project that runs within the mission's schedule window (a quarter of
      // its duration, 30 min to 12 h) or is due now. A session booked far ahead does not stop the check-ins in between.
      const m = store.mission(projectPath);
      const ahead = m ? paceOf(m, t).scheduleWindow : 12 * 3600000;
      const autoTasksActive = (founders()?.get(projectPath)?.autoTasks || []).some((x) => x.status === 'active'
        && (x.nextRunAt === undefined || (x.nextRunAt !== null && x.nextRunAt <= t + ahead)));
      return store.nextAction(projectPath, t, { autoTasksActive });
    },
    isOnline,
    canStart,
    launch,
    sweep,
    log,
  }, { now });

  // ---- mode switch (FOUNDER_SET_MODE with mode) ----------------------------------------------------------------------
  function setOn(projectPath, on) { return store.setOn(projectPath, on); }

  // ---- export ---------------------------------------------------------------------------------------------------------
  function exportMarkdown(m) {
    const d = (ms) => (ms ? prompts.fmt(ms) : '—');
    const n = (x) => Math.round(Number(x) || 0).toLocaleString('en-US');
    const lines = [
      `# Autopilot mission: ${m.title}`, '',
      `- Status: ${m.status}${m.endReason ? ` (${m.endReason})` : ''}`,
      `- Started: ${d(m.startedAt)} · Deadline: ${d(m.endsAt)}${m.endedAt ? ` · Ended: ${d(m.endedAt)}` : ''} · Duration: ${durationLabel(m.durationHours)} · Power: ${m.power}`,
      `- Budget: ${n(m.budgetTokens)} tokens · Used: ${n(m.usage?.total)} tokens (${m.budgetTokens ? Math.round(((m.usage?.total || 0) / m.budgetTokens) * 100) : 0}%)${m.usage?.costUsd ? ` ($${Number(m.usage.costUsd).toFixed(2)})` : ''}`,
      ...(() => { const w = paceOf(m, now(), store.quotaFor(m.provider)).week; return w.used != null || w.cap ? [`- Weekly ${providerName(m.provider)} limit: ≈ ${w.used != null ? w.used.toFixed(1) : '?'}% used by the mission${w.cap ? ` (cap ${w.cap}%)` : ''}${w.source === 'account' ? ' — whole-account increase, not calibrated' : w.confidence ? ` — calibration ${w.confidence}` : ''}`] : []; })(),
      `- Brief: ${m.briefName} · Progress: ${m.progress || 0}%`, '',
    ];
    if (m.final) lines.push('## Final report', '', m.final.report, '');
    if (m.assessment) {
      const a = m.assessment;
      lines.push('## Assessment before the start', '', `- Time: ${a.time || '?'} · Tokens: ${a.tokens || '?'}${a.estimateTokens ? ` · Estimate: ${n(a.estimateTokens)} tokens` : ''}${a.estimateHours ? `, ${a.estimateHours} h` : ''}`, '', a.summary || '', '');
    }
    if ((m.additions || []).length) lines.push('## Additions to the brief', '', ...m.additions.map((x) => `- ${x}`), '');
    if ((m.milestones || []).length) lines.push('## Milestones', '', ...m.milestones.map((x) => `- [${x.status === 'done' ? 'x' : ' '}] ${x.title} (${x.status})${x.note ? ` — ${x.note}` : ''}`), '');
    if (m.plan) lines.push('## Plan', '', m.plan, '');
    lines.push('## Run reports', '');
    for (const r of (m.runs || []).slice().reverse()) {
      lines.push(`### ${d(r.startedAt)} · ${r.kind === 'auto' ? `Work session “${r.title}”` : (RUN_TITLES[r.kind] || r.kind).replace(/^\S+\s/, '')} · ${r.status} · ${n(r.tokens)} tokens`, '', r.report || `_No report${r.error ? `: ${r.error}` : ''}._`, '');
    }
    lines.push('## Journal', '', ...(m.log || []).slice().reverse().map((l) => `- ${d(l.at)} · ${l.text}`), '', '## Mission brief', '', m.brief || '');
    return lines.join('\n');
  }

  // ---- the advisor's facts --------------------------------------------------------------------------------------------
  /** What the advisor is told with every message: time, the account's limits and calibration, the mission's state. */
  function advisorFacts(projectPath) {
    const t = now();
    const lines = [`now: ${prompts.fmt(t)}`, `project folder: ${projectPath}`];
    const v = calibrator ? calibrator.view() : null;
    const l = v && v.latest;
    if (l && t - l.at < 6 * 3600000) {
      if (l.five) lines.push(`account 5-hour window: ${Math.round(l.five.used)}% used${l.five.resetsAt ? `, resets ${prompts.fmt(l.five.resetsAt)}` : ''}`);
      if (l.week) lines.push(`account weekly limit: ${Math.round(l.week.used)}% used${l.week.resetsAt ? `, resets ${prompts.fmt(l.week.resetsAt)}` : ''} (read ${prompts.span(t - l.at)} ago)`);
    } else lines.push('account limits: not read yet');
    const w = v && v.rates.week;
    if (v?.provider === 'codex') lines.push(w
      ? `Codex calibration: 1% of the weekly window ≈ ${w.tokensPerPct} budget tokens (${w.confidence} confidence).`
      : 'Codex calibration: where a weekly window is available the account increase counts until a rate is measured. Pace on tokens when windows are unavailable.');
    else lines.push(w
      ? `calibration on this account: 1% of the weekly limit ≈ ${Math.round(w.tokensPerPct).toLocaleString('en-US')} tokens (as counted for the budget) ≈ $${w.usdPerPct.toFixed(2)} at API prices; confidence ${w.confidence} (${w.segments} measurements). It varies with the model mix: Opus uses the limit faster.`
      : 'calibration: not measured yet (the app learns it from the account readings while Claude is used; until then a weekly-limit cap is enforced from the whole account\'s increase, which is conservative)');
    const m = store.mission(projectPath);
    if (m && !ENDED.has(m.status)) {
      const p = paceOf(m, t, store.quota);
      lines.push(`live mission: “${m.title}” (${m.status}), ${p.used.toLocaleString('en-US')} of ${m.budgetTokens.toLocaleString('en-US')} tokens used, ${durationLabel(m.durationHours)}, power ${m.power}${m.endsAt ? `, deadline ${prompts.fmt(m.endsAt)}` : ''}${p.week.used != null ? `, ≈ ${p.week.used.toFixed(1)}% of the weekly limit` : ''}`);
    } else if (m) lines.push(`last mission: “${m.title}” ${m.status}`);
    else lines.push('no mission yet in this project');
    return lines.join('\n');
  }

  // ---- IPC ------------------------------------------------------------------------------------------------------------
  function registerIpc({ ipcMain, projectOf, guardErr, dialog, getWindow, channels }) {
    const handle = (channel, fn) => ipcMain.handle(channel, async (_e, args) => {
      try {
        const a = args && typeof args === 'object' ? args : {};
        return { ok: true, ...(await fn(a, projectOf(a))) };
      } catch (err) {
        if (err instanceof AutopilotError) return { ok: false, code: err.code, error: err.message };
        return guardErr(err);
      }
    });
    const kick = () => setTimeout(() => runner.tick().catch(() => {}), 500);
    const account = () => (calibrator ? calibrator.view() : null);
    handle(channels.GET, (_a, projectPath) => ({ state: store.get(projectPath), limits: LIMITS, account: account() }));
    handle(channels.START, (a, projectPath) => {
      if (!isAutopilot(projectPath)) throw new AutopilotError('NOT_AUTOPILOT', 'Switch this project to Autopilot mode first.');
      const state = store.start(projectPath, { title: a.title, brief: a.brief, briefName: a.briefName, budgetTokens: a.budgetTokens, durationHours: a.durationHours, power: a.power, maxWeeklyPct: a.maxWeeklyPct, fiveHourGuard: a.fiveHourGuard }, getProvider());
      if (calibrator && state && state.mission) {
        calibrator.track(state.mission.id);
        calibrator.sample().then(() => pushQuota(), () => {}); // a fresh reading: the tracker's starting point and the 5-hour window
      }
      kick();
      return { state };
    });
    handle(channels.UPDATE, (a, projectPath) => {
      const patch = {};
      for (const k of MISSION_FIELDS) if (a[k] !== undefined) patch[k] = a[k];
      const state = store.update(projectPath, patch);
      kick();
      return { state };
    });
    handle(channels.CONTROL, (a, projectPath) => {
      const action = String(a.action || '');
      // A running mission run stops with "stop"; "pause"/"finish" let the current run end on its own.
      if (action === 'stop') {
        const m = store.mission(projectPath);
        for (const r of (m?.runs || []).filter((x) => x.status === 'running' && x.sessionId && x.taskId)) stopTask(r.sessionId, r.taskId, 'cancelled');
      }
      if (action === 'extend') { const r = extendMission(projectPath, a.hours); kick(); return r; }
      const state = store.control(projectPath, action);
      if (['resume', 'finish', 'accept', 'reassess'].includes(action)) kick();
      if (action === 'stop') sweep();
      return { state };
    });
    handle(channels.EXPORT, async (a, projectPath) => {
      const st = store.get(projectPath);
      const m = a.missionId ? [st?.mission, ...(st?.archive || [])].find((x) => x && x.id === a.missionId) : st?.mission;
      if (!m) throw new AutopilotError('NO_MISSION', 'No mission to export.');
      const safe = m.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'mission';
      const r = await dialog.showSaveDialog(getWindow(), { defaultPath: path.join(projectPath, `autopilot-${safe}.md`), filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (r.canceled || !r.filePath) return { canceled: true };
      fs.writeFileSync(r.filePath, exportMarkdown(m), 'utf8');
      return { path: r.filePath };
    });
    if (channels.ACCOUNT) {
      handle(channels.ACCOUNT, async () => {
        if (!calibrator) return { account: null };
        await calibrator.sample();
        pushQuota();
        return { account: account() };
      });
    }

    // ---- the advisor chat ----
    if (!advisor || !channels.ADVISOR_GET) return;
    handle(channels.ADVISOR_GET, (_a, projectPath) => ({ advisor: advisor.get(projectPath) }));
    handle(channels.ADVISOR_MODEL, (a, projectPath) => ({ advisor: advisor.setModel(projectPath, a.model || null) }));
    handle(channels.ADVISOR_RESET, (_a, projectPath) => ({ advisor: advisor.reset(projectPath) }));
    if (channels.ADVISOR_COMPACT) handle(channels.ADVISOR_COMPACT, async (_a, projectPath) => ({ advisor: await advisor.compact(projectPath) }));
    handle(channels.ADVISOR_SEND, async (a, projectPath) => {
      const m = store.mission(projectPath);
      const draft = a.draft && typeof a.draft === 'object' ? { ...a.draft } : {};
      if (m && !ENDED.has(m.status) && !a.draft) {
        Object.assign(draft, { mission: `live (${m.status})`, title: m.title, budgetTokens: m.budgetTokens, durationHours: m.durationHours, power: m.power, maxWeeklyPct: m.maxWeeklyPct, fiveHourGuard: m.fiveHourGuard, brief: m.brief, briefName: m.briefName });
      }
      const r = await advisor.ask(projectPath, { text: a.text, attachments: a.attachments || (a.attachment ? [a.attachment] : null), draft });
      return { message: r.message, advisor: advisor.get(projectPath) };
    });
    handle(channels.ADVISOR_APPLY, (a, projectPath) => {
      const proposal = advisor.proposalOf(projectPath, a.messageId);
      if (!proposal) throw new AutopilotError('NO_PROPOSAL', 'That message has no proposal.');
      if (a.target === 'mission') {
        const patch = {};
        for (const k of MISSION_FIELDS) if (proposal[k] !== undefined) patch[k] = proposal[k];
        const state = store.update(projectPath, patch);
        advisor.markApplied(projectPath, a.messageId, 'mission');
        kick();
        return { state, proposal };
      }
      advisor.markApplied(projectPath, a.messageId, 'form');
      return { proposal };
    });
    handle(channels.ADVISOR_SAVE, async (a, projectPath) => {
      const proposal = advisor.proposalOf(projectPath, a.messageId);
      if (!proposal || !proposal.brief) throw new AutopilotError('NO_PROPOSAL', 'That message has no mission file.');
      const r = await dialog.showSaveDialog(getWindow(), { defaultPath: path.join(projectPath, proposal.briefName || 'mission.md'), filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (r.canceled || !r.filePath) return { canceled: true };
      fs.writeFileSync(r.filePath, `${proposal.brief}\n`, 'utf8');
      return { path: r.filePath };
    });
  }

  return {
    bind, store: () => store, isAutopilot, setOn, promptHooks, onUsage, holdAutoTask, autoTaskBegan, autoTaskFinished,
    runner, launch, sweep, registerIpc, providerChanged, exportMarkdown, approvePendingAutoTasks, ensureScheduled, extendMission, paceOf, pushQuota, anyRunning, advisorFacts,
  };
}

module.exports = { createAutopilotMain, RUN_TITLES };
