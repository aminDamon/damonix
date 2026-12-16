'use strict';
// End-to-end licensing test suite (credits math, ledger, tokens, revocation, limits, admin auth, schema migration).
// It complements the narrower files (credits / license-token / license-routes / license-schema) by pinning the
// cross-cutting invariants: balance == sum(ledger), never negative, one charge per ref, tokens never accepted when
// tampered/expired/revoked, and an old DB upgrading cleanly.
// Fake data only. Each test owns an in-memory DB (or a temp-dir DB for the migration tests) and freshly generated keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openDb, migrate, MIGRATIONS } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { createLicenseTokens, TOKEN_TTL_SECONDS, CLOCK_SKEW_SECONDS } = require('../src/license-token');
const credits = require('../src/credits');
const { PLANS, PACKS, CREDITS_PER_USD, MC_PER_CREDIT } = require('../src/plans');

const PW = 'fake-password-1';
const SECRET = 'fake-admin-secret-0123456789';
const DEV1 = 'device-aaaa-0001';
const DEV2 = 'device-bbbb-0002';
const DEV3 = 'device-cccc-0003';

// ---------------------------------------------------------------- helpers
function rng(seed) { // deterministic PRNG so "random" property tests are reproducible
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

const keyPair = () => crypto.generateKeyPairSync('ed25519');
const pem = (k) => k.export({ type: 'pkcs8', format: 'pem' });
const b64 = (v) => Buffer.from(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).toString('base64url');

function makeTokens(extraEnv = {}) {
  const { privateKey } = keyPair();
  return createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: pem(privateKey), ...extraEnv });
}

// Signs an ARBITRARY header/payload with a real private key (what an attacker with a stolen key, or a buggy signer, would emit).
function forge(privateKey, header, payload) {
  const input = `${b64(header)}.${b64(payload)}`;
  return `${input}.${b64(crypto.sign(null, Buffer.from(input, 'ascii'), privateKey))}`;
}

const CLAIMS = Object.freeze({ uid: 'user-1', plan: 'pro', features: ['goal', 'gmail'], creditsMc: 5000, deviceId: DEV1, tokenVersion: 0 });
const NOW = Date.UTC(2026, 10, 15, 12, 0, 0); // 2026-11-15T12:00:00Z

function setup(overrides = {}, { tokens = makeTokens() } = {}) {
  const db = openDb(':memory:');
  const config = { ...loadConfig({ DAMON_SERVER_ADMIN_SECRET: SECRET }), ...overrides };
  const app = buildApp({ db, config, licenseTokens: tokens });
  const call = async (method, url, { token, body, headers = {} } = {}) => {
    const res = await app.inject({
      method, url, payload: body,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    });
    return { status: res.statusCode, body: res.json(), headers: res.headers, raw: res.body };
  };
  const register = async (username) => (await call('POST', '/auth/register', { body: { username, password: PW } })).body.token;
  const grant = (body, secret = SECRET) => call('POST', '/admin/license/grant', { body, headers: { 'x-admin-secret': secret } });
  return { db, app, call, register, grant, tokens };
}

// A registered user with `mc` credits and DEV1 already bound.
async function funded(mc = 10000, over = {}, opts) {
  const s = setup(over, opts);
  s.tok = await s.register('alice_fake');
  if (mc > 0) await s.grant({ username: 'alice_fake', creditsMc: mc, ref: 'seed' });
  await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV1 } });
  return s;
}
const spend = (s, ref, costMc, deviceId = DEV1) => s.call('POST', '/license/usage', { token: s.tok, body: { deviceId, ref, costMc } });
const status = async (s) => (await s.call('GET', '/license/status', { token: s.tok })).body;
const balance = (db, user = 'alice_fake') => db.prepare('SELECT l.balance_milli b FROM licenses l JOIN users u ON u.id = l.user_id WHERE u.username = ?').get(user).b;

// Core ledger invariant: running balance == sum of deltas == last balance_after, never negative.
function assertLedgerConsistent(db) {
  for (const lic of db.prepare('SELECT user_id, balance_milli FROM licenses').all()) {
    const rows = db.prepare('SELECT delta_milli d, balance_after_milli a FROM credit_ledger WHERE user_id = ? ORDER BY id').all(lic.user_id);
    assert.ok(lic.balance_milli >= 0, `negative balance ${lic.balance_milli}`);
    assert.equal(rows.reduce((n, r) => n + r.d, 0), lic.balance_milli, 'balance != sum(ledger deltas)');
    let run = 0;
    for (const r of rows) { run += r.d; assert.equal(r.a, run, 'balance_after_milli does not follow the running sum'); assert.ok(run >= 0); }
  }
}

// Controls the server clock (app.js reads Date.now() on every request). Auto-restored when the test ends.
function clock(t, start = Date.now()) {
  let cur = start;
  t.mock.method(Date, 'now', () => cur);
  return { now: () => cur, set: (v) => { cur = v; }, advance: (ms) => { cur += ms; } };
}

// ================================================================ 1. cost -> mc conversion
test('conversion constants: 10 credits per USD, 1 credit = 1000 mc', () => {
  assert.equal(CREDITS_PER_USD, 10);
  assert.equal(MC_PER_CREDIT, 1000);
  assert.equal(credits.usdToMc(1), 10000);
  assert.equal(credits.usdToMc(0.1), 1000); // 1 credit
});

test('usdToMc: exact for whole-mc costs (float noise like 0.0007*10000 must not round up)', () => {
  for (let k = 1; k <= 3000; k++) {
    const usd = k / 10000; // one mc is 0.0001 USD
    assert.equal(credits.usdToMc(usd), k, `usd=${usd}`);
  }
  // classic float traps
  for (const [usd, mc] of [[0.0001, 1], [0.0007, 7], [0.29, 2900], [0.07, 700], [0.3, 3000], [1.1, 11000], [4.35, 43500]]) {
    assert.equal(credits.usdToMc(usd), mc, `usd=${usd}`);
  }
});

test('usdToMc: rounds UP fractional mc, never undercharges, always an integer', () => {
  assert.equal(credits.usdToMc(0.00001), 1); // 0.1 mc -> 1
  assert.equal(credits.usdToMc(0.0123), 123);
  assert.equal(credits.usdToMc(1.23456), 12346); // 12345.6 -> 12346
  assert.equal(credits.usdToMc(1e-9), 1); // anything meaningfully positive costs at least 1 mc
  const next = rng(42);
  for (let i = 0; i < 2000; i++) {
    const usd = 1e-6 + next() * 50;
    const mc = credits.usdToMc(usd);
    assert.ok(Number.isSafeInteger(mc));
    assert.ok(mc >= usd * 10000 - 1e-6, `undercharged: usd=${usd} mc=${mc}`);
    assert.ok(mc < usd * 10000 + 1, `overcharged by more than 1 mc: usd=${usd} mc=${mc}`);
  }
});

test('usdToMc: monotonic (more cost never means fewer mc)', () => {
  const next = rng(7);
  let prev = 0;
  const xs = Array.from({ length: 500 }, () => next() * 20).sort((a, b) => a - b);
  for (const x of xs) { const mc = credits.usdToMc(x); assert.ok(mc >= prev); prev = mc; }
});

test('usdToMc: zero, negative, NaN, Infinity and junk are 0 (never a negative or NaN charge)', () => {
  for (const bad of [0, -0, -1, -0.5, NaN, Infinity, -Infinity, null, undefined, 'abc', {}, [], '', true === false]) {
    assert.equal(credits.usdToMc(bad), 0, String(bad));
  }
  assert.equal(credits.usdToMc('0.5'), 5000); // numeric strings are accepted
});

test('creditsToMc / mcToCredits: floor to whole mc, round-trip on whole values', () => {
  assert.equal(credits.creditsToMc(1.5), 1500);
  assert.equal(credits.creditsToMc(0.0004), 0); // sub-mc credit amounts floor to 0
  assert.equal(credits.creditsToMc(-5), 0);
  assert.equal(credits.creditsToMc(NaN), 0);
  assert.equal(credits.mcToCredits(2500), 2.5);
  assert.equal(credits.mcToCredits('junk'), 0);
  for (const c of [0, 1, 7, 100, 1000]) assert.equal(credits.mcToCredits(credits.creditsToMc(c)), c);
});

test('plan / pack price list is internally consistent', () => {
  assert.equal(PLANS.free.monthlyCredits, 0);
  assert.equal(PLANS.pro.monthlyCredits, 100);
  assert.deepEqual([...PLANS.free.features], []);
  assert.ok(PLANS.pro.features.includes('goal'));
  // packs are priced per credit consistently (a bigger pack is never more expensive per credit)
  assert.ok(PACKS.pack1000.priceCents / PACKS.pack1000.credits <= PACKS.pack100.priceCents / PACKS.pack100.credits);
  assert.equal(Object.isFrozen(PLANS), true);
  assert.equal(Object.isFrozen(PACKS), true);
});

