'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const prompts = require('../src/main/autopilot-prompts');
const { directorPrompt } = require('../src/main/founder-prompts');
const { FounderStore } = require('../src/main/founder-store');
const { createAutopilotMain } = require('../src/main/autopilot-main');
const { createAdvisor } = require('../src/main/autopilot-advisor');
const { createQuotaFeed } = require('../src/main/providers/autopilot-quota');
const { codexLimits } = require('../src/main/providers/account-limits');
const { transientOf, paceOf } = require('../src/main/autopilot-store');
const runtime = require('../src/main/providers/codex-runtime');
const { MODEL_CATALOG } = require('../src/shared/constants');

const now = new Date(2026, 1, 2, 12).getTime();
const mission = { title: 'Fixture', brief: 'Build a local counter.', briefName: 'brief.md', status: 'kickoff',
  power: 'medium', budgetTokens: 300000, durationHours: 2, startedAt: now, endsAt: now + 7200000, maxWeeklyPct: 5 };
const catalog = [{ id: 'example-luna' }, { id: 'example-sol' }, ...MODEL_CATALOG.codex];
const strongest = MODEL_CATALOG.codex[0].id;

// SHA-256 of UTF-8 output captured from the working tree before changing the prompts.
// Construct the instant in local time because the original formatter uses local dates.
const snapshots = {
  low: ['dfd440aa6de2d5b4c43b85308b5267c3c3f5ac4118b812a3fb9993f3845b014b','e275c911bb6a53f7559939b7ea74555a50fd0f428958fb9b23132804b92edd9d','2c6b1e4b81d68fb5d6daa77e94c27e64e2c8971e8796356d6fba97229fad6e84'],
  medium: ['b86317acd6a5f89351ae49ea2f849020c0f80ed9bdc3bdf5c2f7655dab2f4216','6c7e122869f515a33d4427c34e7d3f55c4469da84d88933714127248e0d0b054','ec023c4ff0923bcc5b8b2aab0262be226692296485d1461aeb376a13d5b20971'],
  high: ['bc378ddcb8763dbf91d31d10d44d72bffc42a5224f8a47303acdd91bc1f4b290','75afec8c391013c44776c3d31f075c97ba3d7bf72b6bfef0944cc77bb9d97ba2','c33fe682f996983d7f0d5e5fcc4a975dbac39d6c56f04cafecf259504de16f92'],
};
test('Claude prompt bytes match the pre-change snapshots, explicit and default provider', () => {
  for (const [power, hashes] of Object.entries(snapshots)) {
    const expected = [...hashes, '3ca25c0b1cf5878454c103a4e5a7bb0e9e74da7fbba36e11fe3f5fe552e1cb77','6c4e8e622fdd4b0dca4ffca5b2af5480f22e25826b513c363bc4b98b86df0f81','58e4e439d4c6b6c9e1809b360bf88f6fabbcd60e6e1da2930d6f2d9fbe0dca9c'];
    for (const provider of [undefined, 'claude']) {
      const actual = ['missionBlock','assessPrompt','kickoffPrompt','checkinPrompt','resumePrompt','finalPrompt'].map((fn) =>
        createHash('sha256').update(prompts[fn]({ ...mission, power }, now, { provider })).digest('hex'));
      assert.deepEqual(actual, expected);
    }
  }
});

test('Codex prompts use discovered tiers and supported effort levels', () => {
  for (const fn of ['missionBlock','assessPrompt','kickoffPrompt']) {
    const text = prompts[fn](mission, now, { provider: 'codex', models: catalog });
    assert.ok(text.includes(strongest));
    assert.doesNotMatch(text, /Claude|Opus|Fable|Haiku|Sonnet|xhigh/i);
  }
  assert.doesNotMatch(directorPrompt('codex', catalog), /claude-(haiku|opus|sonnet|fable)|claude-artifacts|effort high\/xhigh/);
});

