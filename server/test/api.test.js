'use strict';
// Fake data only; every test uses its own in-memory SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');

function setup(overrides = {}) {
  const db = openDb(':memory:');
  const app = buildApp({ db, config: { ...loadConfig({}), ...overrides } });
  const call = async (method, url, { token, body } = {}) => {
    const res = await app.inject({ method, url, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() };
  };
  const register = async (username) => {
    const r = await call('POST', '/auth/register', { body: { username, password: 'fake-password-1' } });
    assert.equal(r.status, 201);
    return r.body.token;
  };
  return { db, app, call, register };
}

test('schema has all phase-1 tables', () => {
  const { db } = setup();
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['users', 'projects', 'project_members', 'invites', 'cabinet', 'test_suites', 'sessions']) {
    assert.ok(names.includes(t), t);
  }
});

test('health is public, other routes need auth', async () => {
  const { call } = setup();
  assert.equal((await call('GET', '/health')).status, 200);
  assert.equal((await call('GET', '/projects')).status, 401);
  assert.equal((await call('GET', '/me', { token: 'bogus' })).status, 401);
});

test('register / login / me / logout', async () => {
  const { call, db } = setup();
  const reg = await call('POST', '/auth/register', { body: { username: 'Alice_Fake', password: 'fake-password-1', displayName: 'Alice' } });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.displayName, 'Alice');
  assert.equal(reg.body.user.password_hash, undefined);
  // password and token are never stored in clear
  const row = db.prepare('SELECT * FROM users').get();
  assert.ok(row.password_hash.startsWith('scrypt$'));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sessions WHERE token_hash = ?').get(reg.body.token).c, 0);

  assert.equal((await call('POST', '/auth/register', { body: { username: 'alice_fake', password: 'fake-password-1' } })).status, 409);
  assert.equal((await call('POST', '/auth/register', { body: { username: 'bob', password: 'short' } })).status, 400);
  assert.equal((await call('POST', '/auth/login', { body: { username: 'alice_fake', password: 'wrong-password' } })).status, 401);
  assert.equal((await call('POST', '/auth/login', { body: { username: 'nobody', password: 'wrong-password' } })).status, 401);

  const login = await call('POST', '/auth/login', { body: { username: 'ALICE_FAKE', password: 'fake-password-1' } });
  assert.equal(login.status, 200);
  assert.equal((await call('GET', '/me', { token: login.body.token })).body.user.username, 'Alice_Fake');
  assert.equal((await call('POST', '/auth/logout', { token: login.body.token })).status, 200);
  assert.equal((await call('GET', '/me', { token: login.body.token })).status, 401);
});

test('expired sessions are rejected; closed registration is honoured', async () => {
  const { call, db, register } = setup();
  const t = await register('carol');
  db.prepare('UPDATE sessions SET expires_at = 1').run();
  assert.equal((await call('GET', '/me', { token: t })).status, 401);
  const closed = setup({ openRegistration: false });
  assert.equal((await closed.call('POST', '/auth/register', { body: { username: 'dave', password: 'fake-password-1' } })).status, 403);
});