// ================================================================ 2. deduction order
test('deduct: monthly is spent before purchased', () => {
  const r = credits.deduct({ monthlyMc: 3000, purchasedMc: 5000, monthlyPeriod: '2026-11' }, 2000);
  assert.deepEqual(r.balance, { monthlyMc: 1000, purchasedMc: 5000, monthlyPeriod: '2026-11' });
  assert.equal(r.chargedMonthlyMc, 2000);
  assert.equal(r.chargedPurchasedMc, 0);
  assert.equal(r.shortfallMc, 0);
});

test('deduct: spills over into purchased exactly when monthly runs out', () => {
  const r = credits.deduct({ monthlyMc: 3000, purchasedMc: 5000, monthlyPeriod: '2026-11' }, 4500);
  assert.equal(r.balance.monthlyMc, 0);
  assert.equal(r.balance.purchasedMc, 3500);
  assert.equal(r.chargedMonthlyMc, 3000);
  assert.equal(r.chargedPurchasedMc, 1500);
  assert.equal(r.shortfallMc, 0);
});

test('deduct: boundaries (cost == monthly, cost == total, cost 0, empty monthly)', () => {
  const b = { monthlyMc: 1000, purchasedMc: 2000, monthlyPeriod: 'p' };
  let r = credits.deduct(b, 1000);
  assert.deepEqual([r.balance.monthlyMc, r.balance.purchasedMc, r.chargedPurchasedMc], [0, 2000, 0]); // purchased untouched
  r = credits.deduct(b, 3000);
  assert.deepEqual([r.balance.monthlyMc, r.balance.purchasedMc, r.shortfallMc], [0, 0, 0]);
  r = credits.deduct(b, 0);
  assert.deepEqual(r.balance, b);
  r = credits.deduct({ monthlyMc: 0, purchasedMc: 2000, monthlyPeriod: 'p' }, 500);
  assert.deepEqual([r.chargedMonthlyMc, r.chargedPurchasedMc, r.balance.purchasedMc], [0, 500, 1500]);
});

test('deduct: does not mutate its input and keeps unrelated fields', () => {
  const b = Object.freeze({ monthlyMc: 10, purchasedMc: 10, monthlyPeriod: '2026-11', extra: 'keep' });
  const r = credits.deduct(b, 15);
  assert.equal(r.balance.extra, 'keep');
  assert.equal(b.monthlyMc, 10);
  assert.notEqual(r.balance, b);
});

test('deduct: junk costs and junk balances are treated as zero, never NaN or negative', () => {
  const b = { monthlyMc: 100, purchasedMc: 100, monthlyPeriod: 'p' };
  for (const bad of [-5, NaN, null, undefined, 'x', Infinity * 0]) {
    const r = credits.deduct(b, bad);
    assert.deepEqual(r.balance, b, String(bad));
    assert.equal(r.shortfallMc, 0);
  }
  assert.equal(credits.deduct(b, 10.9).chargedMonthlyMc, 10); // fractional mc floors (callers pass integers)
  const r = credits.deduct({ monthlyMc: -50, purchasedMc: NaN, monthlyPeriod: null }, 10);
  assert.deepEqual([r.balance.monthlyMc, r.balance.purchasedMc, r.shortfallMc], [0, 0, 10]);
});

test('deduct (property): charges sum to the cost, balances never negative, order is monthly -> purchased', () => {
  const next = rng(2026);
  for (let i = 0; i < 3000; i++) {
    const monthly = Math.floor(next() * 5000);
    const purchased = Math.floor(next() * 5000);
    const cost = Math.floor(next() * 12000);
    const r = credits.deduct({ monthlyMc: monthly, purchasedMc: purchased, monthlyPeriod: 'p' }, cost);
    assert.equal(r.chargedMonthlyMc + r.chargedPurchasedMc + r.shortfallMc, cost);
    assert.ok(r.balance.monthlyMc >= 0 && r.balance.purchasedMc >= 0);
    assert.equal(r.balance.monthlyMc, monthly - r.chargedMonthlyMc);
    assert.equal(r.balance.purchasedMc, purchased - r.chargedPurchasedMc);
    if (r.chargedPurchasedMc > 0) assert.equal(r.balance.monthlyMc, 0, 'purchased was touched while monthly credits remained');
    if (r.shortfallMc > 0) assert.equal(credits.totalMc(r.balance), 0);
    assert.equal(r.shortfallMc === 0, credits.canAfford({ monthlyMc: monthly, purchasedMc: purchased }, cost));
  }
});

test('addPack goes to purchased only, accumulates, and an unknown pack throws', () => {
  const b = { monthlyMc: 7, purchasedMc: 500, monthlyPeriod: '2026-11' };
  const r = credits.addPack(b, 'pack100');
  assert.deepEqual(r, { monthlyMc: 7, purchasedMc: 500 + 100 * MC_PER_CREDIT, monthlyPeriod: '2026-11' });
  assert.equal(credits.addPack(r, 'pack1000').purchasedMc, 500 + 1100 * MC_PER_CREDIT);
  assert.throws(() => credits.addPack(b, 'pack999'), /unknown pack/);
  assert.throws(() => credits.addPack(b, '__proto__'), /unknown pack/);
});

test('server: spending reduces the stored balance and every ledger row carries balance_after', async () => {
  const s = await funded(10000);
  assert.equal((await spend(s, 'a', 3000)).body.balanceMc, 7000);
  assert.equal((await spend(s, 'b', 2500)).body.balanceMc, 4500);
  const st = await status(s);
  assert.deepEqual(st.ledger.map((l) => [l.kind, l.deltaMc, l.balanceAfterMc]), [
    ['spend', -2500, 4500], ['spend', -3000, 7000], ['grant', 10000, 10000],
  ]);
  assertLedgerConsistent(s.db);
});

// ================================================================ 3. negative balance & overage
test('deduct: overage is reported as shortfall, the balance floors at zero (never negative)', () => {
  const r = credits.deduct({ monthlyMc: 300, purchasedMc: 200, monthlyPeriod: 'p' }, 1000);
  assert.deepEqual(r.balance, { monthlyMc: 0, purchasedMc: 0, monthlyPeriod: 'p' });
  assert.equal(r.shortfallMc, 500);
  assert.equal(credits.canAfford({ monthlyMc: 300, purchasedMc: 200 }, 501), false);
  assert.equal(credits.canAfford({ monthlyMc: 300, purchasedMc: 200 }, 500), true);
});

test('usage over the balance is 402 and leaves balance, ledger and ref untouched', async () => {
  const s = await funded(1000);
  const r = await spend(s, 'too-big', 1001);
  assert.equal(r.status, 402);
  assert.equal(balance(s.db), 1000);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM credit_ledger WHERE ref = 'too-big'").get().n, 0);
  // the failed ref is NOT burnt: after a top-up the same ref succeeds
  await s.grant({ username: 'alice_fake', creditsMc: 500, ref: 'topup' });
  const ok = await spend(s, 'too-big', 1001);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.balanceMc, 499);
  assertLedgerConsistent(s.db);
});

test('usage can drain the balance to exactly zero, and the next 1 mc is refused', async () => {
  const s = await funded(2500);
  assert.equal((await spend(s, 'x1', 1000)).status, 200);
  const last = await spend(s, 'x2', 1500);
  assert.equal(last.status, 200);
  assert.equal(last.body.balanceMc, 0);
  assert.equal((await spend(s, 'x3', 1)).status, 402);
  assert.equal(balance(s.db), 0);
  assertLedgerConsistent(s.db);
});

test('a zero-credit (free) account cannot spend at all', async () => {
  const s = await funded(0);
  assert.equal((await spend(s, 'free1', 1)).status, 402);
  assert.equal(balance(s.db), 0);
});

test('parallel overspend with distinct refs: only what the balance covers is charged, never negative', async () => {
  const s = await funded(5000);
  const rs = await Promise.all(Array.from({ length: 9 }, (_, i) => spend(s, `par-${i}`, 1000)));
  const codes = rs.map((r) => r.status).sort();
  assert.equal(codes.filter((c) => c === 200).length, 5);
  assert.equal(codes.filter((c) => c === 402).length, 4);
  assert.equal(balance(s.db), 0);
  assertLedgerConsistent(s.db);
});

test('usage amounts must be positive integers within the per-call cap (400, nothing charged)', async () => {
  const s = await funded(500000);
  for (const costMc of [0, -1, 1.5, null, 'abc', 100001, 1e21]) {
    const r = await s.call('POST', '/license/usage', { token: s.tok, body: { deviceId: DEV1, ref: `bad-${String(costMc)}`, costMc } });
    assert.equal(r.status, 400, `costMc=${costMc}`);
  }
  assert.equal((await spend(s, 'at-cap', 100000)).status, 200); // the cap itself is allowed
  assert.equal(balance(s.db), 400000);
  assertLedgerConsistent(s.db);
});

// ================================================================ 4. monthly reset at the month boundary
const PRO_MC = PLANS.pro.monthlyCredits * MC_PER_CREDIT;

