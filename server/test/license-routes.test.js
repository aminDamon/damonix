'use strict';
// License endpoints: /license/session, /license/refresh, /license/status, /license/usage, /admin/license/grant.
// Fake data only; each test has its own in-memory DB and a freshly generated Ed25519 key.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { createLicenseTokens } = require('../src/license-token');

const PW = 'fake-password-1';
const SECRET = 'fake-admin-secret-0123456789';
const DEV1 = 'device-aaaa-0001';
const DEV2 = 'device-bbbb-0002';

function makeTokens() {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  return createLicenseTokens({
    DAMON_LICENSE_SIGNING_KID: 'k1',
    DAMON_LICENSE_KEY_K1: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  });
}

function setup(overrides = {}, { tokens = makeTokens() } = {}) {
  const db = openDb(':memory:');
  const config = { ...loadConfig({ DAMON_SERVER_ADMIN_SECRET: SECRET }), ...overrides };
  const app = buildApp({ db, config, licenseTokens: tokens });
  const call = async (method, url, { token, body, headers = {} } = {}) => {
    const res = await app.inject({
      method, url, payload: body,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    });
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  };
  const register = async (username) => (await call('POST', '/auth/register', { body: { username, password: PW } })).body.token;
  const grant = (body, secret = SECRET) => call('POST', '/admin/license/grant', { body, headers: { 'x-admin-secret': secret } });
  return { db, app, call, register, grant, tokens };
}

// ---------- auth: 401 ----------
test('every user license route answers 401 without a session', async () => {
  const { call } = setup();
  for (const [m, u, b] of [
    ['POST', '/license/session', { deviceId: DEV1 }],
    ['POST', '/license/refresh', { deviceId: DEV1 }],
    ['GET', '/license/status'],
    ['POST', '/license/usage', { deviceId: DEV1, ref: 'r1', costMc: 5 }],
  ]) {
    assert.equal((await call(m, u, { body: b })).status, 401, `${m} ${u}`);
    assert.equal((await call(m, u, { body: b, token: 'nope' })).status, 401, `${m} ${u} bad token`);
  }
});

// ---------- session / refresh ----------
test('session issues a verifiable Ed25519 token and registers the device', async () => {
  const { call, register, tokens } = setup();
  const tok = await register('alice_fake');
  const r = await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1, label: 'laptop' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.license.plan, 'free');
  assert.equal(r.body.license.status, 'active');
  const v = tokens.verify(r.body.token, { tokenVersion: 0 });
  assert.equal(v.ok, true);
  assert.equal(v.payload.deviceId, DEV1);
  assert.equal(v.payload.plan, 'free');
  const st = await call('GET', '/license/status', { token: tok });
  assert.equal(st.body.devices.length, 1);
  assert.equal(st.body.devices[0].label, 'laptop');
});

test('session is idempotent for the same device and 409 for a second device over the limit', async () => {
  const { call, register } = setup();
  const tok = await register('alice_fake');
  assert.equal((await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 200);
  assert.equal((await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 200);
  const r = await call('POST', '/license/session', { token: tok, body: { deviceId: DEV2 } });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /device limit/);
});

test('session rejects a malformed or missing deviceId with 400', async () => {
  const { call, register } = setup();
  const tok = await register('alice_fake');
  assert.equal((await call('POST', '/license/session', { token: tok, body: { deviceId: 'x' } })).status, 400);
  assert.equal((await call('POST', '/license/session', { token: tok, body: {} })).status, 400);
});

test('session answers 413 for an oversized body', async () => {
  const { call, register } = setup();
  const tok = await register('alice_fake');
  const r = await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1, label: 'x'.repeat(5000) } });
  assert.equal(r.status, 413);
});

