const test = require('node:test');
const assert = require('node:assert');
const { AgentManager } = require('../src/main/agent-manager');

const MIN = 60 * 1000;
const NOW = 1000 * MIN;

function setup(saved = {}) {
  const m = new AgentManager({ getResumeId: (sid, agent) => saved[`${sid}::${agent}`] || null });
  return m;
}

function agent(overrides = {}) {
  return { runtime: 'claude', alive: true, killed: false, pending: null, primed: true, chars: 10, lastUsedAt: NOW - 60 * MIN, spawnedAt: NOW - 90 * MIN, proc: { killed: false, exitCode: 0 }, ...overrides };
}

function chat(m, sid, agents) {
  m._newSession(sid, '/p');
  Object.assign(m.sessions.get(sid).main.agents, agents);
  return m.sessions.get(sid).main;
}

test('idle reaper: an idle process whose conversation can be resumed is stopped', () => {
  const m = setup({ 's::coding': 'id1' });
  const a = agent();
  const slot = chat(m, 's', { coding: a });
  assert.equal(m.reapIdle({ now: NOW, idleMs: 10 * MIN }), 1);
  assert.equal(slot.agents.coding, undefined);
  assert.equal(a.killed, true);
});

test('idle reaper: keeps recent, running, unrestorable and in-memory agents', () => {
  const m = setup({ 'a::coding': 'x', 'b::coding': 'x', 'c::coding': 'x', 'e::coding': 'x', 'f::coding': 'x' });
  chat(m, 'a', { coding: agent({ lastUsedAt: NOW - MIN }) });
  chat(m, 'b', { coding: agent() }).busy.add('coding');
  chat(m, 'c', { coding: agent() }).owner = 'task1'; // e.g. waiting for the user's confirmation
  chat(m, 'd', { coding: agent() }); // no resume id: killing it would lose the conversation
  chat(m, 'e', { coding: agent({ runtime: 'anthropic', proc: null }) });
  chat(m, 'f', { coding: agent({ pending: {} }) });
  assert.equal(m.reapIdle({ now: NOW, idleMs: 10 * MIN }), 0);
});

test('idle reaper: a process that never got a message is stopped without a resume id', () => {
  const m = setup();
  chat(m, 's', { coding: agent({ primed: false, chars: 0 }) });
  assert.equal(m.reapIdle({ now: NOW, idleMs: 10 * MIN }), 1);
});

test('idle reaper: above the cap the longest-unused processes go first, even before the idle time', () => {
  const m = setup({ 'a::coding': 'x', 'b::coding': 'x', 'c::coding': 'x' });
  const a = chat(m, 'a', { coding: agent({ lastUsedAt: NOW - 3 * MIN }) });
  const b = chat(m, 'b', { coding: agent({ lastUsedAt: NOW - 5 * MIN }) });
  const c = chat(m, 'c', { coding: agent({ lastUsedAt: NOW - 4 * MIN }) });
  assert.equal(m.reapIdle({ now: NOW, idleMs: 10 * MIN, maxIdle: 2 }), 1);
  assert.ok(a.agents.coding && c.agents.coding);
  assert.equal(b.agents.coding, undefined);
});

test('idle reaper: the context meter keeps its last value, until the context is dropped', () => {
  const m = setup({ 's::coding': 'id1' });
  chat(m, 's', { coding: agent({ ctxTokens: 50000, contextWindow: 200000 }) });
  const before = m.getContextEstimate('s', 'coding');
  assert.ok(before > 0);
  m.reapIdle({ now: NOW, idleMs: 10 * MIN });
  assert.equal(m.getContextEstimate('s', 'coding'), before);
  m.clearContext('s');
  assert.equal(m.getContextEstimate('s', 'coding'), 0);
});
