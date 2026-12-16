'use strict';
// Ed25519-signed, short-lived license tokens (pure logic: no DB, no HTTP, no clock reads unless `now` is omitted).
//
// Format (JWT-shaped, EdDSA only):  base64url(header) . base64url(payload) . base64url(signature)
//   header  = { alg:'EdDSA', typ:'DLT', kid }
//   payload = { uid, plan, features[], creditsMc, deviceId, kid, tv, iat, exp }   (iat/exp in epoch SECONDS)
//
// Secrets: private keys come ONLY from the server environment, never from the repo or a file in it:
//   DAMON_LICENSE_SIGNING_KID   which kid signs new tokens ('k1' or 'k2')
//   DAMON_LICENSE_KEY_K1 / _K2  Ed25519 PRIVATE key (PKCS8 PEM, with real or literal "\n" newlines, or base64 of the DER)
//   DAMON_LICENSE_PUBKEY_K1 / _K2  optional verify-only public key (SPKI PEM/base64 DER) for a retired kid
// Key rotation: load the new key as the other kid, move DAMON_LICENSE_SIGNING_KID to it, keep the old key (or just its
// public half) for one token lifetime (1 h) so tokens already issued keep verifying, then drop it.
// Immediate revocation: payload.tv is the user's `token_version`. verify() requires the caller to pass the CURRENT
// version from the DB; any mismatch is rejected, so bumping the stored version kills every outstanding token at once.
const crypto = require('node:crypto');

const KIDS = Object.freeze(['k1', 'k2']);
const TOKEN_TTL_SECONDS = 3600; // fixed one hour
const CLOCK_SKEW_SECONDS = 30; // tolerated iat-in-the-future on verify
const MAX_TOKEN_LENGTH = 4096; // refuse to parse anything bigger
const MAX_FEATURES = 32;
const MAX_STR = 128;
const HEADER_TYP = 'DLT';

class LicenseTokenError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'LicenseTokenError';
    this.code = code;
  }
}

const B64URL_RE = /^[A-Za-z0-9_-]+$/;

function b64urlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

// Strict decode: only the base64url alphabet, and it must round-trip (rejects non-canonical padding bits).
function b64urlDecode(str) {
  if (typeof str !== 'string' || !str || !B64URL_RE.test(str)) return null;
  const buf = Buffer.from(str, 'base64url');
  return buf.toString('base64url') === str ? buf : null;
}

function isSafeStr(s) {
  return typeof s === 'string' && s.length > 0 && s.length <= MAX_STR;
}

