'use strict';
// Feature flags from the signed token (goal / gmail / blog) as the app uses them, including the license-driven
// "disabledAgents" (blog is switched off without the "blog" feature) and what happens when the server is down.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseStore } = require('../src/main/license-store');
const { createLicenseClient } = require('../src/main/license-client');
const { createFeatureGate, FEATURES } = require('../src/main/license-features');
const { licenseEnforced } = require('../src/main/license-enforce');
const { runPrompt, TaskControl } = require('../src/main/orchestrator');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) };

function setup(features) {
  const env = { t: Date.UTC(2026, 10, 22, 12), up: true, features };
  const store = createLicenseStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lic-feat-')), 'l.bin'), safeStorage: safe });
  const request = async (_m, _p, body) => {
    if (!env.up) throw new Error('fetch failed');
    const iat = Math.floor(env.t / 1000);
    const input = `${b64({ alg: 'EdDSA', typ: 'DLT', kid: 'k1' })}.${b64({ uid: 'u', plan: 'p', features: env.features, creditsMc: 1000, deviceId: body.deviceId, kid: 'k1', tv: 0, iat, exp: iat + 3600 })}`;
    return { ok: true, token: `${input}.${crypto.sign(null, Buffer.from(input, 'ascii'), privateKey).toString('base64url')}` };
  };
  const client = createLicenseClient({ store, keys: { k1: publicKey.export({ type: 'spki', format: 'pem' }) }, request, now: () => env.t, random: () => 0.5, setTimer: () => ({ unref() {} }), clearTimer() {} });
  const gate = createFeatureGate({ getStatus: () => client.getStatus(), enforced: () => true });
  return { env, client, gate };
}

test('flags follow the token: each feature is independent', async () => {
  const { client, gate } = setup(['gmail']);
  await client.refresh();
  assert.deepEqual([gate.enabled('goal'), gate.enabled('gmail'), gate.enabled('blog')], [false, true, false]);
  assert.equal(gate.check('gmail'), null);
  assert.equal(gate.check('goal').feature, 'goal');
});

test('before the first activation every feature is locked (fail closed)', () => {
  const { gate } = setup(['goal', 'gmail', 'blog']);
  for (const f of Object.values(FEATURES)) assert.equal(gate.enabled(f), false, f);
});

test('unknown feature ids are never enabled, even when the token lists them', async () => {
  const { client, gate } = setup(['goal', 'teleport']);
  await client.refresh();
  assert.equal(gate.enabled('teleport'), false);
  assert.equal(gate.enabled('goal'), true);
});

test('server down: features keep working on the last token until it expires, then lock; reconnect restores them', async () => {
  const { env, client, gate } = setup(['goal', 'blog']);
  await client.refresh();
  env.up = false;
  env.t += 30 * 60 * 1000;
  await client.refresh();
  assert.equal(gate.enabled('goal'), true, 'offline grace');
  env.t += 40 * 60 * 1000; // past the 1 h token
  assert.equal(gate.enabled('goal'), false);
  assert.equal(gate.enabled('blog'), false);
  env.up = true;
  await client.refresh();
  assert.equal(gate.enabled('goal'), true);
});

test('a downgrade at the next refresh removes the feature (a running goal loop re-asserts and stops)', async () => {
  const { env, client, gate } = setup(['goal']);
  await client.refresh();
  assert.doesNotThrow(() => gate.assert('goal'));
  env.features = [];
  await client.refresh();
  assert.throws(() => gate.assert('goal'), (e) => e.code === 'FEATURE_LOCKED');
});

test('a wound-back clock cannot revive an expired token\'s features', async () => {
  const { env, client, gate } = setup(['goal']);
  await client.refresh();
  env.up = false;
  env.t += 2 * 3600 * 1000;
  assert.equal(gate.enabled('goal'), false);
  env.t -= 3 * 3600 * 1000;
  assert.equal(gate.enabled('goal'), false);
});

test('dormant mode (dev/test, license not enforced) leaves everything on; packaged builds cannot opt out', () => {
  assert.equal(licenseEnforced({ env: {}, packaged: false }), false);
  assert.equal(licenseEnforced({ env: { DAMON_LICENSE_ENFORCE: '0' }, packaged: true }), true);
  const dormant = createFeatureGate({ getStatus: () => ({ ok: false }), enforced: () => licenseEnforced({ env: {} }) });
  assert.equal(dormant.enabled('goal'), true);
});

// ---- disabledAgents -------------------------------------------------------------------------------------------------
// index.js builds disabledAgents as: user list + 'blog' when blog is off in settings OR the license lacks "blog" + runtime-unsupported.
test('index.js wires the blog feature into disabledAgents (guards against the expression being dropped)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/index.js'), 'utf8');
  assert.match(src, /disabledAgents:\s*\(\)\s*=>\s*\{[\s\S]*?isBlogEnabled\(.*?\)\s*&&\s*featureGate\.enabled\(FEATURES\.BLOG\)\s*\?\s*\[\]\s*:\s*\['blog'\]/);
});

const route = (target) => ({ decision: 'route', target, task: 'write a post' });
function manager(aminReplies) {
  const calls = [];
  return {
    calls,
    async sendToAgent(_s, agent, msg) {
      calls.push({ agent, msg });
      if (agent === 'aminDamon') { const n = aminReplies.shift(); return typeof n === 'string' ? n : JSON.stringify(n); }
      return `done ${agent}`;
    },
    maybeResetForNewTask() { return false; },
  };
}
const launch = (m, disabledAgents) => runPrompt({ manager: m, sessionId: 'S', prompt: 'hi', emit() {}, notify() {}, control: new TaskControl(), projectPath: process.cwd(), disabledAgents }).then((r) => r);

test('without the "blog" feature the blog agent is refused and never runs; with it, it runs', async () => {
  const { client, gate } = setup(['goal']);
  await client.refresh();
  // same shape as index.js: [...userDisabled, ...(blogOn && gate.enabled(BLOG) ? [] : ['blog'])]
  const disabled = () => [...new Set([...(gate.enabled(FEATURES.BLOG) ? [] : ['blog'])])];

  const locked = manager([route('blog'), { decision: 'answer', response: 'final' }]);
  assert.equal((await launch(locked, disabled)).response, 'final');
  assert.ok(!locked.calls.some((c) => c.agent === 'blog'));
  assert.match(locked.calls.filter((c) => c.agent === 'aminDamon')[1].msg, /blog is disabled by the user and did not run/);

  const { client: c2, gate: g2 } = setup(['blog']);
  await c2.refresh();
  const open = manager([route('blog'), { decision: 'answer', response: 'final' }]);
  await launch(open, () => (g2.enabled(FEATURES.BLOG) ? [] : ['blog']));
  assert.ok(open.calls.some((c) => c.agent === 'blog'));
});

test('other agents are not affected by a missing license feature', async () => {
  const m = manager([route('docs'), { decision: 'answer', response: 'ok' }]);
  await launch(m, () => ['blog']);
  assert.ok(m.calls.some((c) => c.agent === 'docs'));
});