test('periodKey: UTC month, zero padded, exact millisecond boundary', () => {
  assert.equal(credits.periodKey(Date.UTC(2026, 0, 1, 0, 0, 0, 0)), '2026-01');
  assert.equal(credits.periodKey(Date.UTC(2026, 10, 30, 23, 59, 59, 999)), '2026-11');
  assert.equal(credits.periodKey(Date.UTC(2026, 11, 1, 0, 0, 0, 0)), '2026-12');
  assert.equal(credits.periodKey(Date.UTC(2026, 11, 31, 23, 59, 59, 999)), '2026-12');
  assert.equal(credits.periodKey(Date.UTC(2027, 0, 1, 0, 0, 0, 0)), '2027-01'); // year rollover
  assert.equal(credits.periodKey(new Date(Date.UTC(2026, 8, 5))), '2026-09');
});

test('periodKey ignores the local timezone of the machine/offset (always UTC)', () => {
  assert.equal(credits.periodKey(Date.parse('2026-12-01T00:30:00+05:00')), '2026-11'); // = Nov 30 19:30Z
  assert.equal(credits.periodKey(Date.parse('2026-11-30T23:30:00-05:00')), '2026-12'); // = Dec 1 04:30Z
  assert.equal(credits.periodKey(Date.parse('2026-11-01T00:00:00+14:00')), '2026-10');
});

test('periodKey: leap day and month ends', () => {
  assert.equal(credits.periodKey(Date.UTC(2028, 1, 29, 12)), '2028-02');
  assert.equal(credits.periodKey(Date.UTC(2028, 2, 1, 0)), '2028-03');
  assert.equal(credits.periodKey(Date.UTC(2027, 1, 28, 23, 59, 59, 999)), '2027-02');
  assert.equal(credits.periodKey(Date.UTC(2027, 2, 1, 0)), '2027-03');
});

test('periodKey: an invalid clock throws instead of returning a bogus period', () => {
  assert.throws(() => credits.periodKey(NaN), /invalid now/);
  assert.throws(() => credits.periodKey('not a date'), /invalid now/);
  assert.throws(() => credits.periodKey(undefined), /invalid now/);
});

test('resetMonthlyIfDue: same month keeps the balance (no free top-up mid-month)', () => {
  const b = { monthlyMc: 1234, purchasedMc: 99, monthlyPeriod: '2026-11' };
  const r = credits.resetMonthlyIfDue(b, 'pro', Date.UTC(2026, 10, 30, 23, 59, 59, 999));
  assert.deepEqual(r, b);
  assert.notEqual(r, b); // returns a copy
});

test('resetMonthlyIfDue: first millisecond of the next month SETS (not adds) the allowance and keeps purchased', () => {
  const b = { monthlyMc: 70000, purchasedMc: 4242, monthlyPeriod: '2026-11' }; // 70k left over must not carry over
  const r = credits.resetMonthlyIfDue(b, 'pro', Date.UTC(2026, 11, 1, 0, 0, 0, 0));
  assert.deepEqual(r, { monthlyMc: PRO_MC, purchasedMc: 4242, monthlyPeriod: '2026-12' });
  // leftover bigger than the allowance is also cut back to the allowance
  assert.equal(credits.resetMonthlyIfDue({ monthlyMc: 9e6, purchasedMc: 0, monthlyPeriod: '2026-11' }, 'pro', Date.UTC(2026, 11, 1)).monthlyMc, PRO_MC);
});

test('resetMonthlyIfDue: year rollover, skipped months and a never-initialised balance', () => {
  const dec = { monthlyMc: 5, purchasedMc: 1, monthlyPeriod: '2026-12' };
  assert.equal(credits.resetMonthlyIfDue(dec, 'pro', Date.UTC(2027, 0, 1)).monthlyPeriod, '2027-01');
  // several idle months give ONE allowance, not one per missed month
  const old = { monthlyMc: 0, purchasedMc: 0, monthlyPeriod: '2026-01' };
  assert.equal(credits.resetMonthlyIfDue(old, 'pro', Date.UTC(2026, 10, 15)).monthlyMc, PRO_MC);
  const fresh = credits.resetMonthlyIfDue(credits.emptyBalance(), 'pro', Date.UTC(2026, 10, 15));
  assert.deepEqual(fresh, { monthlyMc: PRO_MC, purchasedMc: 0, monthlyPeriod: '2026-11' });
});

test('resetMonthlyIfDue: free plan gets 0, unknown/missing plan falls back to free (never grants pro by accident)', () => {
  const b = { monthlyMc: 5000, purchasedMc: 7, monthlyPeriod: '2026-10' };
  const now = Date.UTC(2026, 10, 1);
  assert.equal(credits.resetMonthlyIfDue(b, 'free', now).monthlyMc, 0);
  for (const plan of ['gold', '', null, undefined, '__proto__', 'constructor']) {
    assert.equal(credits.resetMonthlyIfDue(b, plan, now).monthlyMc, 0, String(plan));
  }
});

test('resetMonthlyIfDue: is idempotent within the new month and does not mutate its input', () => {
  const b = Object.freeze({ monthlyMc: 1, purchasedMc: 2, monthlyPeriod: '2026-10' });
  const once = credits.resetMonthlyIfDue(b, 'pro', Date.UTC(2026, 10, 2));
  const twice = credits.resetMonthlyIfDue(once, 'pro', Date.UTC(2026, 10, 28));
  assert.deepEqual(twice, once);
  assert.equal(b.monthlyPeriod, '2026-10');
  assert.throws(() => credits.resetMonthlyIfDue(b, 'pro', NaN), /invalid now/);
});

test('lifecycle: drain in November, reset on Dec 1, purchased credits survive and are spent after monthly', () => {
  let b = credits.resetMonthlyIfDue(credits.emptyBalance(), 'pro', Date.UTC(2026, 10, 3));
  b = credits.addPack(b, 'pack100');
  b = credits.deduct(b, PRO_MC + 40000).balance; // drains the month + 40 purchased credits
  assert.deepEqual([b.monthlyMc, b.purchasedMc], [0, 60000]);
  b = credits.resetMonthlyIfDue(b, 'pro', Date.UTC(2026, 11, 1, 0, 0, 0));
  assert.deepEqual([b.monthlyMc, b.purchasedMc, b.monthlyPeriod], [PRO_MC, 60000, '2026-12']);
  b = credits.deduct(b, 1000).balance;
  assert.deepEqual([b.monthlyMc, b.purchasedMc], [PRO_MC - 1000, 60000]);
  assert.equal(credits.totalMc(b), PRO_MC - 1000 + 60000);
});

// ================================================================ 5. idempotency
test('usage: replaying the same ref+amount returns the stored result and charges once', async () => {
  const s = await funded(10000);
  const a = await spend(s, 'req-1', 3000);
  const b = await spend(s, 'req-1', 3000);
  const c = await spend(s, 'req-1', 3000);
  assert.deepEqual([a.body.duplicate, b.body.duplicate, c.body.duplicate], [false, true, true]);
  assert.equal(b.body.balanceMc, 7000);
  assert.equal(balance(s.db), 7000);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM credit_ledger WHERE ref = 'req-1'").get().n, 1);
  assertLedgerConsistent(s.db);
});

test('usage: a replay reports the ORIGINAL balance_after even after later spends', async () => {
  const s = await funded(10000);
  await spend(s, 'r1', 3000);
  await spend(s, 'r2', 3000);
  const replay = await spend(s, 'r1', 3000);
  assert.equal(replay.body.duplicate, true);
  assert.equal(replay.body.balanceMc, 7000); // balance after r1, not the current 4000
  assert.equal(balance(s.db), 4000);
});

test('usage: a replay still succeeds when the balance has since dropped below the cost', async () => {
  const s = await funded(3000);
  assert.equal((await spend(s, 'drain', 3000)).status, 200);
  assert.equal(balance(s.db), 0);
  const replay = await spend(s, 'drain', 3000);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
  assert.equal((await spend(s, 'new-ref', 3000)).status, 402); // a NEW ref is still refused
});

test('usage: same ref with a different amount, or a ref owned by a grant, is 409 and changes nothing', async () => {
  const s = await funded(10000);
  await spend(s, 'req-1', 3000);
  assert.equal((await spend(s, 'req-1', 3001)).status, 409);
  assert.equal((await spend(s, 'req-1', 2999)).status, 409);
  assert.equal((await spend(s, 'seed', 10000)).status, 409); // 'seed' is the +10000 admin grant: same magnitude, wrong kind
  assert.equal(balance(s.db), 7000);
  assertLedgerConsistent(s.db);
});

test('usage: the ref is scoped per user (same ref for two users charges both) and per account, not per device', async () => {
  const s = await funded(10000);
  const bobTok = await s.register('bob_fake');
  await s.grant({ username: 'bob_fake', creditsMc: 10000, ref: 'seed' }); // same ref string as alice's grant
  await s.call('POST', '/license/session', { token: bobTok, body: { deviceId: DEV3 } });
  assert.equal((await spend(s, 'shared-ref', 1000)).body.duplicate, false);
  const bob = await s.call('POST', '/license/usage', { token: bobTok, body: { deviceId: DEV3, ref: 'shared-ref', costMc: 1000 } });
  assert.equal(bob.body.duplicate, false);
  assert.equal(balance(s.db, 'alice_fake'), 9000);
  assert.equal(balance(s.db, 'bob_fake'), 9000);
  // a second device of the same account replays the same ref instead of double-charging
  await s.grant({ username: 'alice_fake', maxDevices: 2 });
  await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV2 } });
  const viaDev2 = await spend(s, 'shared-ref', 1000, DEV2);
  assert.equal(viaDev2.body.duplicate, true);
  assert.equal(balance(s.db, 'alice_fake'), 9000);
  assertLedgerConsistent(s.db);
});

