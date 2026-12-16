'use strict';

const { randomUUID } = require('node:crypto');
const { IPC } = require('../shared/constants');
const { goalPromptOptions, parseGoalReply, runGoal, teamCapabilities } = require('./goal-store');

function goalMessages(goal) {
  if (!goal?.id) return [];
  return [
    { id: `goal-${goal.id}-start`, role: 'user', text: `🎯 Goal: ${goal.text}`, at: goal.startedAt },
    ...(goal.status === 'done' && goal.finalResponse
      ? [{ id: `goal-${goal.id}-done`, role: 'assistant', text: goal.finalResponse, trail: goal.finalTrail, at: goal.endedAt }]
      : []),
  ];
}

function registerGoalIpc({ ipcMain, getGoals, hasChat, manager, getProvider, isPaid, assertFeature, runPrompt,
  stopTask, send, cabinet, canStart = () => {}, makeId = randomUUID, onError = (err) => console.error('[goal]', err.message) }) {
  const runs = new Map();
  let revision = 0;
  const snapshot = (sessionId) => {
    const goals = getGoals();
    const goal = goals.get(sessionId);
    const draining = runs.has(sessionId) && goal?.status !== 'running' && goal?.questionSource !== 'agent';
    return { sessionId, revision, goal, draining, history: goals.history(sessionId) };
  };
  const publish = (sid) => {
    revision++;
    const state = snapshot(sid);
    send(IPC.GOAL_UPDATE, { ...state, messages: goalMessages(state.goal) });
    return state;
  };
  const requireCap = (budget) => {
    if (isPaid(getProvider()) && !(Number.isFinite(Number(budget)) && Number(budget) > 0)) {
      throw Object.assign(new Error('Set a spending cap (USD) for the active API provider.'), { code: 'BUDGET_REQUIRED' });
    }
  };
  const stop = (sid, reason) => {
    const run = runs.get(sid);
    if (run?.taskId) stopTask(sid, run.taskId, reason);
  };
  const interrupt = (sid, action) => {
    const goals = getGoals();
    if (action === 'pause') goals.pause(sid, 'user');
    else goals.cancel(sid);
    stop(sid, 'user');
    return publish(sid);
  };
  function run(sid) {
    const goals = getGoals();
    const goalId = goals.get(sid).id;
    const provider = getProvider();
    const active = { taskId: null, goalId };
    runs.set(sid, active);
    const current = () => getGoals() === goals && runs.get(sid) === active && hasChat(sid) && goals.matches(sid, goalId);
    const capabilities = async () => teamCapabilities(provider, provider === 'codex'
      ? (await manager.listCodexModels?.() || []).map(({ id }) => id) : manager.getEnabledModels?.(provider));
    const execute = async () => {
      const profile = await capabilities();
      if (!current()) return;
      await runGoal({
        goals, sessionId: sid, registry: manager.registry, provider, capabilities: profile, isCurrent: current,
        emit: (ev) => {
          if (!current()) return;
          publish(sid);
          if (ev.event === 'budget') send(IPC.GOAL_BUDGET_REACHED, { ...ev, revision });
        },
        runStep: async ({ goal, prompt, team }) => {
          assertFeature();
          requireCap(goal.budgetUsd);
          if (provider !== getProvider()) throw Object.assign(new Error('The provider changed. Resume to rebuild the team for the active provider.'), { code: 'GOAL_PROVIDER_CHANGED' });
          const remaining = goal.budgetUsd == null ? null : goal.budgetUsd - goal.spentUsd;
          const taskId = makeId();
          active.taskId = taskId;
          try {
            return await runPrompt(prompt, sid, taskId, remaining, {
              provider, goalId, current,
              options: ({ askUser, projectPath }) => ({
                ...goalPromptOptions({
                  goals, registry: manager.registry, sessionId: sid, askUser, teamOnly: team, provider, capabilities: profile,
                  isCurrent: current, onUpdate: () => publish(sid),
                  cabinet: cabinet?.(projectPath, taskId),
                }),
                goalDecisionFromText: parseGoalReply,
              }),
            });
          } finally { active.taskId = null; }
        },
      });
    };
    void execute().catch((err) => {
      if (current() && goals.get(sid).status === 'running') {
        goals.noteStop(sid, 'error', { message: err.message });
        goals.pause(sid, 'error');
      }
      onError(err);
    }).finally(() => {
      const visible = current();
      if (runs.get(sid) === active) runs.delete(sid);
      if (visible) publish(sid);
    });
  }
  const ensureIdle = (sid) => {
    if (runs.has(sid)) throw new Error('The goal is still running or stopping. Try again when it stops.');
  };
  const handle = (channel, action, { verifyId = true } = {}) => {
    ipcMain.handle(channel, (_event, payload) => {
      try {
        const p = typeof payload === 'string' ? { sessionId: payload } : payload || {};
        const sid = p.sessionId;
        if (!hasChat(sid)) throw Object.assign(new Error('Unknown chat.'), { code: 'NO_SESSION' });
        const goals = getGoals();
        const goal = goals.get(sid);
        if (verifyId && p.goalId && p.goalId !== goal?.id) throw Object.assign(new Error('This goal has changed.'), { code: 'GOAL_CHANGED' });
        const state = action({ sid, p, goals, goal });
        return { ok: true, ...state };
      } catch (err) { return { ok: false, code: err.code, error: err.message }; }
    });
  };

  handle(IPC.GOAL_GET, ({ sid }) => snapshot(sid), { verifyId: false });
  handle(IPC.GOAL_START, ({ sid, p, goals }) => {
    assertFeature();
    canStart(sid); // e.g. founder mode: aminDamon already runs a permanent company in that project
    requireCap(p.budgetUsd);
    ensureIdle(sid);
    goals.start(sid, p);
    for (const id of manager.registry.dynamicIds(sid)) manager.resetAgent?.(sid, id);
    manager.registry.clearSession(sid);
    run(sid);
    return publish(sid);
  }, { verifyId: false });
  handle(IPC.GOAL_PAUSE, ({ sid, goals, goal }) => {
    if (goal?.status !== 'running' && !(goal?.status === 'paused_question' && goal.questionSource === 'agent')) throw new Error('This goal is not running.');
    return interrupt(sid, 'pause');
  });
  handle(IPC.GOAL_RESUME, ({ sid, goals, goal }) => {
    assertFeature();
    if (goal?.status !== 'paused') throw new Error('This goal is not paused.');
    requireCap(goal.budgetUsd);
    ensureIdle(sid);
    goals.resume(sid);
    run(sid);
    return publish(sid);
  });
  handle(IPC.GOAL_CANCEL, ({ sid, goals }) => {
    if (!goals.isActive(sid)) throw new Error('There is no active goal in this chat.');
    return interrupt(sid, 'cancel');
  });
  handle(IPC.GOAL_RAISE_BUDGET, ({ sid, p, goals, goal }) => {
    assertFeature();
    if (!goals.isActive(sid)) throw new Error('There is no active goal in this chat.');
    requireCap(p.budgetUsd);
    if (goal.pauseReason === 'budget') ensureIdle(sid);
    const updated = goals.setBudget(sid, p.budgetUsd, { resume: true });
    if (goal.status === 'paused' && updated.status === 'running') run(sid);
    return publish(sid);
  });
  handle(IPC.GOAL_ANSWER, ({ sid, p, goals, goal }) => {
    assertFeature();
    if (goal?.status !== 'paused_question' || goal.questionSource === 'agent') throw new Error('This goal has no pending question here.');
    requireCap(goal.budgetUsd);
    ensureIdle(sid);
    goals.answerQuestion(sid, p.answer);
    run(sid);
    return publish(sid);
  });

  return {
    interrupt,
    has: (sid) => runs.has(sid),
    any: () => runs.size > 0,
    publish,
    remove(sid) {
      stop(sid, 'deleted');
      getGoals().remove(sid);
      manager.registry.clearSession(sid);
      publish(sid);
    },
  };
}

module.exports = { registerGoalIpc, goalMessages };
