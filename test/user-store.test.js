const test = require('node:test');
const assert = require('node:assert/strict');
const { createUserStore, memoryStore, userFileName } = require('../src/main/user-store');
const { createAuth } = require('../src/main/auth');

const DEFAULTS = { sessions: [], settings: { theme: 'dark' } };
const mem = () => memoryStore(DEFAULTS);
function setup() {
  const root = mem(); const files = {};
  const store = createUserStore({ rootStore: root, ownerUsername: 'aminDamon', defaults: DEFAULTS, createUserStoreFile: (n) => (files[n] = files[n] || mem()) });
  return { root, files, store };
}

test('owner keeps using the root store (existing data untouched); auth is always shared', () => {
  const { root, store, files } = setup();
  root.set('sessions', [{ id: 'old' }]); root.set('cabinet', { p: [1] });
  store.use('aminDamon');
  assert.deepEqual(store.get('sessions'), [{ id: 'old' }]);
  assert.deepEqual(store.get('cabinet'), { p: [1] });
  store.use('AMINDAMON'); // case-insensitive
  assert.deepEqual(store.get('sessions'), [{ id: 'old' }]);
  store.set('auth', { users: { x: 1 } });
  store.use('bob');
  assert.deepEqual(store.get('auth'), { users: { x: 1 } });
  assert.deepEqual(Object.keys(files), ['u-bob']);
});

test('other users get an empty, isolated store; nothing leaks either way', () => {
  const { root, store } = setup();
  root.set('sessions', [{ id: 'old' }]);
  store.use('bob');
  assert.deepEqual(store.get('sessions'), []);
  store.set('sessions', [{ id: 'bobs' }]); store.set('settings.theme', 'light');
  store.use('aminDamon');
  assert.deepEqual(store.get('sessions'), [{ id: 'old' }]);
  assert.equal(store.get('settings.theme'), 'dark');
  store.use('bob');
  assert.deepEqual(store.get('sessions'), [{ id: 'bobs' }]);
  assert.equal(store.get('settings.theme'), 'light');
});

test('signed out: ephemeral store, nothing reaches any user', () => {
  const { root, store } = setup();
  root.set('sessions', [{ id: 'old' }]);
  store.use(null);
  assert.deepEqual(store.get('sessions'), []);
  store.set('sessions', [{ id: 'ghost' }]);
  store.use(null);
  assert.deepEqual(store.get('sessions'), []);
  assert.deepEqual(root.get('sessions'), [{ id: 'old' }]);
});

test('file names are prefixed (no Windows reserved names) and lower-cased', () => {
  assert.equal(userFileName('CON'), 'u-con');
});

test('register: validation, uniqueness (username/email, case-insensitive), sign-in, onUserChange', () => {
  const s = mem(); const seen = [];
  const auth = createAuth(s, { onUserChange: (p, n) => seen.push([p, n]) });
  const PW = 'correct horse';
  assert.equal(auth.register('a', 'a@b.co', PW).code, 'BAD_USERNAME');
  assert.equal(auth.register('__proto__', 'a@b.co', PW).code, 'BAD_USERNAME');
  assert.equal(auth.register('bob', 'nope', PW).code, 'BAD_EMAIL');
  assert.equal(auth.register('bob', 'bob@x.io', 'short').code, 'WEAK_PASSWORD');
  assert.equal(auth.register('AminDamon', 'z@x.io', PW).code, 'USERNAME_TAKEN'); // seeded names are reserved
  const r = auth.register('Bob', 'Bob@x.io', PW);
  assert.ok(r.ok && r.username === 'Bob' && r.user === 'user:Bob');
  assert.ok(!JSON.stringify(s.get('auth')).includes(PW));
  assert.equal(auth.register('bob', 'other@x.io', PW).code, 'USERNAME_TAKEN');
  assert.equal(auth.register('carl', 'bob@X.io', PW).code, 'EMAIL_TAKEN');
  assert.ok(auth.state().users.every((u) => ['aminDamon', 'emad'].includes(u.username))); // registry is not enumerable
  auth.logout();
  assert.equal(auth.login('bob@x.io', 'wrong password').code, 'BAD_CREDENTIALS');
  assert.ok(auth.login('BOB', PW).ok); // username any case
  auth.logout();
  assert.ok(auth.login('bob@x.io', PW).ok); // or email
  assert.deepEqual(seen, [[null, 'Bob'], ['Bob', null], [null, 'Bob'], ['Bob', null], [null, 'Bob']]);
});

test('legacy aminDamon account (hash in store) still logs in by name and by stored email', () => {
  const s = mem(); const PW = 'correct horse';
  const a0 = createAuth(s); a0.setup('aminDamon', PW);
  const u = s.get('auth'); u.users.aminDamon.email = 'x@y.zz'; s.set('auth', u);
  const auth = createAuth(s);
  assert.ok(auth.login('x@y.zz', PW).ok && auth.state().username === 'aminDamon');
});

test('register: email regex rejects spaces and addresses without a real dot', () => {
  const auth = createAuth(mem());
  for (const bad of ['a b@c.d', 'ab@c d.e', 'ab@cxd', 'ab@cxd.', 'ab@.cd', 'a@b..c', '@c.d', 'abc'])
    assert.equal(auth.register('newuser', bad, 'correct horse').code, 'BAD_EMAIL', bad);
  assert.ok(auth.register('newuser', 'a.b@c.d', 'correct horse').ok);
});