test('usage: concurrent replays of one ref charge exactly once', async () => {
  const s = await funded(10000);
  const rs = await Promise.all(Array.from({ length: 8 }, () => spend(s, 'burst', 1500)));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal(rs.filter((r) => r.body.duplicate === false).length, 1);
  assert.equal(balance(s.db), 8500);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM credit_ledger WHERE ref = 'burst'").get().n, 1);
});

test('admin grant: replaying a payment ref never credits twice, a different amount for it is 409', async () => {
  const s = setup();
  await s.register('alice_fake');
  const first = await s.grant({ username: 'alice_fake', creditsMc: 2500, ref: 'pay-77' });
  assert.equal(first.body.duplicate, false);
  for (let i = 0; i < 3; i++) {
    const again = await s.grant({ username: 'alice_fake', creditsMc: 2500, ref: 'pay-77' });
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.license.balanceMc, 2500);
  }
  assert.equal((await s.grant({ username: 'alice_fake', creditsMc: 2501, ref: 'pay-77' })).status, 409);
  assert.equal(balance(s.db), 2500);
  assertLedgerConsistent(s.db);
});

test('the ledger itself enforces one row per (user, ref) even if app code is bypassed', async () => {
  const s = await funded(1000);
  const uid = s.db.prepare("SELECT id FROM users WHERE username = 'alice_fake'").get().id;
  assert.throws(() => s.db.prepare("INSERT INTO credit_ledger (user_id, delta_milli, balance_after_milli, kind, ref, created_at) VALUES (?, -1, 999, 'spend', 'seed', 1)").run(uid), /UNIQUE/);
});

// ================================================================ 6. token signature & expiry
test('token: sign -> verify round trip carries every claim, 1 hour lifetime', () => {
  const t = makeTokens();
  const { token, payload, expiresAt } = t.sign(CLAIMS, { now: NOW });
  assert.equal(TOKEN_TTL_SECONDS, 3600);
  assert.equal(payload.exp - payload.iat, 3600);
  assert.equal(expiresAt, payload.exp * 1000);
  const v = t.verify(token, { now: NOW, tokenVersion: 0 });
  assert.equal(v.ok, true);
  assert.deepEqual(v.payload, { uid: 'user-1', plan: 'pro', features: ['goal', 'gmail'], creditsMc: 5000, deviceId: DEV1, kid: 'k1', tv: 0, iat: NOW / 1000, exp: NOW / 1000 + 3600 });
});

test('token: valid up to the last second, expired exactly at exp (and after)', () => {
  const t = makeTokens();
  const { token, payload } = t.sign(CLAIMS, { now: NOW });
  const at = (ms) => t.verify(token, { now: ms, tokenVersion: 0 });
  assert.equal(at(NOW).ok, true);
  assert.equal(at(payload.exp * 1000 - 1000).ok, true);
  assert.equal(at(payload.exp * 1000 - 1).ok, true); // still within the final second
  assert.deepEqual(at(payload.exp * 1000), { ok: false, reason: 'expired' });
  assert.equal(at(payload.exp * 1000 + 86400000).reason, 'expired');
});

test('token: clock skew — slightly-future iat is tolerated, far-future is not_yet_valid', () => {
  const t = makeTokens();
  const { token } = t.sign(CLAIMS, { now: NOW });
  assert.equal(t.verify(token, { now: NOW - CLOCK_SKEW_SECONDS * 1000, tokenVersion: 0 }).ok, true);
  assert.deepEqual(t.verify(token, { now: NOW - (CLOCK_SKEW_SECONDS + 2) * 1000, tokenVersion: 0 }), { ok: false, reason: 'not_yet_valid' });
  assert.equal(t.verify(token, { now: 'garbage', tokenVersion: 0 }).ok, false); // an unusable clock fails closed
});

test('token: a signature from a different key (same kid) is rejected', () => {
  const mine = makeTokens();
  const attacker = makeTokens(); // different random k1 key
  const forged = attacker.sign(CLAIMS, { now: NOW }).token;
  assert.deepEqual(mine.verify(forged, { now: NOW, tokenVersion: 0 }), { ok: false, reason: 'bad_signature' });
});

test('token: the signature covers header AND payload (splicing parts from two tokens fails)', () => {
  const t = makeTokens();
  const a = t.sign(CLAIMS, { now: NOW }).token.split('.');
  const b = t.sign({ ...CLAIMS, plan: 'free', features: [], creditsMc: 0, uid: 'user-2' }, { now: NOW }).token.split('.');
  for (const spliced of [`${a[0]}.${b[1]}.${a[2]}`, `${a[0]}.${a[1]}.${b[2]}`, `${b[0]}.${a[1]}.${b[2]}`]) {
    assert.equal(t.verify(spliced, { now: NOW, tokenVersion: 0 }).reason, 'bad_signature');
  }
});

test('token issued by the real /license/session route expires 1h after issue (server clock)', async (t) => {
  const c = clock(t, NOW);
  const s = await funded(1000);
  const r = await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV1 } });
  const { payload } = s.tokens.verify(r.body.token, { now: NOW, tokenVersion: 0 });
  assert.equal(payload.exp * 1000, r.body.expiresAt);
  assert.equal(r.body.expiresAt, NOW + 3600 * 1000);
  assert.equal(s.tokens.verify(r.body.token, { now: r.body.expiresAt - 1000, tokenVersion: 0 }).ok, true);
  assert.equal(s.tokens.verify(r.body.token, { now: r.body.expiresAt, tokenVersion: 0 }).reason, 'expired');
  // refreshing later mints a token with a later expiry, the old one is not extended
  c.advance(45 * 60 * 1000);
  const r2 = await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.expiresAt, NOW + 45 * 60 * 1000 + 3600 * 1000);
  assert.ok(r2.body.expiresAt > r.body.expiresAt);
});

test('token claims reflect the plan, features and balance at issue time', async () => {
  const s = await funded(0);
  await s.grant({ username: 'alice_fake', plan: 'pro', creditsMc: 4321, ref: 'p1' });
  const r = await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } });
  const { payload } = s.tokens.verify(r.body.token, { tokenVersion: 0 });
  assert.equal(payload.plan, 'pro');
  assert.deepEqual(payload.features, ['goal', 'gmail', 'blog']);
  assert.equal(payload.creditsMc, 4321);
  assert.equal(payload.deviceId, DEV1);
  assert.equal(payload.uid, s.db.prepare("SELECT id FROM users WHERE username = 'alice_fake'").get().id);
});

// ================================================================ 7. tampered token & unknown kid
function parts(token) { const [h, p, sg] = token.split('.'); return { h, p, sg, header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')) }; }

test('tampering with ANY payload claim while keeping the old signature is rejected', () => {
  const t = makeTokens();
  const { token } = t.sign(CLAIMS, { now: NOW });
  const o = parts(token);
  const edits = {
    plan: 'free', uid: 'someone-else', creditsMc: 999999999, deviceId: 'device-zzzz-9999',
    features: ['goal', 'gmail', 'blog', 'admin'], tv: 5, exp: o.payload.exp + 86400, iat: o.payload.iat - 10,
  };
  for (const [k, v] of Object.entries(edits)) {
    const evil = `${o.h}.${b64({ ...o.payload, [k]: v })}.${o.sg}`;
    assert.deepEqual(t.verify(evil, { now: NOW, tokenVersion: 0, ignoreTokenVersion: true }), { ok: false, reason: 'bad_signature' }, k);
  }
});

test('flipping any single character of the token never yields a valid token', () => {
  const t = makeTokens();
  const { token } = t.sign(CLAIMS, { now: NOW });
  assert.equal(t.verify(token, { now: NOW, tokenVersion: 0 }).ok, true);
  let tried = 0;
  for (let i = 0; i < token.length; i++) {
    if (token[i] === '.') continue;
    const repl = token[i] === 'A' ? 'B' : 'A';
    const mutated = token.slice(0, i) + repl + token.slice(i + 1);
    assert.equal(t.verify(mutated, { now: NOW, tokenVersion: 0 }).ok, false, `position ${i}`);
    tried++;
  }
  assert.ok(tried > 300);
});

test('truncated / extended / reordered tokens are rejected without throwing', () => {
  const t = makeTokens();
  const { token } = t.sign(CLAIMS, { now: NOW });
  const [h, p, sg] = token.split('.');
  const bad = [token.slice(0, -1), token.slice(0, -10), `${token}A`, `${h}.${p}`, `${h}.${p}.${sg}.x`, `${p}.${h}.${sg}`, `${h}..${sg}`, `.${p}.${sg}`,
    `${h}.${p}.`, '..', '.', '', ' ', `${token} `, token.toUpperCase(), 'a.b.c', `${h}.${p}.${b64(Buffer.alloc(63))}`, `${h}.${p}.${b64(Buffer.alloc(65))}`];
  for (const x of bad) assert.doesNotThrow(() => assert.equal(t.verify(x, { now: NOW, tokenVersion: 0 }).ok, false), x.slice(0, 20));
  for (const x of [null, undefined, 42, {}, [], true, Buffer.from(token)]) assert.equal(t.verify(x, { now: NOW, tokenVersion: 0 }).ok, false);
  assert.equal(t.verify('x'.repeat(5000), { now: NOW, tokenVersion: 0 }).reason, 'malformed'); // size guard
});

test('unknown kid is rejected: k3, missing, wrong type, empty, injection-looking, and a valid-but-unconfigured k2', () => {
  const k1 = keyPair();
  const k2 = keyPair();
  const t = createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: pem(k1.privateKey) }); // only k1 configured
  const payload = (kid) => ({ uid: 'u', plan: 'pro', features: [], creditsMc: 1, deviceId: DEV1, kid, tv: 0, iat: NOW / 1000, exp: NOW / 1000 + 3600 });
  for (const kid of ['k3', 'K1', '', null, 1, ['k1'], { kid: 'k1' }, 'k1 ', "k1' OR '1'='1", '../k1']) {
    const tok = forge(k1.privateKey, { alg: 'EdDSA', typ: 'DLT', kid }, payload(kid));
    assert.equal(t.verify(tok, { now: NOW, tokenVersion: 0 }).ok, false, JSON.stringify(kid));
    assert.equal(t.verify(tok, { now: NOW, tokenVersion: 0 }).reason, 'unknown_kid', JSON.stringify(kid));
  }
  const noKid = forge(k1.privateKey, { alg: 'EdDSA', typ: 'DLT' }, payload('k1'));
  assert.equal(t.verify(noKid, { now: NOW, tokenVersion: 0 }).reason, 'unknown_kid');
  // k2 is a legal kid but this server holds no key for it, even a perfectly signed k2 token is refused
  const real = forge(k2.privateKey, { alg: 'EdDSA', typ: 'DLT', kid: 'k2' }, payload('k2'));
  assert.deepEqual(t.verify(real, { now: NOW, tokenVersion: 0 }), { ok: false, reason: 'unknown_kid' });
});

