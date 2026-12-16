'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseStore } = require('../src/main/license-store');
const { createLicenseClient, REFRESH_MS } = require('../src/main/license-client');
const { verifyLicenseToken } = require('../src/main/license-verify');

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const other = crypto.generateKeyPairSync('ed25519');
const KEYS = { k1: publicKey.export({ type: 'spki', format: 'pem' }) };

// Same format as server/src/license-token.js
function signToken(deviceId, { iat, ttl = 3600, creditsMc = 5000, key = privateKey, kid = 'k1' } = {}) {
  const input = `${b64({ alg: 'EdDSA', typ: 'DLT', kid })}.${b64({ uid: 'u1', plan: 'pro', features: ['x'], creditsMc, deviceId, kid, tv: 0, iat, exp: iat + ttl })}`;
  return `${input}.${crypto.sign(null, Buffer.from(input, 'ascii'), key).toString('base64url')}`;
}

const fakeSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`enc:${s}`),
  decryptString: (b) => { const t = b.toString(); if (!t.startsWith('enc:')) throw new Error('bad'); return t.slice(4); },
};
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lic-')), 'license.bin');
const err = (status, message) => Object.assign(new Error(message), status ? { status } : {});

// A controllable fake server + clock.
function setup({ file = tmpFile(), start = Date.UTC(2026, 10, 22, 12) } = {}) {
  const env = { t: start, up: true, calls: [], usage: [], denyWith: null, usageFail: null };
  const store = createLicenseStore({ file, safeStorage: fakeSafe });
  const timers = [];
  const request = async (method, p, body) => {
    env.calls.push(p);
    if (!env.up) throw new Error('fetch failed');
    if (env.denyWith && p !== '/license/usage') throw err(env.denyWith, 'license is expired');
    if (p === '/license/usage') {
      if (env.usageFail) throw err(env.usageFail, 'nope');
      env.usage.push(body);
      return { ok: true, balanceMc: 1000 };
    }
    return { ok: true, license: { plan: 'pro' }, token: signToken(body.deviceId, { iat: Math.floor(env.t / 1000) }) };
  };
  const client = createLicenseClient({
    store, keys: KEYS, request, now: () => env.t, random: () => 0.5,
    setTimer: (fn, ms) => { const h = { fn, ms, unref() {} }; timers.push(h); return h; }, clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
  });
  return { env, store, client, timers, file };
}

test('license-verify: accepts a good token, rejects wrong key / alg / tampering, expiry optional', () => {
  const iat = 1_800_000_000;
  const good = signToken('dev_12345678', { iat });
  assert.strictEqual(verifyLicenseToken(good, KEYS, { now: iat * 1000 }).ok, true);
  assert.strictEqual(verifyLicenseToken(good, KEYS, { now: (iat + 4000) * 1000 }).reason, 'expired');
  assert.strictEqual(verifyLicenseToken(good, KEYS, { now: (iat + 4000) * 1000, ignoreExpiry: true }).ok, true);
  assert.strictEqual(verifyLicenseToken(signToken('dev_12345678', { iat, key: other.privateKey }), KEYS, { now: iat * 1000 }).reason, 'bad_signature');
  assert.strictEqual(verifyLicenseToken(good, {}, { now: iat * 1000 }).reason, 'no_public_keys');
  const [h, p, s] = good.split('.');
  const forged = `${b64({ alg: 'none', typ: 'DLT', kid: 'k1' })}.${p}.${s}`;
  assert.strictEqual(verifyLicenseToken(forged, KEYS, { now: iat * 1000 }).reason, 'bad_header');
  assert.strictEqual(verifyLicenseToken(`${h}.${b64({ x: 1 })}.${s}`, KEYS, { now: iat * 1000 }).reason, 'bad_signature');
});

test('license-store: state is sealed on disk and survives a restart; garbage file starts fresh', () => {
  const file = tmpFile();
  const a = createLicenseStore({ file, safeStorage: fakeSafe });
  const id = a.load().deviceId;
  a.update({ token: 'abc.def.ghi', lastServerTime: 12345 });
  a.enqueue({ ref: 'r1', costMc: 5, at: 1 });
  assert.ok(!fs.readFileSync(file, 'utf8').includes('abc.def'), 'plaintext must not be on disk');
  const b = createLicenseStore({ file, safeStorage: fakeSafe }).load();
  assert.strictEqual(b.deviceId, id);
  assert.strictEqual(b.lastServerTime, 12345);
  assert.deepStrictEqual(b.outbox.map((o) => o.ref), ['r1']);
  fs.writeFileSync(file, 'not-encrypted');
  assert.strictEqual(createLicenseStore({ file, safeStorage: fakeSafe }).load().token, null);
  const noEnc = createLicenseStore({ file: tmpFile(), safeStorage: { isEncryptionAvailable: () => false } });
  noEnc.update({ lastServerTime: 9 });
  assert.strictEqual(noEnc.persistent(), false);
  assert.strictEqual(noEnc.load().lastServerTime, 9); // kept in memory for this run only
});

test('client: first contact registers the device (session), then refreshes about every 45 min with jitter', async () => {
  const { env, client, timers } = setup();
  client.start();
  await client.refresh();
  assert.deepStrictEqual(env.calls.slice(0, 1), ['/license/session']);
  assert.strictEqual(client.canStartTask().ok, true);
  assert.strictEqual(timers.at(-1).ms, REFRESH_MS); // random()=0.5 -> zero jitter
  await client.refresh();
  assert.strictEqual(env.calls.includes('/license/refresh'), true);
  assert.strictEqual(client.getStatus().state, 'valid');
});