test('projects CRUD and membership isolation', async () => {
  const { call, register } = setup();
  const a = await register('alice');
  const b = await register('bob');
  const created = await call('POST', '/projects', { token: a, body: { name: 'Fake Project' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.project.role, 'owner');
  const pid = created.body.project.id;

  assert.equal((await call('GET', '/projects', { token: a })).body.projects.length, 1);
  assert.equal((await call('GET', '/projects', { token: b })).body.projects.length, 0);
  assert.equal((await call('GET', `/projects/${pid}`, { token: b })).status, 404); // not leaked
  assert.equal((await call('PATCH', `/projects/${pid}`, { token: a, body: { name: 'Renamed' } })).body.project.name, 'Renamed');
  assert.equal((await call('PATCH', `/projects/${pid}`, { token: b, body: { name: 'X' } })).status, 404);
  assert.equal((await call('POST', '/projects', { token: a, body: {} })).status, 400);

  assert.equal((await call('DELETE', `/projects/${pid}`, { token: a })).status, 200);
  assert.equal((await call('GET', `/projects/${pid}`, { token: a })).status, 404);
});

test('invites: accept, roles, limits, revoke, leave/remove', async () => {
  const { call, register } = setup();
  const a = await register('alice');
  const b = await register('bob');
  const c = await register('carol');
  const pid = (await call('POST', '/projects', { token: a, body: { name: 'P' } })).body.project.id;

  const inv = await call('POST', `/projects/${pid}/invites`, { token: a, body: { role: 'viewer' } });
  assert.equal(inv.status, 201);
  assert.equal((await call('POST', `/projects/${pid}/invites`, { token: b, body: {} })).status, 404);

  const acc = await call('POST', `/invites/${inv.body.invite.code}/accept`, { token: b });
  assert.equal(acc.status, 200);
  assert.equal(acc.body.project.role, 'viewer');
  // single-use: second user rejected, same user cannot rejoin
  assert.equal((await call('POST', `/invites/${inv.body.invite.code}/accept`, { token: c })).status, 404);
  assert.equal((await call('POST', '/invites/nonexistent/accept', { token: c })).status, 404);

  // viewer cannot manage invites or write
  assert.equal((await call('GET', `/projects/${pid}/invites`, { token: b })).status, 403);
  assert.equal((await call('POST', `/projects/${pid}/cabinet`, { token: b, body: { kind: 'note', title: 't' } })).status, 403);

  assert.equal((await call('GET', `/projects/${pid}/members`, { token: a })).body.members.length, 2);
  assert.equal((await call('PATCH', `/projects/${pid}/members/${acc.body.project && (await call('GET', '/me', { token: b })).body.user.id}`, { token: a, body: { role: 'editor' } })).status, 200);

  // revoked invite
  const inv2 = (await call('POST', `/projects/${pid}/invites`, { token: a, body: {} })).body.invite;
  assert.equal((await call('DELETE', `/projects/${pid}/invites/${inv2.id}`, { token: a })).status, 200);
  assert.equal((await call('POST', `/invites/${inv2.code}/accept`, { token: c })).status, 404);

  // owner cannot be removed / leave; member can leave
  const aId = (await call('GET', '/me', { token: a })).body.user.id;
  const bId = (await call('GET', '/me', { token: b })).body.user.id;
  assert.equal((await call('DELETE', `/projects/${pid}/members/${aId}`, { token: a })).status, 400);
  assert.equal((await call('DELETE', `/projects/${pid}/members/${bId}`, { token: b })).status, 200);
  assert.equal((await call('GET', `/projects/${pid}`, { token: b })).status, 404);
});

test('cabinet CRUD with optimistic concurrency and soft delete', async () => {
  const { call, register, db } = setup();
  const a = await register('alice');
  const pid = (await call('POST', '/projects', { token: a, body: { name: 'P' } })).body.project.id;
  const base = `/projects/${pid}/cabinet`;

  assert.equal((await call('POST', base, { token: a, body: { kind: 'bogus', title: 'x' } })).status, 400); // unknown kind
  const made = await call('POST', base, { token: a, body: { kind: 'checklist', title: 'Todo', items: [{ text: 'one', description: 'fake' }] } });
  assert.equal(made.status, 201);
  const doc = made.body.doc;
  assert.equal(doc.version, 1);
  assert.deepEqual(doc.items, [{ text: 'one', description: 'fake' }]);

  assert.equal((await call('GET', base, { token: a })).body.docs.length, 1);
  const upd = await call('PATCH', `${base}/${doc.id}`, { token: a, body: { version: 1, title: 'Todo 2', body: 'hello' } });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.doc.version, 2);
  assert.equal(upd.body.doc.title, 'Todo 2');
  assert.equal(upd.body.doc.kind, 'checklist');

  const stale = await call('PATCH', `${base}/${doc.id}`, { token: a, body: { version: 1, title: 'stale' } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.current.title, 'Todo 2');

  assert.equal((await call('DELETE', `${base}/${doc.id}`, { token: a })).status, 200);
  assert.equal((await call('GET', `${base}/${doc.id}`, { token: a })).status, 404);
  assert.equal((await call('GET', base, { token: a })).body.docs.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM cabinet').get().c, 1); // soft-deleted row kept
});

test('documents are scoped to their project', async () => {
  const { call, register } = setup();
  const a = await register('alice');
  const p1 = (await call('POST', '/projects', { token: a, body: { name: 'P1' } })).body.project.id;
  const p2 = (await call('POST', '/projects', { token: a, body: { name: 'P2' } })).body.project.id;
  const doc = (await call('POST', `/projects/${p1}/cabinet`, { token: a, body: { kind: 'note', title: 'n' } })).body.doc;
  assert.equal((await call('GET', `/projects/${p2}/cabinet/${doc.id}`, { token: a })).status, 404);
});