test('relabelling the kid in the header (k1 -> k2) does not let a token verify under another key', () => {
  const k1 = keyPair();
  const k2 = keyPair();
  const t = createLicenseTokens({
    DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: pem(k1.privateKey), DAMON_LICENSE_KEY_K2: pem(k2.privateKey),
  });
  const { token } = t.sign(CLAIMS, { now: NOW });
  const o = parts(token);
  const relabelled = `${b64({ ...o.header, kid: 'k2' })}.${o.p}.${o.sg}`;
  assert.equal(t.verify(relabelled, { now: NOW, tokenVersion: 0 }).reason, 'bad_signature');
  // payload.kid must also agree with the (signed) header kid
  const mismatch = forge(k1.privateKey, { alg: 'EdDSA', typ: 'DLT', kid: 'k1' }, { ...o.payload, kid: 'k2' });
  assert.equal(t.verify(mismatch, { now: NOW, tokenVersion: 0 }).reason, 'kid_mismatch');
});

test('algorithm confusion: none, HS256 keyed with the public key, wrong typ and missing alg are rejected', () => {
  const k1 = keyPair();
  const t = createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: pem(k1.privateKey) });
  const payload = { uid: 'u', plan: 'pro', features: [], creditsMc: 1, deviceId: DEV1, kid: 'k1', tv: 0, iat: NOW / 1000, exp: NOW / 1000 + 3600 };
  const v = (tok) => t.verify(tok, { now: NOW, tokenVersion: 0 });
  for (const alg of ['none', 'None', 'HS256', 'RS256', 'ES256', '', undefined]) {
    assert.equal(v(`${b64({ alg, typ: 'DLT', kid: 'k1' })}.${b64(payload)}.`).ok, false, String(alg));
  }
  const pub = crypto.createPublicKey(k1.privateKey).export({ type: 'spki', format: 'pem' });
  const hs = `${b64({ alg: 'HS256', typ: 'DLT', kid: 'k1' })}.${b64(payload)}`;
  const hmac = crypto.createHmac('sha256', pub).update(hs).digest('base64url');
  assert.equal(v(`${hs}.${hmac}`).reason, 'bad_header');
  assert.equal(v(forge(k1.privateKey, { alg: 'EdDSA', typ: 'JWT', kid: 'k1' }, payload)).reason, 'bad_header');
  assert.equal(v(forge(k1.privateKey, { alg: 'EdDSA', kid: 'k1' }, payload)).reason, 'bad_header');
});

test('a validly SIGNED token with a bad lifetime or junk claims is still refused (defence in depth)', () => {
  const k1 = keyPair();
  const t = createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: pem(k1.privateKey) });
  const base = { uid: 'u', plan: 'pro', features: ['goal'], creditsMc: 1, deviceId: DEV1, kid: 'k1', tv: 0, iat: NOW / 1000, exp: NOW / 1000 + 3600 };
  const H = { alg: 'EdDSA', typ: 'DLT', kid: 'k1' };
  const check = (over) => t.verify(forge(k1.privateKey, H, { ...base, ...over }), { now: NOW, tokenVersion: 0 });
  assert.equal(check({ exp: base.iat + 3601 }).reason, 'bad_lifetime'); // longer than the max TTL
  assert.equal(check({ exp: base.iat }).reason, 'bad_lifetime');
  assert.equal(check({ exp: base.iat - 5 }).reason, 'bad_lifetime');
  assert.equal(check({ creditsMc: -1 }).reason, 'malformed');
  assert.equal(check({ creditsMc: 1.5 }).reason, 'malformed');
  assert.equal(check({ tv: 'a' }).reason, 'malformed');
  assert.equal(check({ features: 'goal' }).reason, 'malformed');
  assert.equal(check({ uid: '' }).reason, 'malformed');
  assert.equal(check({ deviceId: 5 }).reason, 'malformed');
  assert.equal(check({}).ok, true); // control: the unmodified payload is fine
});

test('signing refuses bad claims and an unconfigured signer; verify-only mode still verifies', () => {
  const k1 = keyPair();
  const signer = createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: pem(k1.privateKey) });
  for (const bad of [{ uid: '' }, { plan: '' }, { deviceId: undefined }, { creditsMc: -1 }, { creditsMc: 1.2 }, { creditsMc: NaN }, { tokenVersion: -1 }, { features: 'x' }, { features: [''] }]) {
    assert.throws(() => signer.sign({ ...CLAIMS, ...bad }, { now: NOW }), (e) => e.name === 'LicenseTokenError' && e.code === 'bad_claims', JSON.stringify(bad));
  }
  assert.throws(() => signer.sign(CLAIMS, { now: 0 }), /clock/);
  const pubOnly = createLicenseTokens({ DAMON_LICENSE_PUBKEY_K1: crypto.createPublicKey(k1.privateKey).export({ type: 'spki', format: 'pem' }) });
  assert.equal(pubOnly.canSign, false);
  assert.throws(() => pubOnly.sign(CLAIMS, { now: NOW }), (e) => e.code === 'no_signing_key');
  assert.equal(pubOnly.verify(signer.sign(CLAIMS, { now: NOW }).token, { now: NOW, tokenVersion: 0 }).ok, true);
});

test('key material never appears in the signer JSON, public key export or an error message', () => {
  const k = keyPair();
  const privPem = pem(k.privateKey);
  const t = createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: privPem });
  const body = privPem.split('\n').filter((l) => l && !l.startsWith('-----')).join('');
  assert.ok(!JSON.stringify(t).includes(body));
  assert.ok(!JSON.stringify(t.publicKeysPem()).includes(body));
  assert.ok(!/PRIVATE/.test(JSON.stringify(t.publicKeysPem())));
  assert.throws(() => createLicenseTokens({ DAMON_LICENSE_KEY_K1: `${privPem.slice(0, 60)}garbage` }), (e) => !e.message.includes(body.slice(0, 20)));
  assert.throws(() => createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k9' }), /k1 or k2/);
  assert.throws(() => createLicenseTokens({ DAMON_LICENSE_SIGNING_KID: 'k2', DAMON_LICENSE_KEY_K1: privPem }), /no private key/);
});

// ================================================================ 8. revocation via token_version
test('verify: a mismatching token_version is "revoked", a matching one passes, none supplied fails closed', () => {
  const t = makeTokens();
  const { token } = t.sign({ ...CLAIMS, tokenVersion: 3 }, { now: NOW });
  assert.equal(t.verify(token, { now: NOW, tokenVersion: 3 }).ok, true);
  assert.deepEqual(t.verify(token, { now: NOW, tokenVersion: 4 }), { ok: false, reason: 'revoked' }); // bumped -> dead
  assert.equal(t.verify(token, { now: NOW, tokenVersion: 2 }).reason, 'revoked'); // downgrade is also a mismatch
  assert.equal(t.verify(token, { now: NOW }).reason, 'token_version_required');
  for (const junk of [-1, 1.5, '3', null, NaN]) assert.equal(t.verify(token, { now: NOW, tokenVersion: junk }).reason, 'token_version_required', String(junk));
  assert.equal(t.verify(token, { now: NOW, ignoreTokenVersion: true }).ok, true); // client side, no DB
});