test('Codex hires and edits cap premium models and high effort', () => {
  const store = new FounderStore();
  const options = { provider: 'codex', models: catalog.map(({ id }) => id) };
  const hire = { op: 'hire', id: 'builder', role: 'writer', tools: ['Edit'],
    prompt: 'Implement the work in this folder and report each changed file.' };
  store.applyOps('project', [hire], options);
  assert.equal(store.get('project').employees[0].model, 'example-sol');
  const result = store.applyOps('project', [{ op: 'edit', id: 'builder', model: strongest, effort: 'high' }], options);
  assert.match(result.notes.join(' '), /upgrade_reason/);
  const employee = store.get('project').employees[0];
  assert.equal(employee.model, 'example-sol');
  assert.equal(employee.effort, 'medium');
  const connector = store.applyOps('project', [{ op: 'mcp_add', id: 'builder', name: 'invideo', source: 'connector' }], options);
  assert.deepEqual(connector.effects, []);
  assert.match(connector.notes.join(' '), /available Codex tool/);
});

test('Codex network failures and retry times are interpreted against the run clock', () => {
  const parse = (s) => transientOf(s, { provider: 'codex', now });
  assert.equal(parse('stream disconnected before completion: error sending request').kind, 'network');
  assert.equal(parse('workspace routing discovery failed').kind, 'network');
  assert.equal(parse('429 Too Many Requests: retry in 5 minutes').resetsAt, now + 300000);
  assert.equal(parse('usage_limit_reached: resets_at: 1893456000').resetsAt, 1893456000000);
  assert.equal(parse('usage limit: try again at 2030-01-01T00:00:00Z').resetsAt, 1893456000000);
  assert.equal(parse('usage limit: try again at 1:15 PM').resetsAt, now + 75*60000);
  assert.equal(parse('invalid model'), null);
  assert.ok(runtime.isMissingThread('thread/resume failed: no rollout found for thread id 00000000 (code -32600)'));
  assert.ok(!runtime.isMissingThread('workspace routing discovery failed'));
});

test('Codex quota feed uses matching windows, measures tokens and releases unavailable guards', async () => {
  let time = now;
  let pct = 20;
  let available = true;
  let provider = 'codex';
  const data = new Map();
  const feed = createQuotaFeed({ provider: () => provider, now: () => time, store: data, active: () => true,
    readLimits: async () => codexLimits({ rateLimits: available ? {
      primary: { windowDurationMins: 300, usedPercent: 90, resetsAt: (now + 7200000) / 1000 },
      secondary: { windowDurationMins: 10080, usedPercent: pct, resetsAt: (now + 86400000) / 1000 },
    } : {} }) });
  const main = createAutopilotMain({ founders: () => null, calibrator: feed, now: () => time });
  main.bind(null);
  const m = main.store().start('project', mission, provider).mission;
  feed.track(m.id);
  for (let i=0; i<3; i++) {
    feed.record({ provider, input: 400, output: 100 });
    await feed.sample();
    pct++; time += 300000;
  }
  assert.equal(main.store().quota.rates.week.tokensPerPct, 500);
  assert.ok(paceOf(m, time, main.store().quota).five.hold);
  assert.ok(data.has('usageCalibrationCodex'));
  assert.ok(!data.has('usageCalibration'));
  available = false;
  await feed.sample();
  const p = paceOf(m, time, main.store().quota);
  assert.equal(p.five.hold, null);
  assert.equal(p.week.cap, null);
  assert.equal(p.week.used, null);
  provider = 'claude';
  main.providerChanged();
  assert.equal(main.store().quota.rates.week, null);
});

test('next mission run switches provider and Codex stream tokens reach both caps', async () => {
  let provider = 'claude';
  let n = 0;
  let message;
  const main = createAutopilotMain({ founders: () => ({ isEnabled: () => true }), now: () => now,
    getProvider: () => provider, modelsFor: () => catalog,
    createChat: async () => ({ ok: true, session: { id: String(++n) } }),
    runScheduled: async (s) => { message = s.prompt; return { ok: true }; } });
  main.store().start('project', mission);
  await (await main.launch('project','assess')).done;
  provider = 'codex';
  await (await main.launch('project','kickoff')).done;
  assert.ok(message.includes(strongest));
  main.autoTaskBegan('project','task','Verify','3');
  const parser = runtime.createParser(strongest);
  parser.feed({ type: 'thread.started', thread_id: 'sample' });
  const event = parser.feed({ type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 850, cache_write_input_tokens: 75, output_tokens: 70 } })[0];
  const failed = parser.feed({ type: 'turn.failed', error: { message: 'stream disconnected' } },
    { input_tokens: 1440, cached_input_tokens: 400, output_tokens: 110 },
    { input_tokens: 1470, cached_input_tokens: 410, output_tokens: 119 })[0];
  assert.deepEqual([failed.usage.input, failed.usage.cacheRead, failed.usage.output], [20, 10, 9]);
  assert.equal(event.usage.cacheWrite, 75);
  assert.equal(event.usage.input, 275);
  main.onUsage({ ...event.usage, provider, sessionId: '3' });
  const m = main.store().mission('project');
  assert.equal(m.usage.total, 420);
  assert.equal(m.usage.codexTokens, 420);
  assert.equal(m.runs[0].tokens, 420);
  assert.equal(m.log.filter(l => l.kind === 'provider').length,1);
});

