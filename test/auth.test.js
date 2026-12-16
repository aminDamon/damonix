const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuth, hashPassword, verifyPassword, USERS, LIMITS } = require('../src/main/auth');
const { AGENT_IDS } = require('../src/shared/constants');

const memStore = () => { const d = {}; return { get: (k) => d[k], set: (k, v) => { d[k] = JSON.parse(JSON.stringify(v)); }, d }; };
const clock = () => { const c = { t: 1000000, now: () => c.t }; return c; };
const PW = 'correct horse';

test('scrypt hash: salted, verifiable, never plaintext', () => {
  const a = hashPassword(PW), b = hashPassword(PW);
  assert.notEqual(a, b);
  assert.ok(a.startsWith('scrypt$') && !a.includes(PW));
  assert.ok(verifyPassword(PW, a));
  assert.ok(!verifyPassword('wrong password', a));
  assert.ok(!verifyPassword(PW, 'garbage'));
});

test('user ids are namespaced and never collide with agent ids', () => {
  assert.deepEqual(USERS.map((u) => u.username), ['aminDamon', 'emad']);
  for (const u of USERS) { assert.ok(u.id.startsWith('user:')); assert.ok(!AGENT_IDS.includes(u.id)); }
  assert.ok(AGENT_IDS.includes('aminDamon')); // the agent keeps its own name, only the user id is prefixed
});

test('no default passwords: first login is a forced setup; the store keeps only the hash', () => {
  const s = memStore(); const auth = createAuth(s);
  assert.ok(auth.state().users.every((u) => u.needsSetup));
  assert.equal(auth.login('emad', 'anything').code, 'SETUP_REQUIRED');
  assert.equal(auth.setup('emad', 'short').code, 'WEAK_PASSWORD');
  assert.equal(auth.isUnlocked(), false);
  const r = auth.setup('emad', PW);
  assert.ok(r.ok && r.unlocked && r.user === 'user:emad');
  assert.ok(!JSON.stringify(s.d).includes(PW));
  assert.ok(JSON.stringify(s.d).includes('scrypt$'));
  assert.equal(auth.setup('emad', 'another password').code, 'ALREADY_SET'); // cannot take over an existing account
  assert.equal(auth.state().users.find((u) => u.username === 'aminDamon').needsSetup, true);
});

test('login: wrong password counts, locks after MAX_FAILURES, lock doubles, success resets', () => {
  const c = clock(); const auth = createAuth(memStore(), { now: c.now });
  auth.setup('emad', PW); auth.logout();
  assert.equal(auth.login('nobody', PW).code, 'BAD_CREDENTIALS');
  for (let i = 1; i < LIMITS.MAX_FAILURES; i++) assert.equal(auth.login('emad', 'bad password').code, 'BAD_CREDENTIALS');
  const locked = auth.login('emad', 'bad password');
  assert.equal(locked.code, 'LOCKED'); assert.equal(locked.retryAfterMs, LIMITS.LOCK_BASE_MS);
  assert.equal(auth.login('emad', PW).code, 'LOCKED'); // even the right password is refused while locked
  c.t += LIMITS.LOCK_BASE_MS + 1;
  for (let i = 1; i < LIMITS.MAX_FAILURES; i++) auth.login('emad', 'bad password');
  assert.equal(auth.login('emad', 'bad password').retryAfterMs, LIMITS.LOCK_BASE_MS * 2);
  c.t += LIMITS.LOCK_BASE_MS * 2 + 1;
  assert.ok(auth.login('emad', PW).ok);
  auth.logout();
  for (let i = 0; i < LIMITS.MAX_FAILURES; i++) auth.login('emad', 'bad password');
  c.t += LIMITS.LOCK_BASE_MS + 1; // lockouts were reset by the successful login: back to the base duration
  assert.ok(auth.login('emad', PW).ok);
});

test('change password: needs sign-in and the current password', () => {
  const auth = createAuth(memStore());
  assert.equal(auth.change(PW, 'new password 1').code, 'AUTH_REQUIRED');
  auth.setup('aminDamon', PW);
  assert.equal(auth.change('nope nope', 'new password 1').code, 'BAD_CREDENTIALS');
  assert.equal(auth.change(PW, 'short').code, 'WEAK_PASSWORD');
  assert.ok(auth.change(PW, 'new password 1').ok);
  auth.logout();
  assert.equal(auth.login('aminDamon', PW).code, 'BAD_CREDENTIALS');
  assert.ok(auth.login('aminDamon', 'new password 1').ok);
  assert.ok(auth.logout().ok && !auth.isUnlocked());
});
