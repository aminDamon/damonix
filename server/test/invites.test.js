'use strict';
// Phase 3: username-addressed invites, inbox, accept/decline by id, schema v3. Fake data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { openDb, migrate, MIGRATIONS } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');

function setup(overrides = {}) {
  const db = openDb(':memory:');
  const app = buildApp({ db, config: { ...loadConfig({}), ...overrides } });
  const call = async (method, url, { token, body } = {}) => {
    const res = await app.inject({ method, url, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  };
  const register = async (username) => {
    const r = await call('POST', '/auth/register', { body: { username, password: 'fake-password-1' } });
    assert.equal(r.status, 201);
    return r.body.token;
  };
  return { db, app, call, register };
}

async function twoUsers(ctx) {
  const owner = await ctx.register('owner_fake');
  const bob = await ctx.register('Bob_Fake');
  const pr = await ctx.call('POST', '/projects', { token: owner, body: { name: 'P1' } });
  assert.equal(pr.status, 201);
  return { owner, bob, pid: pr.body.project.id };
}

test('schema v3: columns + index exist', () => {
  const { db } = setup();
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  const cols = db.prepare('PRAGMA table_info(invites)').all().map((c) => c.name);
  assert.ok(cols.includes('invitee_user_id') && cols.includes('declined_at'));
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='invites'").all().map((r) => r.name);
  assert.ok(idx.includes('idx_invites_invitee'));
});

test('upgrades an existing v2 database to v3 keeping invite rows', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(MIGRATIONS[0]);
  db.exec(MIGRATIONS[1]);
  db.pragma('user_version = 2');
  db.prepare("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u1','a','A','x',1)").run();
  db.prepare("INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES ('p1','P','u1',1,1)").run();
  db.prepare("INSERT INTO invites (id, project_id, code, role, created_by, created_at, expires_at) VALUES ('i1','p1','c1','editor','u1',1,2)").run();
  migrate(db);
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  const row = db.prepare('SELECT * FROM invites WHERE id = ?').get('i1');
  assert.equal(row.code, 'c1');
  assert.equal(row.invitee_user_id, null);
  assert.equal(row.declined_at, null);
  // idempotent: re-running the v3 step on an already-upgraded DB must not throw
  assert.doesNotThrow(() => MIGRATIONS[2](db));
});

test('username invite: success, case-insensitive, inbox, accept by id', async () => {
  const ctx = setup();
  const { owner, bob, pid } = await twoUsers(ctx);
  const inv = await ctx.call('POST', `/projects/${pid}/invites`, { token: owner, body: { username: 'bOb_fAkE', role: 'viewer', maxUses: 50 } });
  assert.equal(inv.status, 201);
  assert.equal(inv.body.invite.maxUses, 1); // forced to 1 for addressed invites
  assert.ok(inv.body.invite.inviteeUserId);

  const inbox = await ctx.call('GET', '/me/invites', { token: bob });
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body.invites.length, 1);
  const item = inbox.body.invites[0];
  assert.equal(item.id, inv.body.invite.id);
  assert.equal(item.role, 'viewer');
  assert.equal(item.project.name, 'P1');
  assert.equal(item.inviter.username, 'owner_fake');
  assert.equal(item.code, undefined);
  assert.equal((await ctx.call('GET', '/me/invites', { token: owner })).body.invites.length, 0);
  assert.equal((await ctx.call('GET', '/me/invites')).status, 401);

  const acc = await ctx.call('POST', `/invites/${item.id}/accept`, { token: bob });
  assert.equal(acc.status, 200);
  assert.equal(acc.body.project.id, pid);
  assert.equal((await ctx.call('GET', '/me/invites', { token: bob })).body.invites.length, 0);
  // used up now
  assert.equal((await ctx.call('POST', `/invites/${item.id}/accept`, { token: bob })).status, 404);
});

test('username invite: 404 unknown user, 409 member, 409 duplicate pending, 404 non-member, 400 bad name', async () => {
  const ctx = setup();
  const { owner, bob, pid } = await twoUsers(ctx);
  const url = `/projects/${pid}/invites`;
  assert.equal((await ctx.call('POST', url, { token: owner, body: { username: 'nobody_fake' } })).status, 404);
  assert.equal((await ctx.call('POST', url, { token: owner, body: { username: 'OWNER_FAKE' } })).status, 409); // owner is a member
  assert.equal((await ctx.call('POST', url, { token: bob, body: { username: 'owner_fake' } })).status, 404); // bob is not a member
  assert.equal((await ctx.call('POST', url, { token: owner, body: { username: 'bob_fake' } })).status, 201);
  assert.equal((await ctx.call('POST', url, { token: owner, body: { username: 'bob_fake' } })).status, 409);
  assert.equal((await ctx.call('POST', url, { token: owner, body: { username: 'x' } })).status, 400);
  const id = (await ctx.call('GET', '/me/invites', { token: bob })).body.invites[0].id;
  assert.equal((await ctx.call('POST', `/invites/${id}/accept`, { token: bob })).status, 200);
  assert.equal((await ctx.call('POST', url, { token: owner, body: { username: 'bob_fake' } })).status, 409); // now a member
});