test('session is 503 when no signing key is configured', async () => {
  const { call, register } = setup({}, { tokens: createLicenseTokens({}) });
  const tok = await register('alice_fake');
  assert.equal((await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 503);
});

test('refresh needs a registered device (403) and then returns a fresh token', async () => {
  const { call, register, tokens } = setup();
  const tok = await register('alice_fake');
  assert.equal((await call('POST', '/license/refresh', { token: tok, body: { deviceId: DEV1 } })).status, 403);
  await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  const r = await call('POST', '/license/refresh', { token: tok, body: { deviceId: DEV1 } });
  assert.equal(r.status, 200);
  assert.equal(tokens.verify(r.body.token, { tokenVersion: 0 }).ok, true);
});

test('a revoked device gets 403 on session, refresh and usage', async () => {
  const { db, call, register, grant } = setup();
  const tok = await register('alice_fake');
  await grant({ username: 'alice_fake', creditsMc: 5000, ref: 'g1' });
  await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  db.prepare('UPDATE license_devices SET revoked_at = 1').run();
  assert.equal((await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 403);
  assert.equal((await call('POST', '/license/refresh', { token: tok, body: { deviceId: DEV1 } })).status, 403);
  assert.equal((await call('POST', '/license/usage', { token: tok, body: { deviceId: DEV1, ref: 'u1', costMc: 10 } })).status, 403);
});

test('suspended and time-expired licenses get 403; status reports the effective state', async () => {
  const { db, call, register } = setup();
  const tok = await register('alice_fake');
  await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  db.prepare("UPDATE licenses SET status = 'suspended'").run();
  assert.equal((await call('POST', '/license/refresh', { token: tok, body: { deviceId: DEV1 } })).status, 403);
  db.prepare("UPDATE licenses SET status = 'active', expires_at = 1").run();
  const r = await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /expired/);
  assert.equal((await call('GET', '/license/status', { token: tok })).body.license.status, 'expired');
});

// ---------- usage ----------
async function funded(credsMc = 10000, over = {}) {
  const s = setup(over);
  const tok = await s.register('alice_fake');
  await s.grant({ username: 'alice_fake', creditsMc: credsMc, ref: 'seed' });
  await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  return { ...s, tok };
}
const spend = (s, ref, costMc, deviceId = DEV1) => s.call('POST', '/license/usage', { token: s.tok, body: { deviceId, ref, costMc } });

test('usage deducts and is idempotent per ref (replay does not double charge)', async () => {
  const s = await funded(10000);
  const a = await spend(s, 'req-1', 3000);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.balanceMc, 7000);
  assert.equal(a.body.duplicate, false);
  const b = await spend(s, 'req-1', 3000);
  assert.equal(b.status, 200);
  assert.equal(b.body.duplicate, true);
  assert.equal(b.body.balanceMc, 7000);
  assert.equal((await s.call('GET', '/license/status', { token: s.tok })).body.license.balanceMc, 7000);
});

test('usage with an already used ref but another amount or kind is 409', async () => {
  const s = await funded(10000);
  await spend(s, 'req-1', 3000);
  assert.equal((await spend(s, 'req-1', 3001)).status, 409);
  assert.equal((await spend(s, 'seed', 10)).status, 409); // ref belongs to the admin grant
  assert.equal((await s.call('GET', '/license/status', { token: s.tok })).body.license.balanceMc, 7000);
});

test('usage cannot overdraw (402) and an unregistered device is 403', async () => {
  const s = await funded(1000);
  const r = await spend(s, 'big', 1001);
  assert.equal(r.status, 402);
  assert.equal((await s.call('GET', '/license/status', { token: s.tok })).body.license.balanceMc, 1000);
  assert.equal((await spend(s, 'other-dev', 10, DEV2)).status, 403);
});

test('usage enforces the per-call cap and integer amounts (400)', async () => {
  const s = await funded(10000, { licenseUsageMaxMc: 500 });
  assert.equal((await spend(s, 'a', 501)).status, 400);
  assert.equal((await spend(s, 'a', 0)).status, 400);
  assert.equal((await spend(s, 'a', -5)).status, 400);
  assert.equal((await spend(s, 'a', 1.5)).status, 400);
  assert.equal((await spend(s, 'bad ref!', 5)).status, 400);
  assert.equal((await spend(s, 'a', 500)).status, 200);
});

