/**
 * Local user accounts (app login). NOT related to agents: the two users are people, "aminDamon" and "emad".
 * `aminDamon` is also the name of the orchestrator agent, so user ids are namespaced ("user:aminDamon") and
 * never used as an agent id; agent ids live in shared/constants.js (AGENT_IDS) and are never consulted here.
 *
 * - Passwords are stored only as scrypt hashes with a random per-user salt (never plaintext, never in source).
 *   There are no default passwords: a user without a hash must set one at first login (forced setup step).
 * - Failed logins are limited per user: LIMITS.MAX_FAILURES in a row lock the account for LOCK_BASE_MS,
 *   doubling on each further lockout (capped at LOCK_MAX_MS). A correct login clears the counters.
 * - Unlock state lives in main-process memory (`unlocked` username), so it ends when the app quits.
 * Persistence goes through `store.get/set` (electron-store) under the key `auth`.
 */
const crypto = require('crypto');

const USERS = [
  { id: 'user:aminDamon', username: 'aminDamon' },
  { id: 'user:emad', username: 'emad' },
];
const LIMITS = { MIN_USERNAME: 3, MAX_USERNAME: 32, MAX_EMAIL: 254, MIN_PASSWORD: 8, MAX_PASSWORD: 256, MAX_FAILURES: 5, LOCK_BASE_MS: 5 * 60 * 1000, LOCK_MAX_MS: 24 * 60 * 60 * 1000 };
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };

function hashPassword(password, params = SCRYPT) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem });
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], 'base64');
  const want = Buffer.from(parts[5], 'base64');
  if (!N || !r || !p || !want.length) return false;
  let got;
  try { got = crypto.scryptSync(String(password), salt, want.length, { N, r, p, maxmem: SCRYPT.maxmem }); } catch { return false; }
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const fail = (code, error, extra = {}) => ({ ok: false, code, error, ...extra });

function checkPassword(pw) {
  if (typeof pw !== 'string') return fail('BAD_PASSWORD', 'Password must be text.');
  if (pw.length < LIMITS.MIN_PASSWORD) return fail('WEAK_PASSWORD', `Password must be at least ${LIMITS.MIN_PASSWORD} characters.`);
  if (pw.length > LIMITS.MAX_PASSWORD) return fail('BAD_PASSWORD', `Password must be at most ${LIMITS.MAX_PASSWORD} characters.`);
  return null;
}

const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const lc = (v) => String(v || '').trim().toLowerCase();

/**
 * `store`: { get(key), set(key, value) }. `now`/`hash` are injectable for tests.
 * `onUserChange(prev, next)` fires after every sign-in / registration / sign-out (usernames, null when signed out);
 * the app uses it to switch the per-user data store (see user-store.js).
 * Accounts: the two seeded users (USERS, set a password at first login) plus self-registered ones
 * ({ username, email, hash }). Usernames and emails are unique case-insensitively; login accepts either.
 */
