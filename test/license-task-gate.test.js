'use strict';
// Task-start gating end to end: real license client + store + signed tokens -> checkLicenseGate, the way index.js wires it
// (sendPromptImpl: checkLicenseGate(licenseClient.canStartTask())). Three refusal codes exist for starting work:
//   LICENSE_EXPIRED / NO_CREDITS (task gate) and FEATURE_LOCKED (feature gate, for Goal / Gmail / Blog).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseStore } = require('../src/main/license-store');
const { createLicenseClient } = require('../src/main/license-client');
const { checkLicenseGate } = require('../src/main/license-gate');
const { createFeatureGate, FEATURES } = require('../src/main/license-features');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const KEYS = { k1: publicKey.export({ type: 'spki', format: 'pem' }) };
const fakeSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`enc:${s}`),
  decryptString: (b) => { const t = b.toString(); if (!t.startsWith('enc:')) throw new Error('bad'); return t.slice(4); },
};

function signToken(deviceId, { iat, ttl = 3600, creditsMc = 5000, features = ['goal', 'gmail', 'blog'], plan = 'pro' }) {
  const input = `${b64({ alg: 'EdDSA', typ: 'DLT', kid: 'k1' })}.${b64({ uid: 'u1', plan, features, creditsMc, deviceId, kid: 'k1', tv: 0, iat, exp: iat + ttl })}`;
  return `${input}.${crypto.sign(null, Buffer.from(input, 'ascii'), privateKey).toString('base64url')}`;
}

/** Client against a controllable fake server. `server` fields can be changed between refreshes. */
function setup(server = {}) {
  const env = { t: Date.UTC(2026, 10, 22, 12), up: true, server: { creditsMc: 5000, features: ['goal', 'gmail', 'blog'], plan: 'pro', ...server } };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lic-gate-')), 'license.bin');
  const store = createLicenseStore({ file, safeStorage: fakeSafe });
  const request = async (_m, p, body) => {
    if (!env.up) throw new Error('fetch failed');
    if (p === '/license/usage') return { ok: true, balanceMc: env.server.creditsMc };
    return { ok: true, license: { plan: env.server.plan }, token: signToken(body.deviceId, { iat: Math.floor(env.t / 1000), ...env.server }) };
  };
  const client = createLicenseClient({ store, keys: KEYS, request, now: () => env.t, random: () => 0.5, setTimer: () => ({ unref() {} }), clearTimer() {} });
  const startGate = (opts) => checkLicenseGate(client.canStartTask(), opts);
  return { env, client, store, startGate };
}

test('code LICENSE_EXPIRED: never activated (no token yet)', () => {
  const { startGate } = setup();
  const g = startGate();
  assert.equal(g.ok, false);
  assert.equal(g.code, 'LICENSE_EXPIRED');
  assert.match(g.error, /License unavailable/);
});

test('code LICENSE_EXPIRED: token expired while the server is unreachable (running tasks are not the gate\'s business)', async () => {
  const { env, client, startGate } = setup();
  await client.refresh();
  assert.equal(startGate().ok, true);
  env.up = false;
  env.t += 61 * 60 * 1000;
  const g = startGate();
  assert.equal(g.ok, false);
  assert.equal(g.code, 'LICENSE_EXPIRED');
});

test('code LICENSE_EXPIRED: a wound-back clock gets the clock-specific message, even with a valid token and credits', async () => {
  const { env, client, startGate } = setup();
  await client.refresh();
  env.up = false;
  env.t -= 3 * 3600 * 1000; // back in time, token still "valid" by the local clock
  const g = startGate();
  assert.equal(g.ok, false);
  assert.equal(g.code, 'LICENSE_EXPIRED');
  assert.match(g.error, /clock was set back/);
});

test('code NO_CREDITS: valid license, zero balance', async () => {
  const { client, startGate } = setup({ creditsMc: 0 });
  await client.refresh();
  const g = startGate();
  assert.equal(g.ok, false);
  assert.equal(g.code, 'NO_CREDITS');
  assert.match(g.error, /No credits left/);
});