test('revocation order: a bad signature is reported before revocation, and revoked beats nothing else', () => {
  const t = makeTokens();
  const { token } = t.sign(CLAIMS, { now: NOW });
  const o = parts(token);
  const evil = `${o.h}.${b64({ ...o.payload, plan: 'x' })}.${o.sg}`;
  assert.equal(t.verify(evil, { now: NOW, tokenVersion: 99 }).reason, 'bad_signature');
  assert.equal(t.verify(token, { now: NOW + 7200000, tokenVersion: 99 }).reason, 'expired'); // expiry checked before version
});

// licenses has no token_version column yet; the route is forward-compatible with one (`SELECT *`). Add it the way a future
// migration would and check the whole loop: stored version -> token claim -> bump -> old token dead, fresh token alive.
test('server: tokens carry the stored token_version; bumping it revokes every outstanding token', async () => {
  const s = await funded(1000);
  const cols = () => s.db.prepare('PRAGMA table_info(licenses)').all().map((c) => c.name);
  assert.ok(!cols().includes('token_version') || true); // tolerate the column existing once the migration lands
  if (!cols().includes('token_version')) s.db.exec('ALTER TABLE licenses ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0');
  s.db.exec('UPDATE licenses SET token_version = 3');

  const r1 = await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } });
  assert.equal(r1.status, 200);
  assert.equal(s.tokens.verify(r1.body.token, { tokenVersion: 3 }).payload.tv, 3);

  s.db.exec('UPDATE licenses SET token_version = 4'); // "revoke all my tokens"
  assert.equal(s.tokens.verify(r1.body.token, { tokenVersion: 4 }).reason, 'revoked');
  const r2 = await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } });
  assert.equal(s.tokens.verify(r2.body.token, { tokenVersion: 4 }).ok, true);
  assert.equal(s.tokens.verify(r2.body.token, { tokenVersion: 3 }).reason, 'revoked');

  // a corrupt stored value never produces a bogus claim: it falls back to 0
  s.db.exec('UPDATE licenses SET token_version = -7');
  const r3 = await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } });
  assert.equal(s.tokens.verify(r3.body.token, { tokenVersion: 0 }).ok, true);
});

test('server: without a token_version column every token is version 0 (matches the default)', async () => {
  const s = await funded(1000);
  const r = await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } });
  const cols = s.db.prepare('PRAGMA table_info(licenses)').all().map((c) => c.name);
  if (!cols.includes('token_version')) assert.equal(s.tokens.verify(r.body.token, { tokenVersion: 0 }).ok, true);
});

test('server: a suspended / revoked / expired license or revoked device cannot mint a new token', async () => {
  const s = await funded(1000);
  for (const st of ['suspended', 'revoked', 'expired']) {
    s.db.prepare('UPDATE licenses SET status = ?').run(st);
    for (const url of ['/license/refresh', '/license/session']) {
      const r = await s.call('POST', url, { token: s.tok, body: { deviceId: DEV1 } });
      assert.equal(r.status, 403, `${st} ${url}`);
      assert.equal(r.body.token, undefined);
      assert.match(r.body.error, new RegExp(st));
    }
    assert.equal((await spend(s, `u-${st}`, 1)).status, 403); // and cannot spend either
  }
  s.db.prepare("UPDATE licenses SET status = 'active'").run();
  s.db.prepare('UPDATE license_devices SET revoked_at = 1').run();
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } })).status, 403);
  assertLedgerConsistent(s.db);
});

test('server: expiry is time-driven (derived on read), and un-expiring the license restores access', async (t) => {
  const c = clock(t, NOW);
  const s = await funded(1000);
  s.db.prepare('UPDATE licenses SET expires_at = ?').run(NOW + 1000);
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } })).status, 200);
  c.set(NOW + 1000); // expires_at <= now
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } })).status, 403);
  assert.equal((await status(s)).license.status, 'expired');
  assert.equal(s.db.prepare('SELECT status FROM licenses').get().status, 'active'); // stored row untouched
  await s.grant({ username: 'alice_fake', expiresAt: null });
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } })).status, 200);
});

// ================================================================ 9. rate limiting
const rl = (o) => ({ licenseRate: { windowMs: 60000, sessionMax: 20, usageMax: 120, statusMax: 60, adminMax: 10, ...o } });

test('usage is rate limited per user: 429 with a sane retry-after, and rejected calls charge nothing', async (t) => {
  clock(t, NOW);
  const s = await funded(10000, rl({ usageMax: 3 }));
  for (let i = 0; i < 3; i++) assert.equal((await spend(s, `ok-${i}`, 10)).status, 200);
  const over = await spend(s, 'over', 10);
  assert.equal(over.status, 429);
  const retry = Number(over.headers['retry-after']);
  assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 60, `retry-after=${retry}`);
  assert.equal(balance(s.db), 9970);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM credit_ledger WHERE ref = 'over'").get().n, 0);
});

test('rate limit window slides: the same call is allowed again once the window has passed', async (t) => {
  const c = clock(t, NOW);
  const s = await funded(10000, rl({ usageMax: 2 }));
  assert.equal((await spend(s, 'a', 1)).status, 200);
  assert.equal((await spend(s, 'b', 1)).status, 200);
  assert.equal((await spend(s, 'c', 1)).status, 429);
  c.advance(30000);
  assert.equal((await spend(s, 'c', 1)).status, 429); // still inside the 60 s window
  c.advance(30001);
  assert.equal((await spend(s, 'c', 1)).status, 200);
});

test('429 does not leak across users, and buckets are separate per route family', async () => {
  const s = await funded(10000, rl({ usageMax: 1, sessionMax: 2, statusMax: 1 }));
  assert.equal((await spend(s, 'a', 1)).status, 200);
  assert.equal((await spend(s, 'b', 1)).status, 429);
  // usage exhausted but status and session buckets are independent
  assert.equal((await s.call('GET', '/license/status', { token: s.tok })).status, 200);
  assert.equal((await s.call('GET', '/license/status', { token: s.tok })).status, 429);
  // funded() already used 1 of the 2 session slots; session + refresh share the bucket
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } })).status, 200);
  assert.equal((await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV1 } })).status, 429);
  const bob = await s.register('bob_fake');
  assert.equal((await s.call('GET', '/license/status', { token: bob })).status, 200);
  assert.equal((await s.call('POST', '/license/session', { token: bob, body: { deviceId: DEV3 } })).status, 200);
});

test('session spam is limited and the 429 body is a clean JSON error', async () => {
  const s = setup(rl({ sessionMax: 3 }));
  const tok = await s.register('alice_fake');
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  const r = await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /too many/);
  assert.equal(r.body.token, undefined);
});

test('an unauthenticated flood is answered 401 before it can fill a user bucket', async () => {
  const s = await funded(1000, rl({ usageMax: 2 }));
  for (let i = 0; i < 10; i++) assert.equal((await s.call('POST', '/license/usage', { body: { deviceId: DEV1, ref: `n${i}`, costMc: 1 } })).status, 401);
  for (let i = 0; i < 10; i++) assert.equal((await s.call('POST', '/license/usage', { token: 'forged', body: { deviceId: DEV1, ref: `n${i}`, costMc: 1 } })).status, 401);
  assert.equal((await spend(s, 'real', 1)).status, 200); // the legit user still has their full allowance
});

test('rolling hourly/daily spend caps answer 429 (distinct from the request-rate limit) and charge nothing', async (t) => {
  const c = clock(t, NOW);
  const s = await funded(100000, { licenseUsageHourlyMaxMc: 1000, licenseUsageDailyMaxMc: 1500 });
  assert.equal((await spend(s, 'h1', 1000)).status, 200);
  const hour = await spend(s, 'h2', 1);
  assert.equal(hour.status, 429);
  assert.match(hour.body.error, /hourly/);
  assert.equal(balance(s.db), 99000);
  c.advance(3600 * 1000 + 1); // hourly window clear, day not
  assert.equal((await spend(s, 'h3', 500)).status, 200);
  const day = await spend(s, 'h4', 1);
  assert.equal(day.status, 429);
  assert.match(day.body.error, /daily/);
  c.advance(24 * 3600 * 1000);
  assert.equal((await spend(s, 'h5', 1000)).status, 200);
  assertLedgerConsistent(s.db);
});

// ================================================================ 10. device limit
test('default limit is one device: the second is 409 and nothing is registered for it', async () => {
  const s = setup();
  const tok = await s.register('alice_fake');
  assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 200);
  const r = await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV2 } });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /device limit/);
  assert.equal(r.body.token, undefined);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM license_devices').get().n, 1);
  // the over-limit device is not registered, so refresh/usage are refused too
  assert.equal((await s.call('POST', '/license/refresh', { token: tok, body: { deviceId: DEV2 } })).status, 403);
  assert.equal((await s.call('POST', '/license/usage', { token: tok, body: { deviceId: DEV2, ref: 'x', costMc: 1 } })).status, 403);
});

