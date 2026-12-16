'use strict';
// Credit meter per provider (Claude, API-key, Codex) and wired to the real license client outbox (how index.js uses it:
// the meter's sink is licenseClient.recordUsage, so the client's balance minus its outbox IS the live lease).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCreditMeter, creditsFor, CODEX_SAFETY, OUTBOX_MAX } = require('../src/main/credit-meter');
const { createLicenseStore } = require('../src/main/license-store');
const { createLicenseClient } = require('../src/main/license-client');
const { checkLicenseGate } = require('../src/main/license-gate');
const { CODEX_PRICE, CODEX_DEFAULT_PRICE } = require('../src/main/providers/codex-runtime');

const memStore = () => { const m = {}; return { get: (k) => m[k], set: (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); } }; };

test('Claude: real costUsd x 10 credits; cost-known events ignore token counts', () => {
  const u = { provider: 'claude', costKnown: true, costUsd: 0.5, input: 9e9, output: 9e9 };
  assert.equal(creditsFor(u), 5000);
  assert.equal(creditsFor({ ...u, costUsd: 0.00001 }), 1); // sub-milli-credit spend is rounded UP, never free
});

test('API-key providers (anthropic / openai-compatible / google-genai): costUsd x 10 credits, same as Claude', () => {
  for (const provider of ['anthropic', 'openai-compatible', 'google-genai']) {
    assert.equal(creditsFor({ provider, costKnown: true, costUsd: 0.25 }), 2500, provider);
  }
});

test('Codex: priced from tokens, never from the (always 0) costUsd; cached tokens bill as input; safety factor applies', () => {
  const tokens = { input: 100_000, cacheRead: 200_000, cacheWrite: 50_000, output: 10_000 };
  for (const model of Object.keys(CODEX_PRICE)) {
    const p = CODEX_PRICE[model];
    const usd = ((350_000) * p.input + 10_000 * p.output) / 1e6;
    assert.equal(creditsFor({ provider: 'codex', costKnown: false, costUsd: 0, model, ...tokens }), Math.ceil(Math.round(usd * CODEX_SAFETY * 10_000 * 1e6) / 1e6), model);
  }
  // unknown model -> default price (never free)
  const d = CODEX_DEFAULT_PRICE;
  assert.equal(creditsFor({ provider: 'codex', costKnown: false, model: 'brand-new', input: 1_000_000 }), Math.ceil(d.input * CODEX_SAFETY * 10_000));
  // a bogus costUsd on a Codex event cannot lower the bill
  assert.equal(creditsFor({ provider: 'codex', costKnown: false, costUsd: 0, model: 'gpt-5', input: 1_000_000 }), creditsFor({ provider: 'codex', costKnown: false, costUsd: 999, model: 'gpt-5', input: 1_000_000 }));
  assert.ok(CODEX_SAFETY >= 1, 'Codex must never be billed below its estimate');
});

test('costKnown:false on a non-codex provider is metered from tokens too (no free usage when the CLI cannot report cost)', () => {
  assert.ok(creditsFor({ provider: 'claude', costKnown: false, costUsd: 0, input: 1000, output: 1000 }) > 0);
});

test('garbage input is metered as 0 and never throws or yields NaN / negatives', () => {
  for (const u of [null, undefined, {}, { provider: 'claude', costUsd: -1 }, { provider: 'claude', costKnown: true, costUsd: NaN }, { provider: 'claude', costKnown: true, costUsd: 'x' },
    { provider: 'codex', costKnown: false, input: -5, output: NaN }]) {
    const r = creditsFor(u);
    assert.ok(Number.isInteger(r) && r >= 0, JSON.stringify(u));
  }
});

test('float noise does not add a milli-credit (0.1 USD is exactly 1000 mc)', () => {
  assert.equal(creditsFor({ provider: 'claude', costKnown: true, costUsd: 0.1 }), 1000);
  assert.equal(creditsFor({ provider: 'claude', costKnown: true, costUsd: 0.29 }), 2900);
});