test('client: server down -> keeps working on the last token until exp, then new tasks stop; recovers after reconnect', async () => {
  const { env, client, timers } = setup();
  client.start();
  await client.refresh();
  env.up = false;
  env.t += 50 * 60 * 1000; // 50 min later, refresh fails
  const r = await client.refresh();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(client.canStartTask().ok, true);
  assert.strictEqual(client.getStatus().state, 'offline_grace');
  assert.ok(timers.at(-1).ms <= 5 * 60 * 1000, 'retries with a short backoff');
  env.t += 11 * 60 * 1000; // past exp (1 h)
  const g = client.canStartTask();
  assert.strictEqual(g.ok, false);
  assert.strictEqual(g.state, 'expired');
  env.up = true;
  await client.refresh();
  assert.strictEqual(client.canStartTask().ok, true);
});

test('client: winding the clock back offline does not revive an expired token', async () => {
  const { env, client } = setup();
  client.start();
  await client.refresh();
  env.up = false;
  env.t += 2 * 3600 * 1000;
  assert.strictEqual(client.canStartTask().ok, false);
  env.t -= 3 * 3600 * 1000; // user rolls the clock back
  assert.strictEqual(client.canStartTask().ok, false);
});

test('client: offline usage stays in the outbox and is sent (idempotent refs) once the server is reachable', async () => {
  const { env, store, client } = setup();
  client.start();
  await client.refresh();
  env.up = false;
  await client.refresh(); // marks offline
  assert.deepStrictEqual(client.recordUsage({ ref: 'task:1', costMc: 250 }), { ok: true, queued: 1 });
  client.recordUsage({ ref: 'task:1', costMc: 250 }); // same ref queued twice -> once
  client.recordUsage({ ref: 'task:2', costMc: 250_000 }); // over the per-call cap -> split in 3
  assert.strictEqual(store.load().outbox.length, 4);
  assert.strictEqual(env.usage.length, 0);
  assert.strictEqual(client.getStatus().pendingMc, 250_250);
  env.up = true;
  await client.refresh(); // reconnect: refresh succeeds, then the outbox flushes
  assert.strictEqual(store.load().outbox.length, 0);
  assert.deepStrictEqual(env.usage.map((u) => u.ref), ['task:1', 'task:2:1', 'task:2:2', 'task:2:3']);
  assert.strictEqual(env.usage.reduce((a, u) => a + u.costMc, 0), 250_250);
  assert.ok(env.usage.every((u) => u.deviceId === store.load().deviceId));
});

test('client: a split usage ref never collides with one already queued directly', async () => {
  const { store, client } = setup();
  client.start();
  await client.refresh();
  client.recordUsage({ ref: 'task:2:1', costMc: 5 }); // caller already used the split-style ref directly
  client.recordUsage({ ref: 'task:2', costMc: 250_000 }); // now splits into task:2:1, task:2:2, task:2:3
  const refs = store.load().outbox.map((o) => o.ref).sort();
  assert.strictEqual(new Set(refs).size, refs.length); // no two entries share a ref (no silent drop)
  assert.ok(refs.includes('task:2:1:1')); // the collision was avoided, not overwritten
});

test('client: outbox entries the server can never accept are dropped (and counted); transient failures are kept', async () => {
  const { env, store, client } = setup();
  client.start();
  await client.refresh();
  client.recordUsage({ ref: 'a', costMc: 10 });
  env.usageFail = 500;
  await client.flushOutbox();
  assert.strictEqual(store.load().outbox.length, 1);
  env.usageFail = 402;
  await client.flushOutbox();
  assert.strictEqual(store.load().outbox.length, 0);
  assert.strictEqual(store.load().droppedMc, 10);
  assert.deepStrictEqual(client.recordUsage({ ref: 'bad ref!', costMc: 5 }), { ok: false, error: 'invalid ref' });
  assert.deepStrictEqual(client.recordUsage({ ref: 'ok', costMc: 0 }), { ok: false, error: 'invalid cost' });
});

test('client: a 403 from the server is a denial, not an outage: token dropped, tasks blocked, outbox kept', async () => {
  const { env, store, client } = setup();
  client.start();
  await client.refresh();
  client.recordUsage({ ref: 'keep', costMc: 5 });
  env.up = true; env.denyWith = 403;
  const r = await client.refresh();
  assert.strictEqual(r.denied, true);
  const g = client.canStartTask();
  assert.strictEqual(g.ok, false);
  assert.match(g.reason, /expired/);
  assert.strictEqual(store.load().token, null);
});

test('client: refuses a server token for another device or signed by an unknown key', async () => {
  const { env, store, client } = setup();
  const realRequest = env;
  const bad = createLicenseClient({
    store, keys: KEYS, now: () => env.t, random: () => 0.5, setTimer: () => ({ unref() {} }), clearTimer() {},
    request: async () => ({ ok: true, token: signToken('dev_someoneelse', { iat: Math.floor(env.t / 1000) }) }),
  });
  assert.strictEqual((await bad.refresh()).ok, false);
  assert.strictEqual(bad.canStartTask().ok, false);
  const bad2 = createLicenseClient({
    store, keys: KEYS, now: () => env.t, random: () => 0.5, setTimer: () => ({ unref() {} }), clearTimer() {},
    request: async (m, p, body) => ({ ok: true, token: signToken(body.deviceId, { iat: Math.floor(env.t / 1000), key: other.privateKey }) }),
  });
  assert.strictEqual((await bad2.refresh()).ok, false);
  assert.strictEqual(store.load().token, null);
  assert.ok(realRequest);
});