test('concurrent usage with one ref charges once', async () => {
  const s = await funded(10000);
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => spend(s, 'same', 2000)));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal((await s.call('GET', '/license/status', { token: s.tok })).body.license.balanceMc, 8000);
});

// ---------- rate limit: 429 ----------
test('license routes are rate limited per user (429 + retry-after)', async () => {
  const s = await funded(10000, { licenseRate: { windowMs: 60000, sessionMax: 2, usageMax: 3, statusMax: 2, adminMax: 3 } });
  for (let i = 0; i < 3; i++) assert.equal((await spend(s, `r${i}`, 1)).status, 200);
  const r = await spend(s, 'r-over', 1);
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers['retry-after']) >= 1);
  // another user is not affected
  const tok2 = await s.register('bob_fake');
  assert.equal((await s.call('GET', '/license/status', { token: tok2 })).status, 200);
});

// ---------- admin grant ----------
test('admin grant: 404 when no secret is configured, 401 without header, 403 with a wrong secret', async () => {
  const off = setup({ adminSecret: '' });
  assert.equal((await off.grant({ username: 'alice_fake', plan: 'pro' })).status, 404);
  const s = setup();
  await s.register('alice_fake');
  assert.equal((await s.call('POST', '/admin/license/grant', { body: { username: 'alice_fake', plan: 'pro' } })).status, 401);
  assert.equal((await s.grant({ username: 'alice_fake', plan: 'pro' }, 'wrong-secret-value-xx')).status, 403);
  // a normal session token is not an admin credential
  const tok = await s.register('bob_fake');
  assert.equal((await s.call('POST', '/admin/license/grant', { token: tok, body: { username: 'alice_fake', plan: 'pro' } })).status, 401);
});

test('admin grant sets pro, adds credits and is idempotent on ref', async () => {
  const s = setup();
  const tok = await s.register('alice_fake');
  const g = await s.grant({ username: 'alice_fake', plan: 'pro', creditsMc: 2500, ref: 'pay-1', maxDevices: 2 });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.license.plan, 'pro');
  assert.deepEqual(g.body.license.features, ['goal', 'gmail', 'blog']);
  assert.equal(g.body.license.balanceMc, 2500);
  assert.equal(g.body.license.maxDevices, 2);
  const again = await s.grant({ username: 'alice_fake', plan: 'pro', creditsMc: 2500, ref: 'pay-1' });
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.license.balanceMc, 2500);
  const st = await s.call('GET', '/license/status', { token: tok });
  assert.equal(st.body.ledger.length, 1);
  assert.equal(st.body.ledger[0].kind, 'grant');
  // pro token carries the features; second device now fits
  await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  const r2 = await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV2 } });
  assert.equal(r2.status, 200);
  assert.deepEqual(s.tokens.verify(r2.body.token, { tokenVersion: 0 }).payload.features, ['goal', 'gmail', 'blog']);
});

test('admin grant: same ref with another amount is 409, credits need a ref (400), unknown user is 404', async () => {
  const s = setup();
  await s.register('alice_fake');
  await s.grant({ username: 'alice_fake', creditsMc: 1000, ref: 'pay-1' });
  assert.equal((await s.grant({ username: 'alice_fake', creditsMc: 2000, ref: 'pay-1' })).status, 409);
  assert.equal((await s.grant({ username: 'alice_fake', creditsMc: 1000 })).status, 400);
  assert.equal((await s.grant({ username: 'nobody_fake', plan: 'pro' })).status, 404);
  assert.equal((await s.grant({ username: 'alice_fake', plan: 'gold' })).status, 400);
  assert.equal((await s.grant({ username: 'alice_fake', creditsMc: 1e15, ref: 'huge' })).status, 400);
});