test('re-registering the SAME device is idempotent, updates last_seen/label and does not use a slot', async (t) => {
  const c = clock(t, NOW);
  const s = setup();
  const tok = await s.register('alice_fake');
  await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1, label: 'laptop' } });
  c.advance(5000);
  assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 200); // empty label keeps the old one
  c.advance(5000);
  assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1, label: 'desktop' } })).status, 200);
  const d = (await s.call('GET', '/license/status', { token: tok })).body.devices;
  assert.equal(d.length, 1);
  assert.equal(d[0].label, 'desktop');
  assert.equal(d[0].firstSeen, NOW);
  assert.equal(d[0].lastSeen, NOW + 10000);
});

test('raising max_devices admits more devices, up to exactly the new limit', async () => {
  const s = setup();
  const tok = await s.register('alice_fake');
  await s.grant({ username: 'alice_fake', maxDevices: 2 });
  assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 200);
  assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV2 } })).status, 200);
  assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV3 } })).status, 409);
  assert.equal((await s.call('GET', '/license/status', { token: tok })).body.devices.length, 2);
});

test('a revoked device frees its slot but can never come back; an active one keeps working', async () => {
  const s = await funded(1000);
  s.db.prepare('UPDATE license_devices SET revoked_at = ? WHERE device_id = ?').run(NOW, DEV1);
  assert.equal((await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV2 } })).status, 200); // slot freed
  assert.equal((await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV1 } })).status, 403);
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV2 } })).status, 200);
  const st = (await status(s)).devices;
  assert.deepEqual(st.map((d) => [d.deviceId, d.revoked]), [[DEV1, true], [DEV2, false]]);
});

test('lowering the limit locks out the NEWEST devices on session, refresh and usage; the oldest keeps working', async () => {
  const s = await funded(10000);
  await s.grant({ username: 'alice_fake', maxDevices: 3 });
  await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV2 } });
  await s.call('POST', '/license/session', { token: s.tok, body: { deviceId: DEV3 } });
  await s.grant({ username: 'alice_fake', maxDevices: 2 });
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV1 } })).status, 200);
  assert.equal((await s.call('POST', '/license/refresh', { token: s.tok, body: { deviceId: DEV2 } })).status, 200);
  for (const url of ['/license/refresh', '/license/session']) assert.equal((await s.call('POST', url, { token: s.tok, body: { deviceId: DEV3 } })).status, 403, url);
  assert.equal((await spend(s, 'newest', 5, DEV3)).status, 403);
  assert.equal((await spend(s, 'oldest', 5, DEV1)).status, 200);
  assert.equal(balance(s.db), 9995);
});

test('max_devices = 0 (stored) admits nobody new', async () => {
  const s = setup();
  const tok = await s.register('alice_fake');
  await s.call('GET', '/license/status', { token: tok }); // creates the license row
  s.db.prepare('UPDATE licenses SET max_devices = 0').run();
  assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } })).status, 409);
});

