'use strict';
/**
 * Client-side check of a Damon license token (the server's format: server/src/license-token.js).
 *   base64url(header) . base64url(payload) . base64url(signature), EdDSA (Ed25519) only, header { alg, typ:'DLT', kid }.
 * Only PUBLIC keys live in the app (license-keys.js). The server's per-user `tv` (token_version, revocation) cannot be
 * checked offline, so it is ignored here; revocation takes effect at the next refresh (token lifetime is 1 hour).
 * Never throws: returns { ok:false, reason } or { ok:true, payload }.
 */
const crypto = require('node:crypto');

const KIDS = ['k1', 'k2'];
const MAX_TOKEN_LENGTH = 4096;
const MAX_LIFETIME_S = 3600;
const CLOCK_SKEW_S = 30;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

function b64urlDecode(str) {
  if (typeof str !== 'string' || !str || !B64URL_RE.test(str)) return null;
  const buf = Buffer.from(str, 'base64url');
  return buf.toString('base64url') === str ? buf : null;
}
const isStr = (s) => typeof s === 'string' && s.length > 0 && s.length <= 128;
const isNonNeg = (n) => Number.isSafeInteger(n) && n >= 0;

/** keys: { k1?: PEM|KeyObject, k2?: ... } (SPKI PEM public keys). Unparseable / non-Ed25519 keys are ignored. */
function loadKeys(keys) {
  const out = new Map();
  for (const kid of KIDS) {
    const raw = keys && keys[kid];
    if (!raw || (typeof raw === 'string' && !raw.trim())) continue;
    try {
      const k = typeof raw === 'string' ? crypto.createPublicKey(raw.replace(/\\n/g, '\n')) : raw;
      if (k.asymmetricKeyType === 'ed25519') out.set(kid, k);
    } catch { /* ignore a bad key: that kid simply cannot verify */ }
  }
  return out;
}

/**
 * opts: { now (ms), ignoreExpiry } - ignoreExpiry lets the caller decide what "expired" means (it still enforces the
 * not-yet-valid and lifetime checks, so a stored, genuinely signed token can be inspected after it ran out).
 */
function verifyLicenseToken(token, keys, { now = Date.now(), ignoreExpiry = false } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  const pubs = keys instanceof Map ? keys : loadKeys(keys);
  if (pubs.size === 0) return fail('no_public_keys');
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return fail('malformed');
  const parts = token.split('.');
  if (parts.length !== 3) return fail('malformed');
  const [h64, p64, s64] = parts;
  const hBuf = b64urlDecode(h64); const pBuf = b64urlDecode(p64); const sBuf = b64urlDecode(s64);
  if (!hBuf || !pBuf || !sBuf) return fail('malformed');
  let header;
  try { header = JSON.parse(hBuf.toString('utf8')); } catch { return fail('malformed'); }
  if (!header || typeof header !== 'object' || Array.isArray(header)) return fail('malformed');
  if (header.alg !== 'EdDSA' || header.typ !== 'DLT') return fail('bad_header'); // pinned: never trust the token's own alg
  if (!KIDS.includes(header.kid)) return fail('unknown_kid');
  const pub = pubs.get(header.kid);
  if (!pub) return fail('unknown_kid');
  if (sBuf.length !== 64) return fail('bad_signature');
  let valid = false;
  try { valid = crypto.verify(null, Buffer.from(`${h64}.${p64}`, 'ascii'), pub, sBuf); } catch { valid = false; }
  if (!valid) return fail('bad_signature');

  let p;
  try { p = JSON.parse(pBuf.toString('utf8')); } catch { return fail('malformed'); }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return fail('malformed');
  if (p.kid !== header.kid) return fail('kid_mismatch');
  if (!isStr(p.uid) || !isStr(p.plan) || !isStr(p.deviceId)) return fail('malformed');
  if (!isNonNeg(p.creditsMc) || !isNonNeg(p.tv)) return fail('malformed');
  if (!Array.isArray(p.features) || p.features.length > 32 || !p.features.every(isStr)) return fail('malformed');
  if (!Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp)) return fail('malformed');
  if (p.exp <= p.iat || p.exp - p.iat > MAX_LIFETIME_S) return fail('bad_lifetime');
  const nowSec = Math.floor(Number(now) / 1000);
  if (!Number.isFinite(nowSec)) return fail('bad_clock');
  if (p.iat > nowSec + CLOCK_SKEW_S) return fail('not_yet_valid');
  if (!ignoreExpiry && nowSec >= p.exp) return fail('expired');
  return { ok: true, payload: { uid: p.uid, plan: p.plan, features: [...p.features], creditsMc: p.creditsMc, deviceId: p.deviceId, kid: p.kid, tv: p.tv, iat: p.iat, exp: p.exp } };
}

module.exports = { verifyLicenseToken, loadKeys, KIDS };