test('meter: record keeps provider / model / tokens for the outbox record; zero-cost turns are not recorded', () => {
  const m = createCreditMeter({ store: memStore(), newRef: () => 'r1', now: () => 42 });
  const rec = m.record({ provider: 'codex', costKnown: false, model: 'gpt-5', input: 10, output: 5, sessionId: 's', taskId: 't', agent: 'coding' });
  assert.deepEqual({ ref: rec.ref, at: rec.at, provider: rec.provider, model: rec.model, agent: rec.agent, taskId: rec.taskId, sessionId: rec.sessionId }, { ref: 'r1', at: 42, provider: 'codex', model: 'gpt-5', agent: 'coding', taskId: 't', sessionId: 's' });
  assert.deepEqual(rec.tokens, { input: 10, cacheWrite: 0, cacheRead: 0, output: 5 });
  assert.equal(m.record({ provider: 'claude', costKnown: true, costUsd: 0 }), null);
});

test('meter: the outbox is capped at OUTBOX_MAX (oldest dropped) and a corrupt stored entry starts fresh', () => {
  const store = memStore();
  const m = createCreditMeter({ store, newRef: (() => { let i = 0; return () => `r${++i}`; })() });
  for (let i = 0; i < OUTBOX_MAX + 3; i++) m.record({ provider: 'claude', costKnown: true, costUsd: 0.001 });
  assert.equal(m.state().outbox, OUTBOX_MAX);
  assert.equal(m.pending(1)[0].ref, 'r4');
  const broken = { get: () => 'not-an-object', set() {} };
  assert.deepEqual(createCreditMeter({ store: broken }).state(), { leaseMc: 0, spentMc: 0, shortfallMc: 0, outbox: 0 });
  const throwing = { get: () => { throw new Error('disk'); }, set() {} };
  assert.equal(createCreditMeter({ store: throwing }).state().outbox, 0);
});

test('meter + license client: each provider is deducted from the real balance via the sink, once, with a stable ref', async () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) };
  const t0 = Date.UTC(2026, 10, 22, 12);
  const store = createLicenseStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lic-meter-')), 'l.bin'), safeStorage: safe });
  const request = async (_m, p, body) => {
    if (p === '/license/usage') throw new Error('offline');
    const iat = Math.floor(t0 / 1000);
    const input = `${b64({ alg: 'EdDSA', typ: 'DLT', kid: 'k1' })}.${b64({ uid: 'u', plan: 'pro', features: ['goal'], creditsMc: 100_000, deviceId: body.deviceId, kid: 'k1', tv: 0, iat, exp: iat + 3600 })}`;
    return { ok: true, token: `${input}.${crypto.sign(null, Buffer.from(input, 'ascii'), privateKey).toString('base64url')}` };
  };
  const client = createLicenseClient({ store, keys: { k1: publicKey.export({ type: 'spki', format: 'pem' }) }, request, now: () => t0, random: () => 0.5, setTimer: () => ({ unref() {} }), clearTimer() {} });
  await client.refresh();
  const meter = createCreditMeter({ store: memStore(), sink: (r) => client.recordUsage(r), newRef: (() => { let i = 0; return () => `m${++i}`; })() });

  meter.record({ provider: 'claude', costKnown: true, costUsd: 0.2 }); // 2000 mc
  meter.record({ provider: 'anthropic', costKnown: true, costUsd: 0.3 }); // 3000 mc
  const codexMc = creditsFor({ provider: 'codex', costKnown: false, model: 'gpt-5', input: 1_000_000 });
  meter.record({ provider: 'codex', costKnown: false, costUsd: 0, model: 'gpt-5', input: 1_000_000 });

  assert.deepEqual(store.load().outbox.map((o) => o.ref), ['m1', 'm2', 'm3']);
  assert.equal(client.getStatus().pendingMc, 5000 + codexMc);
  assert.equal(client.getStatus().creditsMc, 100_000 - 5000 - codexMc);
  assert.equal(meter.state().outbox, 0, 'the meter must not also keep its own copy (double deduction)');
  assert.equal(checkLicenseGate(client.canStartTask()).budgetUsd, (100_000 - 5000 - codexMc) / 10_000);
});
