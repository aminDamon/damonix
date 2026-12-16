'use strict';
/**
 * Single switch for "is the license system enforced in this process?" (task gate, feature gate, usage sink, token refresh).
 *
 *   packaged build  -> ALWAYS on. The environment cannot turn it off (otherwise `set DAMON_LICENSE_ENFORCE=0` would be the bypass).
 *                      One exception, "owner local mode": the signed-in local user is the owner (OWNER_USERNAME) AND this
 *                      machine holds the owner key file (<userData>/owner.key, its SHA-256 is OWNER_KEY_SHA256 below).
 *                      Then the license system is dormant exactly like in dev: no server license, no credits, no feature locks.
 *                      The username alone is NOT enough: `aminDamon` is a seeded account on every install, so anyone could
 *                      pick it at first login. The key file exists only on the owner's machine and is never shipped.
 *   dev / unpackaged -> OFF unless DAMON_LICENSE_ENFORCE=1 (or the older DAMON_LICENSE=1, kept as an alias) is set.
 *
 * So dev runs and the test suite behave as before (dormant license system), and shipped builds always enforce it.
 * This is a speed bump, not a security boundary: the Electron client can be patched by whoever runs it. The server
 * (balance, device limit, usage caps) is the only source of truth, see docs/logic/server/server.md.
 */
const crypto = require('crypto');

const OWNER_USERNAME = 'aminDamon';
const OWNER_KEY_FILE = 'owner.key';
// SHA-256 (hex) of the trimmed contents of the owner key file. Rotate: write a new random key file, put its hash here, rebuild.
const OWNER_KEY_SHA256 = '690f99ac6b281de3d11fc6e2bc8dc1d8acc73acd25925f2406c73d7fe56d0421';

const isOn = (v) => /^(1|true|yes|on)$/i.test(String(v == null ? '' : v).trim());

/** True when `key` (the key file's text) hashes to `expected`. Empty / missing key or a malformed expected hash -> false. */
function ownerKeyValid(key, expected = OWNER_KEY_SHA256) {
  const k = typeof key === 'string' ? key.trim() : '';
  if (k.length < 32 || !/^[0-9a-f]{64}$/i.test(String(expected))) return false;
  const got = crypto.createHash('sha256').update(k, 'utf8').digest();
  return crypto.timingSafeEqual(got, Buffer.from(String(expected), 'hex'));
}

/** Owner local mode: owner account + owner key present on this machine. */
function ownerLocalMode({ user = null, ownerKey = null, ownerKeyHash = OWNER_KEY_SHA256 } = {}) {
  return typeof user === 'string' && user.toLowerCase() === OWNER_USERNAME.toLowerCase() && ownerKeyValid(ownerKey, ownerKeyHash);
}

function licenseEnforced({ env = process.env, packaged = false, user = null, ownerKey = null, ownerKeyHash = OWNER_KEY_SHA256 } = {}) {
  if (packaged) return !ownerLocalMode({ user, ownerKey, ownerKeyHash });
  return isOn(env.DAMON_LICENSE_ENFORCE) || isOn(env.DAMON_LICENSE);
}

module.exports = { licenseEnforced, ownerLocalMode, ownerKeyValid, OWNER_USERNAME, OWNER_KEY_FILE, OWNER_KEY_SHA256 };