test('Codex advisor replays attachments, compacts on estimated context and isolates its selected model', async () => {
  let provider = 'codex';
  const messages = [];
  const defs = [];
  const manager = { registry: { register: (_,def) => defs.push(def), clearSession() {} },
    createSession() {}, killSession() {}, contextInfo: () => ({ tokens: 0 }),
    sendToAgent: async (_,agent,msg) => { messages.push(msg); return 'A sufficiently detailed summary of the scratch project and all its decisions. '.repeat(2); } };
  const advisor = createAdvisor({ provider: () => provider, models: () => catalog, manager, compactAt: 20, log() {} });
  advisor.setModel('project', strongest);
  await advisor.ask('project',{text:'Read the attachment.', attachments:[{name:'a.txt',text:'violet'}]});
  assert.equal(defs[0].model,strongest);
  assert.equal(runtime.sandboxFor(defs[0], 'advisor'), 'read-only');
  assert.match(messages[0], /violet/);
  assert.ok(advisor.get('project').memory);
  provider = 'claude';
  assert.equal(advisor.get('project').model,null);
  provider = 'codex';
  assert.equal(advisor.get('project').model,strongest);
});

test('premium Codex route needs a reason and the model override ends with that prompt', async () => {
  const { AgentRegistry } = require('../src/main/agent-registry');
  const { runPrompt } = require('../src/main/orchestrator');
  const registry = new AgentRegistry();
  registry.register('s', { id: 'reader', role: 'reader', prompt: 'Check the file.', tools: ['Read'], founder: true });
  const picks = [];
  const efforts = [];
  const replies = [];
  const manager = {
    registry, getProvider: () => 'codex', listCodexModels: async () => catalog,
    setEffortChoice: (_, agent, effort) => { efforts.push(effort); return true; },
    sendToAgent: async (_, agent, msg, timeout, tid, model) => {
      if (agent === 'reader') { picks.push(model); return 'Inspected.'; }
      return JSON.stringify(replies.shift());
    },
  };
  async function route(pick) {
    replies.push({ decision: 'route', target: 'reader', task: 'inspect the file', ...pick }, { decision: 'answer', response: 'done' });
    await runPrompt({ manager, sessionId: 's', prompt: 'inspect', emit() {}, confirm: async () => true,
      founder: { context: () => '', sync() {}, observe: (_, text) => text }, autonomous: true });
  }
  await route({ model: strongest, effort: 'max' });
  await route({ model: strongest, effort: 'xhigh', upgrade_reason: 'This change needs an independent review of authentication.' });
  await route({});
  assert.deepEqual(picks, [undefined, strongest, undefined]);
  assert.deepEqual(efforts, ['high']);
});

test('shared skill installs target the native provider directory and employee paths stay scoped', () => {
  const path = require('node:path');
  const { skillsRootFor } = require('../src/main/installer');
  const ctx = { home: __dirname, agentSkillsDir: __dirname };
  assert.equal(skillsRootFor({ scope: 'user' }, ctx), path.join(__dirname, '.claude', 'skills'));
  assert.equal(skillsRootFor({ scope: 'project', projectPath: __dirname, provider: 'codex' }, ctx),
    path.join(__dirname, '.agents', 'skills'));
  assert.equal(skillsRootFor({ scope: 'agent', agents: ['builder'] }, { ...ctx, providerId: 'codex' }),
    path.join(__dirname, 'builder'));
});