test('admin grant is rate limited per IP (429), including wrong-secret attempts', async () => {
  const s = setup({ licenseRate: { windowMs: 60000, sessionMax: 20, usageMax: 120, statusMax: 60, adminMax: 3 } });
  for (let i = 0; i < 3; i++) assert.equal((await s.grant({ username: 'alice_fake', plan: 'pro' }, 'wrong-secret-value-xx')).status, 403);
  const r = await s.grant({ username: 'alice_fake', plan: 'pro' }, 'wrong-secret-value-xx');
  assert.equal(r.status, 429);
  assert.equal((await s.grant({ username: 'alice_fake', plan: 'pro' })).status, 429); // even the right secret waits
});

test('a short DAMON_SERVER_ADMIN_SECRET is ignored (route stays closed)', () => {
  assert.equal(loadConfig({ DAMON_SERVER_ADMIN_SECRET: 'short' }).adminSecret, '');
  assert.equal(loadConfig({ DAMON_SERVER_ADMIN_SECRET: SECRET }).adminSecret, SECRET);
});

// ---------- anti-circumvention hardening ----------
test('hourly usage cap rejects with 429 and replays of accepted refs still succeed', async () => {
  const s = await funded(100000, { licenseUsageHourlyMaxMc: 1000, licenseUsageDailyMaxMc: 5000 });
  assert.equal((await spend(s, 'h1', 600)).status, 200);
  assert.equal((await spend(s, 'h2', 401)).status, 429);
  assert.equal((await spend(s, 'h1', 600)).status, 200); // idempotent replay adds no spend
  assert.equal((await spend(s, 'h3', 400)).status, 200);
  assert.equal((await s.call('GET', '/license/status', { token: s.tok })).body.license.balanceMc, 100000 - 1000);
});

test('daily usage cap rejects with 429 even when the hourly window is clear', async () => {
  const s = await funded(100000, { licenseUsageHourlyMaxMc: 1000, licenseUsageDailyMaxMc: 1500 });
  // backdate rows so the hourly window is empty but the daily one is not
  assert.equal((await spend(s, 'd1', 1000)).status, 200);
  s.db.prepare('UPDATE credit_ledger SET created_at = created_at - ? WHERE ref = ?').run(2 * 3600 * 1000, 'd1');
  assert.equal((await spend(s, 'd2', 400)).status, 200);
  assert.equal((await spend(s, 'd3', 200)).status, 429);
});

test('usage from a device unseen for hours is flagged in the ledger meta (not rejected)', async () => {
  const s = await funded(10000);
  s.db.prepare('UPDATE license_devices SET last_seen = last_seen - ?').run(3 * 3600 * 1000);
  assert.equal((await spend(s, 'stale1', 10)).status, 200);
  const meta = JSON.parse(s.db.prepare("SELECT meta FROM credit_ledger WHERE ref = 'stale1'").get().meta);
  assert.deepEqual(meta.flags, ['stale_device']);
});

test('lowering max_devices cuts off the newest devices on refresh and usage', async () => {
  const s = await funded(10000);
  await s.grant({ username: 'alice_fake', maxDevices: 2 });
  assert.equal((await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV2 } })).status, 200);
  assert.equal((await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: 'device-cccc-0003' } })).status, 409);
  await s.grant({ username: 'alice_fake', maxDevices: 1 });
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } })).status, 200); // oldest stays
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV2 } })).status, 403);
  assert.equal((await spend(s, 'over-limit', 5, DEV2)).status, 403);
  assert.equal((await spend(s, 'in-limit', 5, DEV1)).status, 200);
});

test('usage cap config defaults are loaded from the environment', () => {
  const d = loadConfig({});
  assert.equal(d.licenseUsageHourlyMaxMc, 500000);
  assert.equal(d.licenseUsageDailyMaxMc, 3000000);
  assert.equal(loadConfig({ DAMON_SERVER_LICENSE_USAGE_HOURLY_MAX_MC: '7000' }).licenseUsageHourlyMaxMc, 7000);
});
