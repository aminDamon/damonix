'use strict';
// Phase 4 server gaps: client-supplied id, writable meta, 'qa' kind (+ the v4 table rebuild). Fake data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { openDb, migrate, MIGRATIONS } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');

function setup() {
  const db = openDb(':memory:');
  const app = buildApp({ db, config: loadConfig({}) });
  const call = async (method, url, { token, body } = {}) => {
    const res = await app.inject({ method, url, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() };
  };
  return { db, call };
}
async function project(call) {
  const a = (await call('POST', '/auth/register', { body: { username: 'alice', password: 'fake-password-1' } })).body.token;
  const pid = (await call('POST', '/projects', { token: a, body: { name: 'P' } })).body.project.id;
  return { a, pid };
}

test('create accepts a client id; a taken id (even soft-deleted, even in another project) is 409', async () => {
  const { call } = setup();
  const { a, pid } = await project(call);
  const pid2 = (await call('POST', '/projects', { token: a, body: { name: 'P2' } })).body.project.id;
  const r = await call('POST', `/projects/${pid}/cabinet`, { token: a, body: { id: 'doc-1', kind: 'note', title: 'N' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.doc.id, 'doc-1');
  assert.equal((await call('POST', `/projects/${pid}/cabinet`, { token: a, body: { id: 'doc-1', kind: 'note', title: 'N' } })).status, 409);
  assert.equal((await call('POST', `/projects/${pid2}/cabinet`, { token: a, body: { id: 'doc-1', kind: 'note', title: 'N' } })).status, 409);
  await call('DELETE', `/projects/${pid}/cabinet/doc-1`, { token: a });
  assert.equal((await call('POST', `/projects/${pid}/cabinet`, { token: a, body: { id: 'doc-1', kind: 'note', title: 'N' } })).status, 409);
  assert.equal((await call('POST', `/projects/${pid}/cabinet`, { token: a, body: { id: 'bad id!', kind: 'note', title: 'N' } })).status, 400);
});

test('meta is writable on create and patch', async () => {
  const { call } = setup();
  const { a, pid } = await project(call);
  const made = await call('POST', `/projects/${pid}/cabinet`, { token: a, body: { kind: 'article', title: 'A', meta: { articleMeta: { slug: 's' } } } });
  assert.deepEqual(made.body.doc.meta, { articleMeta: { slug: 's' } });
  const upd = await call('PATCH', `/projects/${pid}/cabinet/${made.body.doc.id}`, { token: a, body: { version: 1, meta: { attachments: [] } } });
  assert.deepEqual(upd.body.doc.meta, { attachments: [] });
});

test("kind 'qa' is accepted by the API and the DB", async () => {
  const { call, db } = setup();
  const { a, pid } = await project(call);
  const r = await call('POST', `/projects/${pid}/cabinet`, { token: a, body: { kind: 'qa', title: 'bug' } });
  assert.equal(r.status, 201);
  assert.equal(db.prepare("SELECT kind FROM cabinet WHERE id = ?").get(r.body.doc.id).kind, 'qa');
});

test('v4 rebuilds the cabinet table keeping rows and indexes', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (let i = 0; i < 3; i++) db.exec(typeof MIGRATIONS[i] === 'function' ? '' : MIGRATIONS[i]);
  MIGRATIONS[2](db);
  db.pragma('user_version = 3');
  db.prepare("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u1','a','A','x',1)").run();
  db.prepare("INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES ('p1','P','u1',1,1)").run();
  db.prepare("INSERT INTO cabinet (id, project_id, kind, title, created_by, created_at, updated_at, legacy_id, meta) VALUES ('c1','p1','note','T','u1',1,2,'L','{\"x\":1}')").run();
  assert.throws(() => db.prepare("INSERT INTO cabinet (id, project_id, kind, title, created_by, created_at, updated_at) VALUES ('c2','p1','qa','T','u1',1,2)").run());
  migrate(db);
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  const row = db.prepare("SELECT * FROM cabinet WHERE id = 'c1'").get();
  assert.equal(row.legacy_id, 'L');
  assert.equal(row.meta, '{"x":1}');
  db.prepare("INSERT INTO cabinet (id, project_id, kind, title, created_by, created_at, updated_at) VALUES ('c2','p1','qa','T','u1',1,2)").run();
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='cabinet'").all().map((r) => r.name);
  assert.ok(idx.includes('idx_cabinet_project') && idx.includes('idx_cabinet_legacy'));
  assert.doesNotThrow(() => MIGRATIONS[3](db)); // idempotent
});
