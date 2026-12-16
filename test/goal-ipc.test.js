'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { IPC } = require('../src/shared/constants');
const { GoalStore } = require('../src/main/goal-store');
const { AgentRegistry } = require('../src/main/agent-registry');
const { registerGoalIpc } = require('../src/main/goal-ipc');

test('a pending answer survives feature lock, a CLI-to-API switch, and a failed delivery', async () => {
  const goals = new GoalStore();
  const registry = new AgentRegistry();
  const handlers = new Map();
  const prompts = [];
  let provider = 'claude';
  let locked = false;
  let nextReply;
  let drained;
  const sid = 'chat';
  const goal = goals.start(sid, { text: 'Deliver the answer' });
  goals.askQuestion(sid, 'Which format?');
  registerGoalIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    getGoals: () => goals, hasChat: id => id === sid, manager: { registry },
    getProvider: () => provider, isPaid: id => id !== 'claude',
    assertFeature() { if (locked) throw Object.assign(new Error('Locked'), { code: 'FEATURE_LOCKED' }); },
    async runPrompt(prompt) { prompts.push(prompt); return nextReply; },
    send(channel, state) {
      if (channel === IPC.GOAL_UPDATE && !state.draining && state.goal.status !== 'running') drained?.();
    },
  });
  const invoke = (channel, payload = {}) => handlers.get(channel)(null, { sessionId: sid, goalId: goal.id, ...payload });
  locked = true;
  assert.equal(invoke(IPC.GOAL_ANSWER, { answer: 'CSV' }).code, 'FEATURE_LOCKED');
  assert.equal(goals.get(sid).status, 'paused_question');
  locked = false;
  provider = 'google-genai';
  assert.equal(invoke(IPC.GOAL_ANSWER, { answer: 'CSV' }).code, 'BUDGET_REQUIRED');
  assert.equal(prompts.length, 0);
  assert.ok(invoke(IPC.GOAL_RAISE_BUDGET, { budgetUsd: 2 }).ok);
  nextReply = { code: 'FEATURE_LOCKED', error: 'License changed', costUsd: 0.25 };
  const stopped = new Promise(resolve => { drained = resolve; });
  assert.ok(invoke(IPC.GOAL_ANSWER, { answer: 'CSV' }).ok);
  await stopped;
  const paused = goals.get(sid);
  assert.equal(paused.pauseReason, 'feature_locked');
  assert.equal(paused.pendingAnswer, 'CSV');
  assert.equal(paused.spentUsd, 0.25);
  assert.match(prompts[0], /CSV/);
  locked = true;
  assert.equal(invoke(IPC.GOAL_RESUME).code, 'FEATURE_LOCKED');
  assert.equal(goals.get(sid).pendingAnswer, 'CSV');
  assert.equal(prompts.length, 1);
});
