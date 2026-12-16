'use strict';
// Phase 2 migration: schema v2, dual-format password hashes, /migrate/account, /import, /migrate/summary.
// Fake data only; every test uses its own in-memory SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { openDb, MIGRATIONS } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { hashPassword, verifyPassword } = require('../src/auth');
const local = require('../../src/main/auth'); // the real local-app hash format

const PW = 'fake-password-1';
function mkLocal(pw, { N = 16384, r = 8, p = 1, keylen = 64 } = {}) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, keylen, { N, r, p, maxmem: 256 * N * r + (1 << 20) });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function setup(overrides = {}) {
  const db = openDb(':memory:');
  const app = buildApp({ db, config: { ...loadConfig({}), ...overrides } });
  const call = async (method, url, { token, body } = {}) => {
    const res = await app.inject({ method, url, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  };
  const register = async (username) => (await call('POST', '/auth/register', { body: { username, password: PW } })).body.token;
  const migrate = async (username = 'amin_fake', password = PW, passwordHash = mkLocal(password)) => {
    const r = await call('POST', '/migrate/account', { body: { username, password, passwordHash } });
    assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
    return r.body.migrationToken;
  };
  return { db, app, call, register, migrate };
}

const proj = { legacyId: 'local-proj-1', name: 'Fake Project' };

// ---------- schema v2 ----------
test('schema v2 adds legacy_id, meta and migration_tokens', () => {
  const { db } = setup();
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.ok(cols('cabinet').includes('legacy_id') && cols('cabinet').includes('meta'));
  assert.ok(cols('test_suites').includes('legacy_id'));
  assert.ok(cols('projects').includes('legacy_id'));
  assert.ok(cols('migration_tokens').includes('token_hash'));

  const t = Date.now();
  db.prepare("INSERT INTO users VALUES ('u1','u1','u1','x',?)").run(t);
  db.prepare("INSERT INTO projects (id,name,owner_id,created_at,updated_at) VALUES ('p1','P','u1',?,?)").run(t, t);
  const ins = (id, legacy) => db.prepare(`INSERT INTO cabinet (id,project_id,kind,title,legacy_id,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`).run(id, 'p1', 'note', 'n', legacy, 'u1', t, t);
  ins('c1', 'L1');
  assert.throws(() => ins('c2', 'L1'), /UNIQUE/);
  ins('c3', null); ins('c4', null); // native rows without a legacy id never collide
  assert.equal(db.prepare('SELECT meta FROM cabinet WHERE id = ?').get('c3').meta, '{}');
});

test('upgrades an existing v1 database to v2 without losing rows', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(MIGRATIONS[0]);
  db.pragma('user_version = 1');
  const t = Date.now();
  db.prepare("INSERT INTO users VALUES ('u1','u1','u1','x',?)").run(t);
  db.prepare("INSERT INTO projects (id,name,owner_id,created_at,updated_at) VALUES ('p1','P','u1',?,?)").run(t, t);
  db.prepare("INSERT INTO cabinet (id,project_id,kind,title,created_by,created_at,updated_at) VALUES ('c1','p1','note','keep','u1',?,?)").run(t, t);
  db.transaction(() => { db.exec(MIGRATIONS[1]); db.pragma('user_version = 2'); })();
  const row = db.prepare('SELECT * FROM cabinet').get();
  assert.equal(row.title, 'keep');
  assert.equal(row.legacy_id, null);
  assert.equal(row.meta, '{}');
});

// ---------- dual-format verifyPassword ----------
test('verifyPassword: server format still works', () => {
  const h = hashPassword(PW);
  assert.ok(h.split('$').length === 3);
  assert.equal(verifyPassword(PW, h), true);
  assert.equal(verifyPassword('wrong-password', h), false);
});

test('verifyPassword: local app format (real src/main/auth hash)', () => {
  const h = local.hashPassword(PW);
  assert.equal(h.split('$').length, 6);
  assert.equal(verifyPassword(PW, h), true);
  assert.equal(verifyPassword('wrong-password', h), false);
});

test('verifyPassword: N/r/p/keylen come from the string', () => {
  const h = mkLocal(PW, { N: 1024, r: 8, p: 2, keylen: 32 });
  assert.equal(verifyPassword(PW, h), true);
  assert.equal(verifyPassword('wrong-password', h), false);
  // tampering with the parameters changes the derived key
  assert.equal(verifyPassword(PW, h.replace('$1024$', '$2048$')), false);
  // larger N*r than Node's default 32 MiB maxmem still verifies (maxmem is derived from the params)
  assert.equal(verifyPassword(PW, mkLocal(PW, { N: 65536, r: 8, p: 1 })), true);
});

test('verifyPassword: malformed or out-of-bounds hashes are false, never throw', () => {
  const good = mkLocal(PW);
  const parts = good.split('$');
  const bad = [
    '', null, undefined, 'plaintext', 'bcrypt$a$b', 'scrypt$zz$zz', 'scrypt$abc', 'scrypt$12$34$56',
    [parts[0], '1000', parts[2], parts[3], parts[4], parts[5]].join('$'), // N not a power of 2
    [parts[0], String(1 << 17), parts[2], parts[3], parts[4], parts[5]].join('$'), // N above ceiling
    [parts[0], parts[1], '0', parts[3], parts[4], parts[5]].join('$'), // r = 0
    [parts[0], parts[1], parts[2], '99', parts[4], parts[5]].join('$'), // p above ceiling
    [parts[0], parts[1], parts[2], parts[3], '!!!', parts[5]].join('$'), // not base64
    [parts[0], parts[1], parts[2], parts[3], parts[4], ''].join('$'), // empty key
    [parts[0], parts[1], parts[2], parts[3], parts[4], Buffer.alloc(4096, 1).toString('base64')].join('$'), // key too long
  ];
  for (const b of bad) assert.equal(verifyPassword(PW, b), false, String(b));
  assert.equal(verifyPassword(undefined, good), false);
});

// ---------- /migrate/account ----------
test('/migrate/account creates the account keeping the local hash, and login works with it', async () => {
  const { call, db } = setup();
  const hash = mkLocal(PW);
  const r = await call('POST', '/migrate/account', { body: { username: 'amin_fake', password: PW, passwordHash: hash, displayName: 'Amin' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.created, true);
  assert.ok(r.body.migrationToken);
  assert.equal(r.body.user.password_hash, undefined);
  assert.equal(db.prepare('SELECT password_hash FROM users').get().password_hash, hash);
  // only the token hash is stored
  assert.equal(db.prepare('SELECT COUNT(*) c FROM migration_tokens WHERE token_hash = ?').get(r.body.migrationToken).c, 0);

  const login = await call('POST', '/auth/login', { body: { username: 'amin_fake', password: PW } });
  assert.equal(login.status, 200);

  // second run: same account, new token, no duplicate
  const again = await call('POST', '/migrate/account', { body: { username: 'amin_fake', password: PW, passwordHash: mkLocal(PW) } });
  assert.equal(again.status, 200);
  assert.equal(again.body.created, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM users').get().c, 1);
});

test('/migrate/account rejects a hash that does not match the password, wrong password, and closed registration', async () => {
  const { call, register } = setup();
  const b = (o) => ({ body: { username: 'amin_fake', password: PW, passwordHash: mkLocal(PW), ...o } });
  assert.equal((await call('POST', '/migrate/account', b({ passwordHash: mkLocal('other-password-9') }))).status, 401);
  assert.equal((await call('POST', '/migrate/account', b({ passwordHash: 'scrypt$junk' }))).status, 401);
  assert.equal((await call('POST', '/migrate/account', b({ username: 'x' }))).status, 400);
  assert.equal((await call('POST', '/migrate/account', { body: { username: 'amin_fake', password: PW } })).status, 400);

  // existing server account with a different password cannot be taken over by supplying its own hash
  await register('taken');
  assert.equal((await call('POST', '/migrate/account', b({ username: 'taken', password: 'other-password-9', passwordHash: mkLocal('other-password-9') }))).status, 401);

  const closed = setup({ openRegistration: false });
  assert.equal((await closed.call('POST', '/migrate/account', b({}))).status, 403);
});

test('migration tokens expire and are the only credential /import and /summary accept', async () => {
  const { call, db, register, migrate } = setup();
  assert.equal((await call('POST', '/import', { body: { project: proj } })).status, 401);
  assert.equal((await call('GET', '/migrate/summary')).status, 401);
  const session = await register('alice');
  assert.equal((await call('POST', '/import', { token: session, body: { project: proj } })).status, 401); // session token is not enough
  assert.equal((await call('GET', '/migrate/summary', { token: 'bogus' })).status, 401);

  const mt = await migrate();
  assert.equal((await call('GET', '/projects', { token: mt })).status, 401); // and it is not a session token
  assert.equal((await call('GET', '/migrate/summary', { token: mt })).status, 200);
  db.prepare('UPDATE migration_tokens SET expires_at = 1').run();
  assert.equal((await call('GET', '/migrate/summary', { token: mt })).status, 401);
});

// ---------- /import ----------
const cab = (o) => ({ id: 'c1', kind: 'note', title: 'A note', body: 'hello', createdBy: 'aminDamon', createdAt: 1700000000000, updatedAt: 1700000005000, ...o });

test('/import creates the project and imports docs with meta, items, owner as created_by, attachments skipped', async () => {
  const { call, db, migrate, register } = setup();
  const mt = await migrate();
  const owner = db.prepare('SELECT id FROM users').get().id;
  const res = await call('POST', '/import', { token: mt, body: {
    project: proj,
    cabinet: [
      cab({ id: 'n1', attachments: [{ id: 'a1', name: 'x.png', rel: 'x.png' }, { id: 'a2', name: 'y.png', rel: 'y.png' }] }),
      cab({ id: 'l1', kind: 'checklist', title: 'Todo', body: '', createdBy: 'emad', items: [{ text: 'one', description: 'fake', done: true }] }),
      cab({ id: 'ar1', kind: 'article', title: 'Post', body: '{"title":"t"}', articleMeta: { keywords: ['a', 'b'], wordCount: 3 } }),
    ],
    tests: [{ id: 't1', title: 'Flow A', data: { scenarios: [{ text: 's' }] }, createdAt: 1700000000000 }],
  } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.imported, { cabinet: 3 });
  assert.equal(res.body.attachmentsSkipped, 2);
  assert.deepEqual(res.body.skipped, []);
  assert.equal(res.body.project.created, true);
  assert.equal(res.body.project.legacyId, 'local-proj-1');

  // The migrating user is the project owner and the author of every row; the local author lives in meta.
  const pid = res.body.project.id;
  assert.equal(db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(pid).owner_id, owner);
  assert.equal(db.prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?").get(pid, owner).role, 'owner');
  const rows = db.prepare('SELECT * FROM cabinet WHERE project_id = ? ORDER BY legacy_id').all(pid);
  assert.equal(rows.length, 3);
  for (const r of rows) assert.equal(r.created_by, owner);
  const byLegacy = Object.fromEntries(rows.map((r) => [r.legacy_id, r]));
  assert.equal(JSON.parse(byLegacy.l1.meta).createdByLocal, 'emad');
  assert.deepEqual(JSON.parse(byLegacy.l1.items), [{ text: 'one', description: 'fake', done: true }]);
  assert.deepEqual(JSON.parse(byLegacy.ar1.meta).articleMeta, { keywords: ['a', 'b'], wordCount: 3 });
  assert.equal(byLegacy.n1.created_at, 1700000000000);
  assert.equal(byLegacy.n1.updated_at, 1700000005000);
  assert.equal(JSON.parse(byLegacy.n1.meta).attachments, undefined); // attachments are not stored
  // A legacy payload can still import cabinet docs without recreating Test data.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM test_suites').get().c, 0);

  // visible through the normal session API
  const login = await call('POST', '/auth/login', { body: { username: 'amin_fake', password: PW } });
  const list = await call('GET', `/projects/${pid}/cabinet`, { token: login.body.token });
  assert.equal(list.body.docs.length, 3);
  assert.equal(list.body.docs.find((d) => d.legacyId === 'ar1').meta.articleMeta.wordCount, 3);

  // summary
  const sum = await call('GET', '/migrate/summary', { token: mt });
  assert.equal(sum.body.projects.length, 1);
  assert.deepEqual(sum.body.projects[0].cabinet, { total: 3, byKind: { note: 1, checklist: 1, article: 1 } });
  assert.equal(Object.hasOwn(sum.body.projects[0], 'tests'), false);
  assert.equal((await call('GET', `/projects/${pid}/tests`, { token: login.body.token })).status, 404);
  assert.equal(sum.body.projects[0].legacyId, 'local-proj-1');
  // another user's migration does not see it
  const other = await migrate('bob_fake');
  assert.deepEqual((await call('GET', '/migrate/summary', { token: other })).body.projects, []);
  void register;
});

test('/import is idempotent through legacy_id (also for soft-deleted docs)', async () => {
  const { call, db, migrate } = setup();
  const mt = await migrate();
  const body = { project: proj, cabinet: [cab({ id: 'n1' }), cab({ id: 'n2', title: 'Two' })] };
  const first = await call('POST', '/import', { token: mt, body });
  assert.deepEqual(first.body.imported, { cabinet: 2 });

  // local edits after the first import must not clobber server edits: existing rows are left alone
  db.prepare("UPDATE cabinet SET title = 'edited on server' WHERE legacy_id = 'n1'").run();
  db.prepare("UPDATE cabinet SET deleted_at = 1 WHERE legacy_id = 'n2'").run();
  const second = await call('POST', '/import', { token: mt, body: { ...body, cabinet: [...body.cabinet, cab({ id: 'n3', title: 'Three' })] } });
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.imported, { cabinet: 1 });
  assert.deepEqual(second.body.existing, { cabinet: 2 });
  assert.equal(second.body.project.created, false);
  assert.equal(second.body.project.id, first.body.project.id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM cabinet').get().c, 3);
  assert.equal(db.prepare("SELECT title FROM cabinet WHERE legacy_id = 'n1'").get().title, 'edited on server');
});

test('/import rejects qa docs and malformed entries: the whole request, nothing written', async () => {
  const { call, db, migrate } = setup();
  const mt = await migrate();
  const post = (cabinet, extra = {}) => call('POST', '/import', { token: mt, body: { project: proj, cabinet, ...extra } });
  const qa = await post([cab({ id: 'ok1' }), cab({ id: 'q1', kind: 'qa', title: 'Problem report' })]);
  assert.equal(qa.status, 400);
  assert.match(qa.body.error, /qa/);
  assert.equal((await post([cab({ id: 'x', kind: 'reminder' })])).status, 400);
  assert.equal((await post([cab({ id: '' })])).status, 400);
  assert.equal((await post([cab({ id: 'x', title: '   ' })])).status, 400);
  assert.equal((await post([cab({ id: 'x', items: 'nope' })])).status, 400);
  assert.equal((await post([cab({ id: 'd' }), cab({ id: 'd' })])).status, 400);
  assert.equal((await call('POST', '/import', { token: mt, body: { cabinet: [] } })).status, 400); // no project target
  assert.equal((await call('POST', '/import', { token: mt, body: { project: proj, projectId: 'p', cabinet: [] } })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM cabinet').get().c, 0);
});

test('/import skips oversize docs into the skipped report instead of truncating', async () => {
  const { call, db, migrate } = setup();
  const mt = await migrate();
  const res = await call('POST', '/import', { token: mt, body: {
    project: proj,
    cabinet: [
      cab({ id: 'fine', body: 'x'.repeat(100000) }), // exactly at the limit is kept
      cab({ id: 'big-body', title: 'Big body', body: 'x'.repeat(100001) }),
      cab({ id: 'big-items', kind: 'checklist', title: 'Big items', items: Array.from({ length: 501 }, (_, i) => ({ text: `i${i}` })) }),
      cab({ id: 'big-json', kind: 'checklist', title: 'Big json', items: Array.from({ length: 100 }, () => ({ text: 'x', description: 'y'.repeat(6000) })) }),
      cab({ id: 'big-title', title: 'T'.repeat(301) }),
    ],
  } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.imported, { cabinet: 1 });
  assert.deepEqual(res.body.skipped.map((s) => s.legacyId).sort(), ['big-body', 'big-items', 'big-json', 'big-title']);
  for (const s of res.body.skipped) assert.ok(s.reason && s.title);
  assert.equal(db.prepare("SELECT length(body) l FROM cabinet WHERE legacy_id = 'fine'").get().l, 100000);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM cabinet WHERE legacy_id LIKE 'big-%'").get().c, 0);
  // a skipped doc is retried (not "existing") on a later import
  const again = await call('POST', '/import', { token: mt, body: { project: proj, cabinet: [cab({ id: 'big-body', title: 'Big body', body: 'short now' })] } });
  assert.deepEqual(again.body.imported, { cabinet: 1 });
});

test('/import into an existing projectId: owner only (404 for non-members, 403 for non-owner members)', async () => {
  const { call, db, register, migrate } = setup();
  const alice = await register('alice');
  const pid = (await call('POST', '/projects', { token: alice, body: { name: 'Alice P' } })).body.project.id;

  // an outsider, migrating under their own account
  const mt = await migrate('bob_fake');
  const out = await call('POST', '/import', { token: mt, body: { projectId: pid, cabinet: [cab()] } });
  assert.equal(out.status, 404);
  assert.equal((await call('POST', '/import', { token: mt, body: { projectId: 'no-such', cabinet: [cab()] } })).status, 404);

  // as an editor / viewer member
  const bob = db.prepare("SELECT id FROM users WHERE username = 'bob_fake'").get().id;
  db.prepare("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?,?,?,?)").run(pid, bob, 'editor', Date.now());
  assert.equal((await call('POST', '/import', { token: mt, body: { projectId: pid, cabinet: [cab()] } })).status, 403);
  db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(pid, bob);
  assert.equal((await call('POST', '/import', { token: mt, body: { projectId: pid, cabinet: [cab()] } })).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM cabinet').get().c, 0);

  // the owner may import into a natively created project
  const owner = await migrate('alice', PW, mkLocal(PW)); // alice already exists with PW: same account
  const ok = await call('POST', '/import', { token: owner, body: { projectId: pid, cabinet: [cab({ id: 'n9' })] } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.project.id, pid);
  assert.equal(ok.body.project.created, false);
  assert.equal(db.prepare("SELECT created_by FROM cabinet WHERE legacy_id = 'n9'").get().created_by,
    db.prepare("SELECT id FROM users WHERE username = 'alice'").get().id);
});

test('/import rolls back everything when it fails half-way', async () => {
  const { call, db, migrate } = setup();
  const mt = await migrate();
  // a trigger makes the 3rd insert blow up inside the transaction (after the project and 2 docs were written)
  db.exec(`CREATE TRIGGER boom BEFORE INSERT ON cabinet WHEN NEW.title = 'boom' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`);
  const res = await call('POST', '/import', { token: mt, body: {
    project: proj, cabinet: [cab({ id: 'a' }), cab({ id: 'b', title: 'B' }), cab({ id: 'c', title: 'boom' }), cab({ id: 'd', title: 'D' })],
  } });
  assert.equal(res.status, 500);
  assert.equal(res.body.error, 'internal error'); // the DB message is not leaked
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM project_members').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM cabinet').get().c, 0);

  // once the cause is gone the same import succeeds in full
  db.exec('DROP TRIGGER boom');
  const retry = await call('POST', '/import', { token: mt, body: { project: proj, cabinet: [cab({ id: 'a' }), cab({ id: 'c', title: 'boom' })] } });
  assert.deepEqual(retry.body.imported, { cabinet: 2 });
});

// ---------- rate limiting ----------
test('/migrate/account and /import are rate limited', async () => {
  const { call, migrate } = setup({ migrateRate: { windowMs: 60000, accountMax: 3, importMax: 2 } });
  const bad = () => call('POST', '/migrate/account', { body: { username: 'amin_fake', password: PW, passwordHash: mkLocal('other-password-9') } });
  assert.equal((await bad()).status, 401);
  assert.equal((await bad()).status, 401);
  const mt = await migrate(); // 3rd request in the window: allowed
  const blocked = await bad();
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) >= 1);
  assert.equal((await call('POST', '/migrate/account', { body: { username: 'amin_fake', password: PW, passwordHash: mkLocal(PW) } })).status, 429); // even a valid one

  assert.equal((await call('GET', '/migrate/summary', { token: mt })).status, 200);
  assert.equal((await call('POST', '/import', { token: mt, body: { project: proj } })).status, 200);
  const r = await call('POST', '/import', { token: mt, body: { project: proj } });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers['retry-after']) >= 1);
});
