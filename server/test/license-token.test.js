'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createLicenseTokens, TOKEN_TTL_SECONDS } = require('../src/license-token');

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    pub: publicKey.export({ type: 'spki', format: 'pem' }),
    privObj: privateKey,
  };
}
const K1 = pair();
const K2 = pair();
const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);
const CLAIMS = { uid: 'u1', plan: 'pro', features: ['goal', 'gmail'], creditsMc: 5000, deviceId: 'dev-1', tokenVersion: 3 };

function mk(env) { return createLicenseTokens(env); }
const ENV_K1 = { DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: K1.priv };
const ENV_BOTH_ACTIVE_K2 = { DAMON_LICENSE_SIGNING_KID: 'k2', DAMON_LICENSE_KEY_K1: K1.priv, DAMON_LICENSE_KEY_K2: K2.priv };

function parts(t) { return t.split('.'); }
function enc(o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); }
function dec(s) { return JSON.parse(Buffer.from(s, 'base64url').toString()); }

test('sign/verify roundtrip with all payload fields and a 1h lifetime', () => {
  const t = mk(ENV_K1);
  const { token, payload } = t.sign(CLAIMS, { now: NOW });
  assert.deepEqual(Object.keys(payload).sort(), ['creditsMc', 'deviceId', 'exp', 'features', 'iat', 'kid', 'plan', 'tv', 'uid']);
  assert.equal(payload.exp - payload.iat, TOKEN_TTL_SECONDS);
  assert.equal(payload.kid, 'k1');
  const r = t.verify(token, { now: NOW + 1000, tokenVersion: 3 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.payload, payload);
});

test('expires exactly at exp; not valid far in the future', () => {
  const t = mk(ENV_K1);
  const { token } = t.sign(CLAIMS, { now: NOW });
  assert.equal(t.verify(token, { now: NOW + 3599 * 1000, tokenVersion: 3 }).ok, true);
  assert.equal(t.verify(token, { now: NOW + 3600 * 1000, tokenVersion: 3 }).reason, 'expired');
  assert.equal(t.verify(token, { now: NOW - 120 * 1000, tokenVersion: 3 }).reason, 'not_yet_valid');
  assert.equal(t.verify(token, { now: NOW - 10 * 1000, tokenVersion: 3 }).ok, true); // within skew
});

test('token_version: bump revokes immediately; missing version fails closed', () => {
  const t = mk(ENV_K1);
  const { token } = t.sign(CLAIMS, { now: NOW });
  assert.equal(t.verify(token, { now: NOW, tokenVersion: 4 }).reason, 'revoked');
  assert.equal(t.verify(token, { now: NOW, tokenVersion: 2 }).reason, 'revoked');
  assert.equal(t.verify(token, { now: NOW }).reason, 'token_version_required');
  assert.equal(t.verify(token, { now: NOW, tokenVersion: '3' }).reason, 'token_version_required');
  assert.equal(t.verify(token, { now: NOW, ignoreTokenVersion: true }).ok, true);
});

test('key rotation: old-kid token still verifies after switching the active kid', () => {
  const before = mk(ENV_K1).sign(CLAIMS, { now: NOW }).token;
  const after = mk(ENV_BOTH_ACTIVE_K2);
  assert.equal(after.signingKid, 'k2');
  assert.equal(dec(parts(before)[0]).kid, 'k1');
  assert.equal(after.verify(before, { now: NOW, tokenVersion: 3 }).ok, true);
  const t2 = after.sign(CLAIMS, { now: NOW }).token;
  assert.equal(dec(parts(t2)[0]).kid, 'k2');
  assert.equal(after.verify(t2, { now: NOW, tokenVersion: 3 }).ok, true);
  // once k1 is dropped, its tokens are rejected
  const dropped = mk({ DAMON_LICENSE_SIGNING_KID: 'k2', DAMON_LICENSE_KEY_K2: K2.priv });
  assert.equal(dropped.verify(before, { now: NOW, tokenVersion: 3 }).reason, 'unknown_kid');
});

test('retired kid can be kept verify-only via its public key', () => {
  const old = mk(ENV_K1).sign(CLAIMS, { now: NOW }).token;
  const t = mk({ DAMON_LICENSE_SIGNING_KID: 'k2', DAMON_LICENSE_KEY_K2: K2.priv, DAMON_LICENSE_PUBKEY_K1: K1.pub });
  assert.equal(t.verify(old, { now: NOW, tokenVersion: 3 }).ok, true);
  assert.throws(() => mk({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_PUBKEY_K1: K1.pub }), /no private key/);
});

test('a token signed by a different key under the same kid is rejected', () => {
  const evil = mk({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: K2.priv }).sign(CLAIMS, { now: NOW }).token;
  assert.equal(mk(ENV_K1).verify(evil, { now: NOW, tokenVersion: 3 }).reason, 'bad_signature');
});

test('tampering with payload, header or signature is rejected', () => {
  const t = mk(ENV_BOTH_ACTIVE_K2);
  const [h, p, s] = parts(t.sign(CLAIMS, { now: NOW }).token);
  const bumped = enc({ ...dec(p), creditsMc: 999999999 });
  assert.equal(t.verify(`${h}.${bumped}.${s}`, { now: NOW, tokenVersion: 3 }).reason, 'bad_signature');
  const flipKid = enc({ ...dec(h), kid: 'k1' });
  assert.equal(t.verify(`${flipKid}.${p}.${s}`, { now: NOW, tokenVersion: 3 }).reason, 'bad_signature');
  const sig = Buffer.from(s, 'base64url'); sig[0] ^= 1;
  assert.equal(t.verify(`${h}.${p}.${sig.toString('base64url')}`, { now: NOW, tokenVersion: 3 }).reason, 'bad_signature');
});

test('alg confusion: none / HS256 / wrong typ / unknown kid headers are rejected', () => {
  const t = mk(ENV_K1);
  const [, p, s] = parts(t.sign(CLAIMS, { now: NOW }).token);
  for (const alg of ['none', 'HS256', 'RS256', 'eddsa']) {
    assert.equal(t.verify(`${enc({ alg, typ: 'DLT', kid: 'k1' })}.${p}.${s}`, { now: NOW, tokenVersion: 3 }).reason, 'bad_header');
  }
  assert.equal(t.verify(`${enc({ alg: 'EdDSA', typ: 'JWT', kid: 'k1' })}.${p}.${s}`, { now: NOW, tokenVersion: 3 }).reason, 'bad_header');
  for (const kid of ['k3', '__proto__', 'constructor', 1, null]) {
    assert.equal(t.verify(`${enc({ alg: 'EdDSA', typ: 'DLT', kid })}.${p}.${s}`, { now: NOW, tokenVersion: 3 }).reason, 'unknown_kid');
  }
  assert.equal(t.verify(`${enc({ alg: 'none', typ: 'DLT', kid: 'k1' })}.${p}.`, { now: NOW, tokenVersion: 3 }).reason, 'malformed');
});

test('forged-but-signed tokens with bad lifetime or kid mismatch are rejected', () => {
  const t = mk(ENV_BOTH_ACTIVE_K2);
  function forge(headerKid, payload, key) {
    const si = `${enc({ alg: 'EdDSA', typ: 'DLT', kid: headerKid })}.${enc(payload)}`;
    return `${si}.${crypto.sign(null, Buffer.from(si), key).toString('base64url')}`;
  }
  const iat = Math.floor(NOW / 1000);
  const base = { uid: 'u1', plan: 'pro', features: [], creditsMc: 0, deviceId: 'd', kid: 'k1', tv: 3, iat, exp: iat + 3600 };
  assert.equal(t.verify(forge('k1', base, K1.privObj), { now: NOW, tokenVersion: 3 }).ok, true);
  assert.equal(t.verify(forge('k1', { ...base, exp: iat + 86400 }, K1.privObj), { now: NOW, tokenVersion: 3 }).reason, 'bad_lifetime');
  assert.equal(t.verify(forge('k1', { ...base, exp: iat }, K1.privObj), { now: NOW, tokenVersion: 3 }).reason, 'bad_lifetime');
  assert.equal(t.verify(forge('k1', { ...base, kid: 'k2' }, K1.privObj), { now: NOW, tokenVersion: 3 }).reason, 'kid_mismatch');
  assert.equal(t.verify(forge('k1', { ...base, creditsMc: 1.5 }, K1.privObj), { now: NOW, tokenVersion: 3 }).reason, 'malformed');
  assert.equal(t.verify(forge('k1', { ...base, features: 'goal' }, K1.privObj), { now: NOW, tokenVersion: 3 }).reason, 'malformed');
});

test('malformed input never throws', () => {
  const t = mk(ENV_K1);
  const good = t.sign(CLAIMS, { now: NOW }).token;
  const cases = [undefined, null, 42, {}, '', 'a.b', 'a.b.c.d', '...', 'a b.c.d', good + '=', good + '.x', 'x'.repeat(5000), `${good.slice(0, -2)}`];
  for (const c of cases) assert.equal(t.verify(c, { now: NOW, tokenVersion: 3 }).ok, false);
});

test('sign validates claims', () => {
  const t = mk(ENV_K1);
  const bad = [
    { ...CLAIMS, uid: '' }, { ...CLAIMS, plan: undefined }, { ...CLAIMS, deviceId: 5 },
    { ...CLAIMS, creditsMc: -1 }, { ...CLAIMS, creditsMc: 1.5 }, { ...CLAIMS, creditsMc: NaN },
    { ...CLAIMS, tokenVersion: -1 }, { ...CLAIMS, tokenVersion: undefined },
    { ...CLAIMS, features: 'goal' }, { ...CLAIMS, features: [1] }, null,
  ];
  for (const c of bad) assert.throws(() => t.sign(c, { now: NOW }), (e) => e.code === 'bad_claims');
});

test('signing needs a configured key; verify-only mode works without one', () => {
  const token = mk(ENV_K1).sign(CLAIMS, { now: NOW }).token;
  const none = mk({});
  assert.equal(none.canSign, false);
  assert.throws(() => none.sign(CLAIMS, { now: NOW }), (e) => e.code === 'no_signing_key');
  assert.equal(none.verify(token, { now: NOW, ignoreTokenVersion: true }).reason, 'unknown_kid');
  const verifyOnly = mk({ DAMON_LICENSE_PUBKEY_K1: K1.pub });
  assert.equal(verifyOnly.verify(token, { now: NOW, tokenVersion: 3 }).ok, true);
});

test('bad key config fails loudly and never leaks key material', () => {
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => mk({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: rsa }), /not Ed25519/);
  assert.throws(() => mk({ DAMON_LICENSE_KEY_K1: 'garbage' }), (e) => e.code === 'bad_key' && !e.message.includes('garbage'));
  assert.throws(() => mk({ DAMON_LICENSE_SIGNING_KID: 'k3' }), /k1 or k2/);
  assert.throws(() => mk({ DAMON_LICENSE_SIGNING_KID: 'k2', DAMON_LICENSE_KEY_K1: K1.priv }), /no private key/);
  assert.throws(() => mk({ DAMON_LICENSE_KEY_K1: K1.priv, DAMON_LICENSE_PUBKEY_K1: K2.pub }), /does not match/);
});

