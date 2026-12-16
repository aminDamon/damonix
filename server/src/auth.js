'use strict';
const crypto = require('crypto');

// scrypt password hashing, format: scrypt$<saltHex>$<hashHex>
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

// Parameter ceilings for hashes we did not create (a migrated hash is attacker-supplied input to
// scrypt, so N/r/p/keylen must stay bounded to keep verification cheap and memory-safe).
const SCRYPT_MAX = { N: 1 << 16, r: 16, p: 4, keylen: 128 };
const HEX_RE = /^(?:[0-9a-f]{2})+$/i;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// Accepts both stored formats:
//   server: scrypt$<saltHex>$<hashHex>                    (N=16384, r=8, p=1 = Node defaults)
//   local app (src/main/auth.js): scrypt$N$r$p$<saltB64>$<keyB64>
// Returns { N, r, p, salt, key } or null when the string is malformed or out of bounds.
function parseHash(stored) {
  const parts = String(stored || '').split('$');
  if (parts[0] !== 'scrypt') return null;
  let N = 16384, r = 8, p = 1, salt, key;
  if (parts.length === 3) {
    if (!HEX_RE.test(parts[1]) || !HEX_RE.test(parts[2])) return null;
    salt = Buffer.from(parts[1], 'hex');
    key = Buffer.from(parts[2], 'hex');
  } else if (parts.length === 6) {
    if (!/^\d{1,8}$/.test(parts[1]) || !/^\d{1,4}$/.test(parts[2]) || !/^\d{1,4}$/.test(parts[3])) return null;
    if (!B64_RE.test(parts[4]) || !B64_RE.test(parts[5])) return null;
    N = Number(parts[1]); r = Number(parts[2]); p = Number(parts[3]);
    salt = Buffer.from(parts[4], 'base64');
    key = Buffer.from(parts[5], 'base64');
  } else {
    return null;
  }
  if (N < 2 || (N & (N - 1)) !== 0 || N > SCRYPT_MAX.N) return null;
  if (r < 1 || r > SCRYPT_MAX.r || p < 1 || p > SCRYPT_MAX.p) return null;
  if (!salt.length || key.length < 16 || key.length > SCRYPT_MAX.keylen) return null;
  return { N, r, p, salt, key };
}

function verifyPassword(password, stored) {
  const h = parseHash(stored);
  if (!h || typeof password !== 'string') return false;
  let actual;
  try {
    // scrypt needs ~128*N*r bytes; Node's default maxmem (32 MiB) is exactly tight for larger N*r.
    actual = crypto.scryptSync(password, h.salt, h.key.length, { N: h.N, r: h.r, p: h.p, maxmem: 256 * h.N * h.r + (1 << 20) });
  } catch { return false; }
  return actual.length === h.key.length && crypto.timingSafeEqual(actual, h.key);
}

// Opaque bearer tokens; only their sha256 is stored.
const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newId = () => crypto.randomUUID();
const newInviteCode = () => crypto.randomBytes(9).toString('base64url');

module.exports = { hashPassword, verifyPassword, parseHash, newToken, hashToken, newId, newInviteCode };