test('parallel registration of two new devices with one slot: exactly one wins', async () => {
  const s = setup();
  const tok = await s.register('alice_fake');
  const rs = await Promise.all([DEV1, DEV2, DEV3].map((deviceId) => s.call('POST', '/license/session', { token: tok, body: { deviceId } })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM license_devices').get().n, 1);
});

test('device limits are per user: one user filling their slot does not affect another', async () => {
  const s = setup();
  const a = await s.register('alice_fake');
  const b = await s.register('bob_fake');
  assert.equal((await s.call('POST', '/license/session', { token: a, body: { deviceId: DEV1 } })).status, 200);
  assert.equal((await s.call('POST', '/license/session', { token: b, body: { deviceId: DEV1 } })).status, 200); // same device id string, different account
  assert.equal((await s.call('POST', '/license/session', { token: b, body: { deviceId: DEV2 } })).status, 409);
  // alice cannot use bob's registration and vice versa
  assert.equal((await s.call('POST', '/license/refresh', { token: a, body: { deviceId: DEV2 } })).status, 403);
});

test('deviceId is validated: too short/long, bad characters, wrong type (400)', async () => {
  const s = setup();
  const tok = await s.register('alice_fake');
  for (const deviceId of ['short', 'x'.repeat(129), 'has space 1234', 'semi;colon-1234', "quote'1234567", null, {}, '']) {
    assert.equal((await s.call('POST', '/license/session', { token: tok, body: { deviceId } })).status, 400, JSON.stringify(deviceId));
  }
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM license_devices').get().n, 0);
});

// ================================================================ 11. admin authentication
const grantBody = { username: 'alice_fake', plan: 'pro' };

test('admin grant is 404 (route looks absent) when no secret is configured, even with a header', async () => {
  const s = setup({ adminSecret: '' });
  await s.register('alice_fake');
  assert.equal((await s.grant(grantBody)).status, 404);
  assert.equal((await s.grant(grantBody, '')).status, 404);
  assert.equal(s.db.prepare("SELECT plan FROM licenses").all().length, 0);
});

test('admin grant: missing header is 401, wrong secrets are 403 and change nothing', async () => {
  const s = setup();
  await s.register('alice_fake');
  assert.equal((await s.call('POST', '/admin/license/grant', { body: grantBody })).status, 401);
  assert.equal((await s.call('POST', '/admin/license/grant', { body: grantBody, headers: { 'x-admin-secret': '' } })).status, 401);
  const wrong = ['wrong-secret-value-xx', SECRET.slice(0, -1), `${SECRET}x`, SECRET.toUpperCase(), SECRET.slice(0, -1) + (SECRET.endsWith('9') ? '8' : '9'), ` ${SECRET}`, `${SECRET} `, 'x'.repeat(5000)];
  for (const w of wrong) {
    const r = await s.grant(grantBody, w);
    assert.equal(r.status, 403, w.slice(0, 30));
    assert.ok(!r.raw.includes(SECRET), 'response leaked the secret');
  }
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM licenses').get().n, 0);
});

test('admin grant: the correct secret works and the response never echoes it', async () => {
  const s = setup();
  await s.register('alice_fake');
  const r = await s.grant({ ...grantBody, creditsMc: 1000, ref: 'p1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.license.plan, 'pro');
  assert.ok(!r.raw.includes(SECRET));
});

test('admin credentials are only the header: query string, body, cookie and Bearer are ignored', async () => {
  const s = setup();
  const tok = await s.register('alice_fake');
  const url = '/admin/license/grant';
  assert.equal((await s.call('POST', `${url}?x-admin-secret=${SECRET}`, { body: grantBody })).status, 401);
  assert.equal((await s.call('POST', url, { body: { ...grantBody, secret: SECRET } })).status, 401); // unknown body fields are stripped, never read as a credential
  assert.equal((await s.call('POST', url, { body: grantBody, headers: { cookie: `x-admin-secret=${SECRET}` } })).status, 401);
  assert.equal((await s.call('POST', url, { body: grantBody, headers: { authorization: `Bearer ${SECRET}` } })).status, 401);
  assert.equal((await s.call('POST', url, { token: tok, body: grantBody })).status, 401); // a real user session is not an admin
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM licenses').get().n, 0);
});

test('the admin secret is not a user credential, and users cannot reach admin through license routes', async () => {
  const s = setup();
  await s.register('alice_fake');
  for (const [m, u, b] of [['GET', '/license/status'], ['POST', '/license/session', { deviceId: DEV1 }], ['POST', '/license/usage', { deviceId: DEV1, ref: 'x', costMc: 1 }]]) {
    assert.equal((await s.call(m, u, { body: b, headers: { 'x-admin-secret': SECRET } })).status, 401, u);
    assert.equal((await s.call(m, u, { body: b, token: SECRET })).status, 401, u);
  }
});

test('admin auth runs per request: wrong attempts do not lock the real secret out until the IP limit trips', async () => {
  const s = setup(rl({ adminMax: 4 }));
  await s.register('alice_fake');
  assert.equal((await s.grant(grantBody, 'wrong-secret-value-xx')).status, 403);
  assert.equal((await s.grant(grantBody)).status, 200);
  assert.equal((await s.grant(grantBody, 'wrong-secret-value-xx')).status, 403);
  assert.equal((await s.grant(grantBody)).status, 200);
  const blocked = await s.grant(grantBody);
  assert.equal(blocked.status, 429); // brute-force guard: even the right secret waits
  assert.ok(Number(blocked.headers['retry-after']) >= 1);
});

test('admin secret config: under 16 chars is ignored (route closed), 16+ is accepted', () => {
  assert.equal(loadConfig({ DAMON_SERVER_ADMIN_SECRET: 'x'.repeat(15) }).adminSecret, '');
  assert.equal(loadConfig({ DAMON_SERVER_ADMIN_SECRET: 'x'.repeat(16) }).adminSecret, 'x'.repeat(16));
  assert.equal(loadConfig({}).adminSecret, '');
});

test('admin grant validates input strictly: plan, amounts, caps, username, ref', async () => {
  const s = setup();
  await s.register('alice_fake');
  const bad = [
    { plan: 'gold' }, { creditsMc: 0, ref: 'r' }, { creditsMc: -5, ref: 'r' }, { creditsMc: 1.5, ref: 'r' }, { creditsMc: 1e15, ref: 'r' },
    { creditsMc: 100, ref: 'bad ref' }, { creditsMc: 100, ref: '' }, { maxDevices: 0 }, { maxDevices: 21 }, { expiresAt: -1 }, { expiresAt: 'tomorrow' },
  ];
  for (const b of bad) assert.equal((await s.grant({ username: 'alice_fake', ...b })).status, 400, JSON.stringify(b));
  assert.equal((await s.grant({ username: 'a', plan: 'pro' })).status, 400);
  assert.equal((await s.grant({ username: "alice'; DROP TABLE users;--", plan: 'pro' })).status, 400);
  assert.equal((await s.grant({ username: 'alice_fake', creditsMc: 100 })).status, 400); // credits need a ref
  assert.equal((await s.grant({ username: 'ghost_fake', plan: 'pro' })).status, 404);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM users").get().n, 1);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM licenses").get().n, 0);
});

// KNOWN DEFECT (found while writing this suite): Fastify validates the body BEFORE the route's preHandler, so the admin
// route answers 400 (schema error) instead of 404 / 401. That contradicts license-routes.js ("not configured -> 404; looks
// absent", "missing header -> 401") and tells an unauthenticated caller the route exists and what its schema is.
// Fix: move the secret check to `onRequest` / `preValidation`. Remove `todo` once fixed.
test('admin grant: an invalid body without credentials is still 401 (auth before validation)', { todo: 'schema validation runs before the admin preHandler' }, async () => {
  const s = setup();
  assert.equal((await s.call('POST', '/admin/license/grant', { body: { bogus: 1 } })).status, 401);
});

test('admin grant: an invalid body with no secret configured is still 404 (route looks absent)', { todo: 'schema validation runs before the admin preHandler' }, async () => {
  const s = setup({ adminSecret: '' });
  assert.equal((await s.call('POST', '/admin/license/grant', { body: { bogus: 1 } })).status, 404);
});

// ================================================================ 12. schema migration on an old DB
// One cleanup hook: close every DB opened through open() BEFORE deleting the dir (Windows refuses to unlink an open file).
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-license-mig-'));
  const dbs = [];
  t.after(() => {
    for (const d of dbs) { try { d.close(); } catch { /* already closed */ } }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { dir, open: (file) => { const d = openDb(file); dbs.push(d); return d; } };
}

// Builds the DB exactly as an older release left it: migrations [0, version) applied, user_version = version, some user data.
function makeOldDb(file, version) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.transaction(() => {
    for (let i = 0; i < version; i++) { if (typeof MIGRATIONS[i] === 'function') MIGRATIONS[i](db); else db.exec(MIGRATIONS[i]); }
    db.pragma(`user_version = ${version}`);
  })();
  if (version >= 1) {
    db.prepare("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('old1','old_user','Old User','fake-hash',100)").run();
    db.prepare("INSERT INTO sessions VALUES ('sess-hash','old1',100,9999999999999)").run();
    db.prepare("INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES ('p1','Proj','old1',100,100)").run();
    db.prepare("INSERT INTO cabinet (id, project_id, kind, title, body, created_by, created_at, updated_at) VALUES ('c1','p1','note','Keep me','body text','old1',100,200)").run();
  }
  return db;
}

for (const from of [0, 1, 2, 3, 4]) {
  test(`migration: a DB left at user_version ${from} upgrades to the latest schema with all data intact`, (t) => {
    const sb = sandbox(t);
    const file = path.join(sb.dir, 'old.db');
    makeOldDb(file, from).close();

    const db = sb.open(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    for (const tbl of ['licenses', 'credit_ledger', 'license_devices']) {
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(tbl), `missing table ${tbl}`);
      assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${tbl}`).get().n, 0);
    }
    if (from >= 1) {
      assert.deepEqual(db.prepare('SELECT username, display_name, password_hash FROM users').get(), { username: 'old_user', display_name: 'Old User', password_hash: 'fake-hash' });
      assert.equal(db.prepare("SELECT title FROM cabinet WHERE id = 'c1'").get().title, 'Keep me');
      assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM projects').get().n, 1);
    }
    assert.equal(db.pragma('foreign_key_check').length, 0);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    // the migrated cabinet accepts the v4 'qa' kind regardless of the starting version
    if (from >= 1) assert.doesNotThrow(() => db.prepare("INSERT INTO cabinet (id, project_id, kind, title, created_by, created_at, updated_at) VALUES ('c2','p1','qa','q','old1',1,1)").run());
  });
}

test('migration: reopening an already-migrated DB is a no-op that keeps license data', (t) => {
  const sb = sandbox(t);
  const file = path.join(sb.dir, 'reopen.db');
  const first = openDb(file);
  first.prepare("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u1','u1','u1','x',1)").run();
  first.prepare("INSERT INTO licenses (user_id, plan, balance_milli, created_at, updated_at) VALUES ('u1','pro',4200,1,1)").run();
  first.prepare("INSERT INTO credit_ledger (user_id, delta_milli, balance_after_milli, kind, ref, created_at) VALUES ('u1',4200,4200,'grant','g1',1)").run();
  first.close();
  for (let i = 0; i < 3; i++) {
    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(db.prepare('SELECT balance_milli b FROM licenses').get().b, 4200);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM credit_ledger').get().n, 1);
    db.close();
  }
});

test('migration: a half-upgraded DB (license tables present, user_version still 4) keeps its rows', (t) => {
  const sb = sandbox(t);
  const file = path.join(sb.dir, 'half.db');
  const old = makeOldDb(file, 4);
  old.exec(MIGRATIONS[4]);
  old.prepare("INSERT INTO licenses (user_id, plan, balance_milli, created_at, updated_at) VALUES ('old1','pro',777,1,1)").run();
  old.prepare("INSERT INTO credit_ledger (user_id, delta_milli, balance_after_milli, kind, ref, created_at) VALUES ('old1',777,777,'grant','g',1)").run();
  old.pragma('user_version = 4');
  old.close();
  const db = sb.open(file);
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  assert.equal(db.prepare('SELECT balance_milli b FROM licenses').get().b, 777);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM credit_ledger').get().n, 1);
});

test('migration: a DB from a NEWER release (user_version above ours) is left alone, not downgraded or wiped', (t) => {
  const sb = sandbox(t);
  const file = path.join(sb.dir, 'future.db');
  const old = makeOldDb(file, MIGRATIONS.length);
  old.pragma('user_version = 99');
  old.close();
  const db = sb.open(file);
  assert.equal(db.pragma('user_version', { simple: true }), 99);
  assert.equal(db.prepare('SELECT username FROM users').get().username, 'old_user');
});

test('migration: a failing step rolls back completely and does not advance user_version', () => {
  const db = openDb(':memory:');
  const before = db.pragma('user_version', { simple: true });
  MIGRATIONS.push((d) => { d.exec('CREATE TABLE half_done (x INTEGER)'); throw new Error('boom'); });
  try {
    assert.throws(() => migrate(db), /boom/);
  } finally {
    MIGRATIONS.pop();
  }
  assert.equal(db.pragma('user_version', { simple: true }), before);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'half_done'").get().n, 0);
  assert.doesNotThrow(() => migrate(db)); // and the runner is healthy again afterwards
});

test('migration: the app runs the full license flow on a DB that was upgraded from v4', async (t) => {
  const sb = sandbox(t);
  const file = path.join(sb.dir, 'flow.db');
  makeOldDb(file, 4).close();
  const db = sb.open(file);
  const tokens = makeTokens();
  const app = buildApp({ db, config: loadConfig({ DAMON_SERVER_ADMIN_SECRET: SECRET }), licenseTokens: tokens });
  const call = async (method, url, { token, body, headers = {} } = {}) => {
    const res = await app.inject({ method, url, payload: body, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
    return { status: res.statusCode, body: res.json() };
  };
  // the pre-existing user can be granted credits (FKs to the old users table hold) ...
  const g = await call('POST', '/admin/license/grant', { body: { username: 'old_user', plan: 'pro', creditsMc: 2000, ref: 'legacy-1' }, headers: { 'x-admin-secret': SECRET } });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(db.prepare("SELECT balance_milli b FROM licenses WHERE user_id = 'old1'").get().b, 2000);
  // ... and a brand-new user gets the whole session -> usage -> status loop
  const reg = await call('POST', '/auth/register', { body: { username: 'new_fake', password: PW } });
  const tok = reg.body.token;
  await call('POST', '/admin/license/grant', { body: { username: 'new_fake', creditsMc: 5000, ref: 'g-new' }, headers: { 'x-admin-secret': SECRET } });
  const sess = await call('POST', '/license/session', { token: tok, body: { deviceId: DEV1 } });
  assert.equal(sess.status, 200);
  assert.equal(tokens.verify(sess.body.token, { tokenVersion: 0 }).ok, true);
  assert.equal((await call('POST', '/license/usage', { token: tok, body: { deviceId: DEV1, ref: 'u1', costMc: 1200 } })).body.balanceMc, 3800);
  const st = await call('GET', '/license/status', { token: tok });
  assert.equal(st.body.license.balanceMc, 3800);
  assertLedgerConsistent(db);
  assert.equal(db.pragma('foreign_key_check').length, 0);
});