test('key formats: literal \\n PEM and base64 DER are accepted', () => {
  const escaped = K1.priv.trim().replace(/\n/g, '\\n');
  const der = K1.privObj.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  for (const v of [escaped, der]) {
    const t = mk({ DAMON_LICENSE_SIGNING_KID: 'k1', DAMON_LICENSE_KEY_K1: v });
    assert.equal(t.verify(t.sign(CLAIMS, { now: NOW }).token, { now: NOW, tokenVersion: 3 }).ok, true);
  }
});

test('the signer exposes only public keys', () => {
  const t = mk(ENV_BOTH_ACTIVE_K2);
  const dump = JSON.stringify(t) + JSON.stringify(t.publicKeysPem());
  assert.ok(!dump.includes('PRIVATE KEY'));
  assert.ok(t.publicKeysPem().k1.includes('BEGIN PUBLIC KEY'));
  assert.deepEqual(Object.keys(t.publicKeysPem()).sort(), ['k1', 'k2']);
});

test('features are de-duplicated and the repo holds no private key', () => {
  const t = mk(ENV_K1);
  const r = t.sign({ ...CLAIMS, features: ['goal', 'goal', 'blog'] }, { now: NOW });
  assert.deepEqual(r.payload.features, ['goal', 'blog']);
  const src = require('node:fs').readFileSync(require.resolve('../src/license-token'), 'utf8');
  assert.ok(!/BEGIN (?:\w+ )?PRIVATE KEY-----\s*[A-Za-z0-9+/]{20}/.test(src));
});
