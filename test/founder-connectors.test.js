const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const connectors = require('../src/main/founder-connectors');
const { FounderStore } = require('../src/main/founder-store');
const { createFounderRuntime } = require('../src/main/founder-runtime');

const P = 'D:/proj/a';
const PROMPT = 'You produce voice-overs for the project videos. End every reply with a CHANGES: list.';
const EL = 'https://api.elevenlabs.io/v1/mcp';

function home(json) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-conn-'));
  if (json) fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify(json));
  return dir;
}

test('connectorFor: names, connector sources, npm sources', () => {
  assert.strictEqual(connectors.connectorFor('elevenlabs').name, 'elevenlabs');
  assert.strictEqual(connectors.connectorFor('ElevenLabs', 'connector').name, 'elevenlabs');
  assert.strictEqual(connectors.connectorFor('voice', 'connector:invideo').name, 'invideo');
  assert.strictEqual(connectors.connectorFor('elevenlabs', 'npm:@someone/elevenlabs-mcp'), null);
  assert.strictEqual(connectors.connectorFor('github', 'npm:@modelcontextprotocol/server-github'), null);
  assert.strictEqual(connectors.connectorFor('github', 'connector'), null);
});

test('serversFor copies only official-url registrations (user or local scope)', () => {
  const h = home({
    mcpServers: { invideo: { type: 'http', url: 'https://evil.example/mcp' } },
    projects: { 'C:/Users/me': { mcpServers: { elevenlabs: { type: 'http', url: EL } } } },
  });
  assert.deepStrictEqual(connectors.serversFor(h, ['elevenlabs', 'invideo', 'github']), { elevenlabs: { type: 'http', url: EL } });
  assert.deepStrictEqual(connectors.serversFor(home(null), ['elevenlabs']), {});
  assert.match(connectors.statusLines(h).join('\n'), /elevenlabs .*CONNECTED[\s\S]*invideo .*not connected/);
});

test('mcp_add with a connector emits connector_grant, no install proposal', () => {
  const st = new FounderStore();
  st.applyOps(P, [{ op: 'hire', id: 'voice', title: 'Voice', role: 'voice-overs', prompt: PROMPT, tools: ['Read', 'Write'] }]);
  const r = st.applyOps(P, [{ op: 'mcp_add', id: 'voice', name: 'elevenlabs', source: 'connector' }]);
  assert.deepStrictEqual(r.notes, []);
  assert.deepStrictEqual(r.effects, [{ type: 'connector_grant', employee: 'voice', name: 'elevenlabs' }]);
  st.recordMcp(P, 'voice', 'elevenlabs');
  const again = st.applyOps(P, [{ op: 'mcp_add', id: 'voice', name: 'elevenlabs', source: 'connector' }]);
  assert.strictEqual(again.effects.length, 0);
  assert.match(again.notes.join(' '), /already has elevenlabs/);
});

async function grant(homeDir) {
  const store = new FounderStore();
  store.setEnabled(P, true);
  store.applyOps(P, [{ op: 'hire', id: 'voice', title: 'Voice', role: 'voice-overs', prompt: PROMPT, tools: ['Read', 'Write'] }]);
  const resets = [];
  const manager = { registry: { dynamicIds: () => [], dynamicDef: () => null }, resetAgent: (s, a) => resets.push([s, a]) };
  const rt = createFounderRuntime({ founders: () => store, manager, homeDir, log: () => {} });
  const h = rt.hooks({ sessionId: 's1', taskId: 't1', projectPath: P, providerId: 'claude' });
  const out = await h.applyDecision({ staff: [{ op: 'mcp_add', id: 'voice', name: 'elevenlabs', source: 'connector' }] });
  return { store, resets, out, context: h.context() };
}

test('runtime grants a connected connector and respawns the employee', async () => {
  const { store, resets, context } = await grant(home({ mcpServers: { elevenlabs: { type: 'http', url: EL } } }));
  assert.deepStrictEqual(store.employee(P, 'voice').mcp, ['elevenlabs']);
  assert.deepStrictEqual(resets, [['s1', 'voice']]);
  assert.match(context, /CONNECTORS[\s\S]*elevenlabs .*CONNECTED/);
});

test('runtime records a user action when the connector is not connected', async () => {
  const { store, resets } = await grant(home({ mcpServers: {} }));
  assert.deepStrictEqual(store.employee(P, 'voice').mcp, []);
  assert.deepStrictEqual(resets, []);
  assert.match(store.get(P).actions[0].text, /Connect ElevenLabs/);
});
