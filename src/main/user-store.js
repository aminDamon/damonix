/**
 * Per-user data isolation. The app talks to ONE store-like object (`get/set/delete/has`); which physical store it
 * hits depends on who is signed in:
 *  - key `auth` (the account registry) -> always the root store (config.json), shared by every user;
 *  - the legacy owner (`ownerUsername`, aminDamon) -> the root store itself, so all data that existed before
 *    accounts were separated stays exactly where it is (no migration, nothing moved);
 *  - any other user -> their own file `<userData>/users/u-<name>.json` (created lazily, starts empty);
 *  - nobody signed in -> a throw-away in-memory store (nothing leaks to, or is written for, any user).
 * `use(username)` switches; callers flush in-memory caches (token watcher) around it.
 */

const SHARED_KEYS = new Set(['auth']);
const topKey = (k) => String(k).split('.')[0];

function memoryStore(defaults) {
  let d = JSON.parse(JSON.stringify(defaults || {}));
  const dig = (k) => String(k).split('.');
  return {
    get(k, def) { let v = d; for (const p of dig(k)) { if (v == null || typeof v !== 'object') return def; v = v[p]; } return v === undefined ? def : v; },
    set(k, val) {
      if (k && typeof k === 'object') { d = { ...d, ...JSON.parse(JSON.stringify(k)) }; return; }
      const ps = dig(k); let o = d;
      for (const p of ps.slice(0, -1)) { if (o[p] == null || typeof o[p] !== 'object') o[p] = {}; o = o[p]; }
      o[ps[ps.length - 1]] = JSON.parse(JSON.stringify(val));
    },
    delete(k) { const ps = dig(k); let o = d; for (const p of ps.slice(0, -1)) { if (o == null) return; o = o[p]; } if (o) delete o[ps[ps.length - 1]]; },
    has(k) { return this.get(k) !== undefined; },
  };
}

/** File-safe, collision-free store name for a username (case-insensitive; usernames are [A-Za-z0-9_.-] only). */
const userFileName = (username) => `u-${String(username).toLowerCase()}`;

/**
 * rootStore: the main electron-store. createUserStoreFile(name): returns a store persisted under users/<name>.json.
 * defaults: initial values for a fresh user store.
 */
function createUserStore({ rootStore, createUserStoreFile, ownerUsername, defaults }) {
  let current = null; // signed-in username
  let active = memoryStore(defaults);
  const files = new Map();
  const fileFor = (name) => { if (!files.has(name)) files.set(name, createUserStoreFile(userFileName(name))); return files.get(name); };
  const target = (k) => (SHARED_KEYS.has(topKey(k)) ? rootStore : active);
  return {
    get: (k, def) => target(k).get(k, def),
    set(k, v) {
      if (k && typeof k === 'object') { for (const [kk, vv] of Object.entries(k)) target(kk).set(kk, vv); return; }
      target(k).set(k, v);
    },
    delete: (k) => target(k).delete(k),
    has: (k) => target(k).has(k),
    /** Switch to a user's store (null = signed out). */
    use(username) {
      current = username || null;
      if (!current) active = memoryStore(defaults);
      else if (current.toLowerCase() === String(ownerUsername).toLowerCase()) active = rootStore;
      else active = fileFor(current);
    },
    currentUser: () => current,
    accountStore: () => active,
  };
}

module.exports = { createUserStore, memoryStore, userFileName, SHARED_KEYS };