function createAuth(store, { now = Date.now, hash = hashPassword, onUserChange = () => {} } = {}) {
  let unlocked = null; // username of the signed-in user, or null
  const setUnlocked = (name) => { const prev = unlocked; unlocked = name; if (prev !== name) onUserChange(prev, name); };

  const load = () => ({ users: {}, ...(store.get('auth') || {}) });
  const rec = (a, username) => a.users[username] || {};
  const save = (a) => store.set('auth', a);
  const seeded = (name) => USERS.find((u) => lc(u.username) === lc(name));
  /** Canonical username for a username (any case) or an email; null when no such account. */
  function resolve(identifier) {
    if (typeof identifier !== 'string') return null;
    const id = lc(identifier);
    if (!id) return null;
    const s = seeded(id);
    if (s) return s.username;
    const a = load();
    return Object.keys(a.users).find((n) => lc(n) === id || (a.users[n].email && lc(a.users[n].email) === id)) || null;
  }
  const known = (identifier) => { const n = resolve(identifier); return n ? { username: n, id: seeded(n) ? seeded(n).id : `user:${n}` } : null; };

  function lockedFor(r) {
    const left = (r.lockedUntil || 0) - now();
    return left > 0 ? left : 0;
  }

  function publicUsers() {
    const a = load();
    return USERS.map((u) => ({ id: u.id, username: u.username, needsSetup: !rec(a, u.username).hash }));
  }

  function state() {
    return { users: publicUsers(), unlocked: !!unlocked, user: unlocked ? known(unlocked).id : null, username: unlocked };
  }

  /** Wrong password: count it, and lock the account when MAX_FAILURES is reached (doubling each time). */
  function registerFailure(a, username) {
    const r = { ...rec(a, username) };
    r.failures = (r.failures || 0) + 1;
    let lockMs = 0;
    if (r.failures >= LIMITS.MAX_FAILURES) {
      r.lockouts = (r.lockouts || 0) + 1;
      lockMs = Math.min(LIMITS.LOCK_BASE_MS * 2 ** (r.lockouts - 1), LIMITS.LOCK_MAX_MS);
      r.lockedUntil = now() + lockMs;
      r.failures = 0;
    }
    a.users[username] = r;
    save(a);
    return lockMs;
  }

  function login(identifier, password) {
    const username = resolve(identifier);
    if (!username) return fail('BAD_CREDENTIALS', 'Wrong username or password.');
    const a = load();
    const r = rec(a, username);
    if (!r.hash) return fail('SETUP_REQUIRED', 'Set a password for this user first.');
    const left = lockedFor(r);
    if (left) return fail('LOCKED', 'Too many failed attempts. Try again later.', { retryAfterMs: left });
    if (typeof password === 'string' && password.length <= LIMITS.MAX_PASSWORD && verifyPassword(password, r.hash)) {
      a.users[username] = { ...r, failures: 0, lockouts: 0, lockedUntil: 0 };
      save(a);
      setUnlocked(username);
      return { ok: true, ...state() };
    }
    const lockMs = registerFailure(a, username);
    return lockMs
      ? fail('LOCKED', 'Too many failed attempts. Try again later.', { retryAfterMs: lockMs })
      : fail('BAD_CREDENTIALS', 'Wrong username or password.', { attemptsLeft: LIMITS.MAX_FAILURES - (load().users[username].failures || 0) });
  }

  /** Forced first-login step: only allowed while the user has no password yet. Signs the user in. */
  function setup(identifier, password) {
    const username = seeded(identifier) ? seeded(identifier).username : null;
    if (!username) return fail('BAD_USER', 'Unknown user.');
    const a = load();
    if (rec(a, username).hash) return fail('ALREADY_SET', 'This user already has a password.');
    const bad = checkPassword(password);
    if (bad) return bad;
    a.users[username] = { hash: hash(password), failures: 0, lockouts: 0, lockedUntil: 0, changedAt: now() };
    save(a);
    setUnlocked(username);
    return { ok: true, ...state() };
  }

  /** Self-registration: username + email + password. Creates the account, signs it in (its data store starts empty). */
  function register(username, email, password) {
    if (typeof username !== 'string' || typeof email !== 'string') return fail('BAD_INPUT', 'Username and email are required.');
    const name = username.trim();
    if (name.length < LIMITS.MIN_USERNAME || name.length > LIMITS.MAX_USERNAME || !USERNAME_RE.test(name) || name.startsWith('__'))
      return fail('BAD_USERNAME', `Username must be ${LIMITS.MIN_USERNAME}-${LIMITS.MAX_USERNAME} characters: letters, digits, "_", "." or "-".`);
    const mail = email.trim();
    if (mail.length > LIMITS.MAX_EMAIL || !EMAIL_RE.test(mail)) return fail('BAD_EMAIL', 'Enter a valid email address.');
    const bad = checkPassword(password);
    if (bad) return bad;
    const a = load();
    if (resolve(name)) return fail('USERNAME_TAKEN', 'This username is already taken.');
    if (resolve(mail)) return fail('EMAIL_TAKEN', 'This email is already registered.');
    a.users[name] = { hash: hash(password), email: mail, failures: 0, lockouts: 0, lockedUntil: 0, createdAt: now(), changedAt: now() };
    save(a);
    setUnlocked(name);
    return { ok: true, ...state() };
  }

  /** Change the signed-in user's own password; needs the current one (counts toward the attempt limit). */
  function change(oldPassword, newPassword) {
    if (!unlocked) return fail('AUTH_REQUIRED', 'Sign in first.');
    const a = load();
    const r = rec(a, unlocked);
    const left = lockedFor(r);
    if (left) return fail('LOCKED', 'Too many failed attempts. Try again later.', { retryAfterMs: left });
    if (typeof oldPassword !== 'string' || !verifyPassword(oldPassword, r.hash)) {
      const lockMs = registerFailure(a, unlocked);
      return lockMs ? fail('LOCKED', 'Too many failed attempts. Try again later.', { retryAfterMs: lockMs }) : fail('BAD_CREDENTIALS', 'Current password is wrong.');
    }
    const bad = checkPassword(newPassword);
    if (bad) return bad;
    a.users[unlocked] = { ...r, hash: hash(newPassword), failures: 0, changedAt: now() };
    save(a);
    return { ok: true };
  }

  function logout() { setUnlocked(null); return { ok: true, ...state() }; }

  /** [FREE-BUILD] Sign a local account in without a password (the build has no login screen). Main process only. */
  function unlockLocal(username) { setUnlocked(username); return { ok: true, ...state() }; }

  return { state, login, setup, register, change, logout, unlockLocal, isUnlocked: () => !!unlocked, currentUser: () => unlocked };
}

module.exports = { createAuth, hashPassword, verifyPassword, USERS, LIMITS };