function isNonNegInt(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

// Accepts PEM (real or literal "\n" newlines) or base64 DER. `kind` is 'private' or 'public'.
// Error messages never include the input.
function parseKey(raw, kind) {
  const text = String(raw || '').trim();
  if (!text) throw new LicenseTokenError('bad_key', `empty ${kind} key`);
  let key;
  try {
    const opts = text.includes('-----BEGIN')
      ? { key: text.replace(/\\n/g, '\n') }
      : { key: Buffer.from(text, 'base64'), format: 'der', type: kind === 'private' ? 'pkcs8' : 'spki' };
    key = kind === 'private' ? crypto.createPrivateKey(opts) : crypto.createPublicKey(opts);
  } catch {
    throw new LicenseTokenError('bad_key', `unparseable ${kind} key`);
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new LicenseTokenError('bad_key', `${kind} key is not Ed25519`);
  return key;
}

// Builds the signer/verifier from an env-like object. Throws on a malformed key that IS set (fail loud at startup);
// a missing key just means that kid is unavailable.
function createLicenseTokens(env = process.env) {
  const privateKeys = new Map(); // kid -> KeyObject (never exposed)
  const publicKeys = new Map(); // kid -> KeyObject
  for (const kid of KIDS) {
    const suffix = kid.toUpperCase();
    const priv = env[`DAMON_LICENSE_KEY_${suffix}`];
    const pub = env[`DAMON_LICENSE_PUBKEY_${suffix}`];
    if (priv && String(priv).trim()) {
      const k = parseKey(priv, 'private');
      privateKeys.set(kid, k);
      publicKeys.set(kid, crypto.createPublicKey(k));
      if (pub && String(pub).trim()) {
        // A configured public key must match the private one, otherwise the env is inconsistent.
        const p = parseKey(pub, 'public');
        const a = p.export({ type: 'spki', format: 'der' });
        const b = publicKeys.get(kid).export({ type: 'spki', format: 'der' });
        if (!a.equals(b)) throw new LicenseTokenError('bad_key', `public key does not match private key for ${kid}`);
      }
    } else if (pub && String(pub).trim()) {
      publicKeys.set(kid, parseKey(pub, 'public'));
    }
  }

  const signingKid = String(env.DAMON_LICENSE_SIGNING_KID || '').trim();
  if (signingKid && !KIDS.includes(signingKid)) throw new LicenseTokenError('bad_config', 'DAMON_LICENSE_SIGNING_KID must be k1 or k2');
  if (signingKid && !privateKeys.has(signingKid)) throw new LicenseTokenError('bad_config', `no private key loaded for signing kid ${signingKid}`);

  function sign(claims, { now = Date.now() } = {}) {
    if (!signingKid) throw new LicenseTokenError('no_signing_key', 'license signing is not configured');
    const c = claims || {};
    if (!isSafeStr(c.uid)) throw new LicenseTokenError('bad_claims', 'uid is required');
    if (!isSafeStr(c.plan)) throw new LicenseTokenError('bad_claims', 'plan is required');
    if (!isSafeStr(c.deviceId)) throw new LicenseTokenError('bad_claims', 'deviceId is required');
    if (!isNonNegInt(c.creditsMc)) throw new LicenseTokenError('bad_claims', 'creditsMc must be a non-negative integer');
    if (!isNonNegInt(c.tokenVersion)) throw new LicenseTokenError('bad_claims', 'tokenVersion must be a non-negative integer');
    if (!Array.isArray(c.features) || c.features.length > MAX_FEATURES || !c.features.every(isSafeStr)) {
      throw new LicenseTokenError('bad_claims', 'features must be an array of short strings');
    }
    const iat = Math.floor(Number(now) / 1000);
    if (!Number.isSafeInteger(iat) || iat <= 0) throw new LicenseTokenError('bad_claims', 'invalid clock value');
    const header = { alg: 'EdDSA', typ: HEADER_TYP, kid: signingKid };
    const payload = {
      uid: c.uid,
      plan: c.plan,
      features: [...new Set(c.features)],
      creditsMc: c.creditsMc,
      deviceId: c.deviceId,
      kid: signingKid,
      tv: c.tokenVersion,
      iat,
      exp: iat + TOKEN_TTL_SECONDS,
    };
    const signingInput = `${b64urlEncode(JSON.stringify(header))}.${b64urlEncode(JSON.stringify(payload))}`;
    const sig = crypto.sign(null, Buffer.from(signingInput, 'ascii'), privateKeys.get(signingKid));
    return { token: `${signingInput}.${b64urlEncode(sig)}`, payload, expiresAt: payload.exp * 1000 };
  }

  // Never throws on bad input: returns { ok:false, reason } or { ok:true, payload }.
  // Options: now (ms), tokenVersion (CURRENT stored version; required), ignoreTokenVersion (client side, no DB).
  function verify(token, { now = Date.now(), tokenVersion, ignoreTokenVersion = false } = {}) {
    const fail = (reason) => ({ ok: false, reason });
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return fail('malformed');
    const parts = token.split('.');
    if (parts.length !== 3) return fail('malformed');
    const [h64, p64, s64] = parts;
    const hBuf = b64urlDecode(h64);
    const pBuf = b64urlDecode(p64);
    const sBuf = b64urlDecode(s64);
    if (!hBuf || !pBuf || !sBuf) return fail('malformed');

    let header;
    try { header = JSON.parse(hBuf.toString('utf8')); } catch { return fail('malformed'); }
    if (!header || typeof header !== 'object' || Array.isArray(header)) return fail('malformed');
    // Pin the algorithm: never trust what the token claims beyond an exact EdDSA match ("none", HS256, ... rejected).
    if (header.alg !== 'EdDSA' || header.typ !== HEADER_TYP) return fail('bad_header');
    if (typeof header.kid !== 'string' || !KIDS.includes(header.kid)) return fail('unknown_kid');
    const pub = publicKeys.get(header.kid);
    if (!pub) return fail('unknown_kid');
    if (sBuf.length !== 64) return fail('bad_signature');

    let valid = false;
    try { valid = crypto.verify(null, Buffer.from(`${h64}.${p64}`, 'ascii'), pub, sBuf); } catch { valid = false; }
    if (!valid) return fail('bad_signature');

    // Signature is good, so the payload was produced by us; still validate shape defensively.
    let p;
    try { p = JSON.parse(pBuf.toString('utf8')); } catch { return fail('malformed'); }
    if (!p || typeof p !== 'object' || Array.isArray(p)) return fail('malformed');
    if (p.kid !== header.kid) return fail('kid_mismatch');
    if (!isSafeStr(p.uid) || !isSafeStr(p.plan) || !isSafeStr(p.deviceId)) return fail('malformed');
    if (!isNonNegInt(p.creditsMc) || !isNonNegInt(p.tv)) return fail('malformed');
    if (!Array.isArray(p.features) || p.features.length > MAX_FEATURES || !p.features.every(isSafeStr)) return fail('malformed');
    if (!Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp)) return fail('malformed');
    if (p.exp <= p.iat || p.exp - p.iat > TOKEN_TTL_SECONDS) return fail('bad_lifetime');

    const nowSec = Math.floor(Number(now) / 1000);
    if (!Number.isFinite(nowSec)) return fail('bad_clock');
    if (p.iat > nowSec + CLOCK_SKEW_SECONDS) return fail('not_yet_valid');
    if (nowSec >= p.exp) return fail('expired');

    if (!ignoreTokenVersion) {
      // Fail closed: without the current version we cannot tell whether the token was revoked.
      if (!isNonNegInt(tokenVersion)) return fail('token_version_required');
      if (p.tv !== tokenVersion) return fail('revoked');
    }

    return {
      ok: true,
      payload: {
        uid: p.uid, plan: p.plan, features: [...p.features], creditsMc: p.creditsMc,
        deviceId: p.deviceId, kid: p.kid, tv: p.tv, iat: p.iat, exp: p.exp,
      },
    };
  }

  return {
    sign,
    verify,
    canSign: Boolean(signingKid),
    signingKid: signingKid || null,
    kids: [...publicKeys.keys()],
    // Public halves only (SPKI PEM), safe to embed in the client.
    publicKeysPem: () => Object.fromEntries([...publicKeys].map(([kid, k]) => [kid, k.export({ type: 'spki', format: 'pem' })])),
    toJSON: () => ({ signingKid: signingKid || null, kids: [...publicKeys.keys()] }), // never serialise key material
  };
}

module.exports = { createLicenseTokens, LicenseTokenError, KIDS, TOKEN_TTL_SECONDS, CLOCK_SKEW_SECONDS };