test('code NO_CREDITS: usage still waiting in the outbox counts against the balance', async () => {
  const { env, client, startGate } = setup({ creditsMc: 1000 });
  await client.refresh();
  env.up = false;
  client.recordUsage({ ref: 'spend:1', costMc: 1000 }); // spends the whole balance while offline
  const g = startGate();
  assert.equal(g.ok, false);
  assert.equal(g.code, 'NO_CREDITS');
});

test('LICENSE_EXPIRED wins over NO_CREDITS (an invalid license is never reported as "top up")', () => {
  assert.equal(checkLicenseGate({ ok: false, creditsMc: 0 }).code, 'LICENSE_EXPIRED');
  assert.equal(checkLicenseGate(null).code, 'LICENSE_EXPIRED');
  assert.equal(checkLicenseGate(undefined, { budgetUsd: 5 }).code, 'LICENSE_EXPIRED');
});

test('code FEATURE_LOCKED: the plan from the signed token decides, per feature', async () => {
  const { client } = setup({ plan: 'free', features: [], creditsMc: 5000 });
  await client.refresh();
  const gate = createFeatureGate({ getStatus: () => client.getStatus(), enforced: () => true });
  // task gate passes (credits and license are fine) but every gated feature is locked
  assert.equal(checkLicenseGate(client.canStartTask()).ok, true);
  for (const f of Object.values(FEATURES)) {
    assert.equal(gate.check(f).code, 'FEATURE_LOCKED', f);
    assert.throws(() => gate.assert(f), (e) => e.code === 'FEATURE_LOCKED' && e.feature === f);
  }
});

test('the three gate codes are distinct and have the documented shape', () => {
  const gate = createFeatureGate({ getStatus: () => ({ ok: true, features: [] }), enforced: () => true });
  const codes = [checkLicenseGate(null).code, checkLicenseGate({ ok: true, creditsMc: 0 }).code, gate.check('goal').code];
  assert.deepEqual(codes, ['LICENSE_EXPIRED', 'NO_CREDITS', 'FEATURE_LOCKED']);
  for (const r of [checkLicenseGate(null), checkLicenseGate({ ok: true, creditsMc: 0 }), gate.check('goal')]) {
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, 'string');
  }
});

test('budgetUsd comes from the balance: 10 credits = 1 USD', async () => {
  const { client, startGate } = setup({ creditsMc: 25_000 }); // 25 credits
  await client.refresh();
  const g = startGate();
  assert.equal(g.ok, true);
  assert.equal(g.budgetUsd, 2.5);
});

test('budgetUsd: the user cap is kept when lower, the balance caps it when higher, junk caps are ignored', async () => {
  const { client, startGate } = setup({ creditsMc: 25_000 });
  await client.refresh();
  assert.equal(startGate({ budgetUsd: 1 }).budgetUsd, 1);
  assert.equal(startGate({ budgetUsd: 100 }).budgetUsd, 2.5);
  for (const junk of [0, -3, NaN, 'abc', null, undefined]) assert.equal(startGate({ budgetUsd: junk }).budgetUsd, 2.5, String(junk));
});

test('budgetUsd shrinks as usage is recorded (pending outbox is deducted) and a refresh restores the server balance', async () => {
  const { env, client, startGate } = setup({ creditsMc: 25_000 });
  await client.refresh();
  env.up = false;
  client.recordUsage({ ref: 'u:1', costMc: 5000 }); // 0.5 USD of model spend (5 credits)
  assert.equal(startGate().budgetUsd, 2);
  client.recordUsage({ ref: 'u:2', costMc: 20_000 });
  assert.equal(startGate().ok, false); // balance fully used by pending records
  assert.equal(startGate().code, 'NO_CREDITS');
  env.up = true;
  env.server.creditsMc = 7000; // server already booked the usage and tells us the real balance
  await client.refresh();
  assert.equal(startGate().budgetUsd, 0.7);
});

test('the gate result carries no stale budget when it refuses', async () => {
  const { client, startGate } = setup({ creditsMc: 0 });
  await client.refresh();
  assert.equal('budgetUsd' in startGate({ budgetUsd: 3 }), false);
});