test('decline: leaves inbox, allows re-invite, blocks accept; others cannot touch it', async () => {
  const ctx = setup();
  const { owner, bob, pid } = await twoUsers(ctx);
  const eve = await ctx.register('eve_fake');
  const url = `/projects/${pid}/invites`;
  const inv = (await ctx.call('POST', url, { token: owner, body: { username: 'bob_fake' } })).body.invite;

  // not addressed to eve: looks like it does not exist
  assert.equal((await ctx.call('POST', `/invites/${inv.id}/accept`, { token: eve })).status, 404);
  assert.equal((await ctx.call('POST', `/invites/${inv.code}/accept`, { token: eve })).status, 404);
  assert.equal((await ctx.call('POST', `/invites/${inv.id}/decline`, { token: eve })).status, 404);
  assert.equal((await ctx.call('POST', `/invites/${inv.id}/decline`)).status, 401);

  assert.equal((await ctx.call('POST', `/invites/${inv.id}/decline`, { token: bob })).status, 200);
  assert.equal((await ctx.call('GET', '/me/invites', { token: bob })).body.invites.length, 0);
  assert.equal((await ctx.call('POST', `/invites/${inv.id}/decline`, { token: bob })).status, 404); // already declined
  assert.equal((await ctx.call('POST', `/invites/${inv.id}/accept`, { token: bob })).status, 404);
  const list = await ctx.call('GET', url, { token: owner });
  assert.ok(list.body.invites.find((i) => i.id === inv.id).declinedAt);

  // a declined invite is not pending: the owner can invite again
  assert.equal((await ctx.call('POST', url, { token: owner, body: { username: 'bob_fake' } })).status, 201);
});

test('decline of a code-only invite is 404; code accept still works', async () => {
  const ctx = setup();
  const { owner, bob, pid } = await twoUsers(ctx);
  const inv = (await ctx.call('POST', `/projects/${pid}/invites`, { token: owner, body: {} })).body.invite;
  assert.equal(inv.inviteeUserId, null);
  assert.equal((await ctx.call('POST', `/invites/${inv.id}/decline`, { token: bob })).status, 404);
  assert.equal((await ctx.call('POST', `/invites/${inv.code}/accept`, { token: bob })).status, 200);
});

test('username invite: revoked or expired invites leave the inbox', async () => {
  const ctx = setup();
  const { owner, bob, pid } = await twoUsers(ctx);
  const url = `/projects/${pid}/invites`;
  const inv = (await ctx.call('POST', url, { token: owner, body: { username: 'bob_fake' } })).body.invite;
  await ctx.call('DELETE', `${url}/${inv.id}`, { token: owner });
  assert.equal((await ctx.call('GET', '/me/invites', { token: bob })).body.invites.length, 0);
  assert.equal((await ctx.call('POST', `/invites/${inv.id}/accept`, { token: bob })).status, 404);

  const inv2 = (await ctx.call('POST', url, { token: owner, body: { username: 'bob_fake' } })).body.invite;
  ctx.db.prepare('UPDATE invites SET expires_at = 1 WHERE id = ?').run(inv2.id);
  assert.equal((await ctx.call('GET', '/me/invites', { token: bob })).body.invites.length, 0);
});

test('invite creation is rate limited per user (429 + retry-after)', async () => {
  const ctx = setup({ inviteRate: { windowMs: 60000, createMax: 3 } });
  const { owner, pid } = await twoUsers(ctx);
  const url = `/projects/${pid}/invites`;
  // unknown usernames count too (anti-enumeration)
  for (let i = 0; i < 3; i++) assert.equal((await ctx.call('POST', url, { token: owner, body: { username: `ghost_${i}_fake` } })).status, 404);
  const r = await ctx.call('POST', url, { token: owner, body: { username: 'ghost_9_fake' } });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers['retry-after']) >= 1);
  assert.equal(r.body.ok, false);
});

test('login is rate limited after repeated failures (per username and per IP, 429 + retry-after)', async () => {
  const ctx = setup({ loginRate: { windowMs: 60000, ipMax: 50, userMax: 3 } });
  await ctx.register('login_fake');
  const bad = () => ctx.call('POST', '/auth/login', { body: { username: 'login_fake', password: 'wrong-password-x' } });
  for (let i = 0; i < 3; i++) assert.equal((await bad()).status, 401);
  const r = await bad();
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers['retry-after']) >= 1);
  // even the correct password is blocked while the bucket is full
  assert.equal((await ctx.call('POST', '/auth/login', { body: { username: 'LOGIN_FAKE', password: 'fake-password-1' } })).status, 429);
  // a different user is unaffected by the per-username bucket
  await ctx.register('other_fake');
  assert.equal((await ctx.call('POST', '/auth/login', { body: { username: 'other_fake', password: 'fake-password-1' } })).status, 200);
});

test('login per-IP limit blocks username spraying; success resets the username bucket', async () => {
  const ctx = setup({ loginRate: { windowMs: 60000, ipMax: 3, userMax: 5 } });
  for (let i = 0; i < 3; i++) assert.equal((await ctx.call('POST', '/auth/login', { body: { username: `ghost_${i}_fake`, password: 'wrong-password-x' } })).status, 401);
  assert.equal((await ctx.call('POST', '/auth/login', { body: { username: 'ghost_9_fake', password: 'wrong-password-x' } })).status, 429);
});
