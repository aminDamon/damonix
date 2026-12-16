// Phase 4: local-vs-server storage adapters for CabinetStore (bindings, mappers, remote backend against a
// REAL server instance with a temp DB, QA stays local, no leaks between a local and a bound project). Fake data only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CabinetStore = require('../src/main/cabinet-store');
const Bindings = require('../src/main/storage/bindings');
const { MemoryCredentials } = require('../src/main/storage/credentials');
const { ServerError } = require('../src/main/storage/server-client');
const { cabinetToRemote, cabinetFromRemote } = require('../src/main/storage/backends');
const { openDb } = require('../server/src/db');
const { buildApp } = require('../server/src/app');
const { loadConfig } = require('../server/src/config');

const mem = () => { const d = {}; return { get: (k) => d[k], set: (k, v) => { d[k] = v; }, dump: () => d }; };
const LOCAL = 'C:\\local.proj';
const SHARED = 'C:\\shared.proj';

// ── bindings ──
test('bindings: unmapped path is local; bind -> server; unbind -> local again', () => {
  const store = mem();
  const b = new Bindings(store);
  assert.deepStrictEqual(b.resolve(SHARED), { mode: 'local' });
  b.bind(SHARED, { serverUrl: 'https://srv.example/', projectId: 'p1', role: 'viewer' });
  assert.deepStrictEqual(b.resolve(SHARED), { mode: 'server', serverUrl: 'https://srv.example', projectId: 'p1', role: 'viewer' });
  assert.deepStrictEqual(b.resolve(LOCAL), { mode: 'local' }); // other paths are untouched
  assert.deepStrictEqual(store.get('sharedProjects'), { [SHARED]: { serverUrl: 'https://srv.example', projectId: 'p1', role: 'viewer' } });
  assert.deepStrictEqual(b.paths(), [SHARED]);
  assert.strictEqual(b.unbind(SHARED), true);
  assert.strictEqual(b.unbind(SHARED), false);
  assert.deepStrictEqual(b.resolve(SHARED), { mode: 'local' });
});

test('bindings: validation and odd path names', () => {
  const b = new Bindings(mem());
  assert.throws(() => b.bind(SHARED, { serverUrl: 'ftp://x', projectId: 'p' }), /http/);
  assert.throws(() => b.bind(SHARED, { serverUrl: 'http://x', projectId: '' }), /projectId/);
  assert.throws(() => b.bind(SHARED, { serverUrl: 'http://x', projectId: 'p', role: 'god' }), /role/);
  assert.throws(() => b.bind('', { serverUrl: 'http://x', projectId: 'p' }), /projectPath/);
  b.bind('/a.b/c:d', { serverUrl: 'http://x', projectId: 'p' }); // dots/colons in the key are fine (whole map is stored)
  assert.strictEqual(b.resolve('/a.b/c:d').mode, 'server');
  assert.strictEqual(b.resolve('__proto__').mode, 'local');
  assert.strictEqual(b.resolve('toString').mode, 'local');
});

// ── mappers ──
test('mapper round-trip keeps every cabinet doc field', () => {
  const docs = [
    { id: 'a1', kind: 'checklist', title: 'T', body: 'b', items: [{ id: 'i', text: 'x', done: false, doneAt: null, dueAt: 5, assign: { agent: 'coding', state: 'running' }, description: 'd', priority: 'high', tags: ['k'] }], attachments: [], createdBy: 'coding', createdAt: 11, updatedAt: 22 },
    { id: 'a2', kind: 'note', title: 'N', body: '', items: [], attachments: [{ id: 'x', name: 'f.png', rel: 'a/f.png', addedAt: 3 }], createdBy: 'user', createdAt: 1, updatedAt: 2 },
    { id: 'a3', kind: 'article', title: 'A', body: '{"x":1}', items: [], attachments: [], createdBy: 'blog', createdAt: 7, updatedAt: 8, articleMeta: { slug: 's', metaDescription: 'm', keywords: ['k'], wordCount: 3 } },
  ];
  for (const doc of docs) {
    const body = cabinetToRemote(doc);
    assert.strictEqual(body.id, doc.id);
    assert.ok(!('remoteVersion' in body.meta) && !('updatedAt' in body.meta));
    const row = { id: body.id, kind: body.kind, title: body.title, body: body.body, items: body.items, meta: JSON.parse(JSON.stringify(body.meta)), version: 4, createdAt: 999, updatedAt: doc.updatedAt };
    assert.deepStrictEqual(cabinetFromRemote(row), { ...doc, remoteVersion: 4 });
  }
});

// ── remote backend against a real server ──
async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-storage-'));
  const db = openDb(path.join(dir, 'test.db'));
  const app = buildApp({ db, config: loadConfig({}) });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const http = async (method, p, { token, body } = {}) => {
    const res = await fetch(url + p, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const user = async (name) => {
    const r = await http('POST', '/auth/register', { body: { username: name, password: 'fake-password-1' } });
    return { token: r.body.token, id: r.body.user.id };
  };
  const close = async () => { await app.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { url, db, http, user, close };
}

/** Fresh server + owner + project + stores bound to it. `fetchImpl` can wrap fetch to inject races / count calls. */
async function world({ fetchImpl, role = 'owner', as } = {}) {
  const srv = await startServer();
  const owner = await srv.user('alice');
  const pid = (await srv.http('POST', '/projects', { token: owner.token, body: { name: 'Shared' } })).body.project.id;
  let who = owner;
  if (as === 'viewer') {
    who = await srv.user('bob');
    srv.db.prepare("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?,?,'viewer',1)").run(pid, who.id);
  }
  const store = mem();
  const bindings = new Bindings(store);
  bindings.bind(SHARED, { serverUrl: srv.url, projectId: pid, role: as === 'viewer' ? 'viewer' : role });
  const credentials = new MemoryCredentials({ [srv.url]: who.token });
  const opts = { bindings, credentials, fetchImpl };
  return { srv, owner, pid, store, bindings, cabinet: new CabinetStore(store, opts) };
}

test('remote cabinet: create / list / patch / delete go through the server', async () => {
  const w = await world();
  try {
    const doc = await w.cabinet.create(SHARED, { kind: 'checklist', title: 'Todo', items: [{ text: 'one', priority: 'high' }] }, 'coding');
    assert.ok(doc.remoteVersion >= 1);
    const rows = w.srv.db.prepare('SELECT * FROM cabinet WHERE project_id = ?').all(w.pid);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].id, doc.id); // client-supplied id kept
    assert.strictEqual(JSON.parse(rows[0].items)[0].priority, 'high');
    assert.strictEqual(JSON.parse(rows[0].meta).createdBy, 'coding');

    const upd = await w.cabinet.updateDoc(SHARED, doc.id, { title: 'Todo 2', body: 'hello' });
    assert.strictEqual(upd.title, 'Todo 2');
    assert.ok(upd.remoteVersion > doc.remoteVersion);
    const withItem = await w.cabinet.addItem(SHARED, doc.id, { text: 'two' });
    assert.deepStrictEqual(withItem.items.map((i) => i.text), ['one', 'two']);
    assert.strictEqual(w.srv.db.prepare('SELECT title, body FROM cabinet WHERE id = ?').get(doc.id).body, 'hello');

    const listed = await w.cabinet.list(SHARED);
    assert.strictEqual(listed.length, 1);
    assert.strictEqual(listed[0].items.length, 2);
    assert.match(await w.cabinet.index(SHARED), /Todo 2/);

    await w.cabinet.deleteDoc(SHARED, doc.id);
    assert.deepStrictEqual(await w.cabinet.list(SHARED), []);
    assert.ok(w.srv.db.prepare('SELECT deleted_at FROM cabinet WHERE id = ?').get(doc.id).deleted_at); // soft delete
  } finally { await w.srv.close(); }
});

test('remote cabinet: a 409 (someone else changed the doc) is retried on fresh data and succeeds', async () => {
  let raced = 0;
  const fetchImpl = async (url, init) => {
    // The first PATCH of the test: before it goes out, another client changes the same doc, so our version is stale.
    if (init.method === 'PATCH' && !raced) {
      raced++;
      const cur = await (await fetch(url, { headers: init.headers })).json();
      const r = await fetch(url, { method: 'PATCH', headers: init.headers, body: JSON.stringify({ version: cur.doc.version, title: 'Renamed elsewhere' }) });
      assert.strictEqual(r.status, 200);
    }
    return fetch(url, init);
  };
  const w = await world({ fetchImpl });
  try {
    const doc = await w.cabinet.create(SHARED, { kind: 'checklist', title: 'Todo' });
    const after = await w.cabinet.addItem(SHARED, doc.id, { text: 'mine' });
    assert.strictEqual(raced, 1);
    assert.strictEqual(after.title, 'Renamed elsewhere'); // the other client's change survived (retry re-read it)
    assert.deepStrictEqual(after.items.map((i) => i.text), ['mine']); // and ours was applied on top
    const row = w.srv.db.prepare('SELECT title, items FROM cabinet WHERE id = ?').get(doc.id);
    assert.strictEqual(row.title, 'Renamed elsewhere');
    assert.strictEqual(JSON.parse(row.items).length, 1);
  } finally { await w.srv.close(); }
});

test('remote cabinet: a conflict that never resolves gives up with a CONFLICT error', async () => {
  const fetchImpl = async (url, init) => {
    if (init.method === 'PATCH') return new Response(JSON.stringify({ ok: false, error: 'version conflict' }), { status: 409 });
    return fetch(url, init);
  };
  const w = await world({ fetchImpl });
  try {
    const doc = await w.cabinet.create(SHARED, { kind: 'note', title: 'N' });
    await assert.rejects(() => w.cabinet.updateDoc(SHARED, doc.id, { title: 'x' }), (e) => e.code === 'CONFLICT');
  } finally { await w.srv.close(); }
});

test('remote: a viewer can read but every write is refused with 403', async () => {
  const w = await world({ as: 'viewer' });
  try {
    const owner = w.owner;
    const made = await w.srv.http('POST', `/projects/${w.pid}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'Owner note' } });
    assert.strictEqual(made.status, 201);
    const docs = await w.cabinet.list(SHARED);
    assert.deepStrictEqual(docs.map((d) => d.title), ['Owner note']);
    await assert.rejects(() => w.cabinet.create(SHARED, { kind: 'note', title: 'nope' }), (e) => e instanceof ServerError && e.status === 403);
    await assert.rejects(() => w.cabinet.updateDoc(SHARED, docs[0].id, { title: 'nope' }), (e) => e instanceof ServerError && e.status === 403);
    assert.strictEqual(w.srv.db.prepare('SELECT COUNT(*) c FROM cabinet').get().c, 1);
  } finally { await w.srv.close(); }
});

test('remote cabinet: QA docs stay local and never reach the server', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([init.method, url]); return fetch(url, init); };
  const w = await world({ fetchImpl });
  try {
    const qa = await w.cabinet.create(SHARED, { kind: 'qa', title: 'Bug report', items: [{ text: 'crash', description: 'secret details' }] }, 'user');
    assert.strictEqual(qa.kind, 'qa');
    await w.cabinet.addItem(SHARED, qa.id, { text: 'second bug' });
    const note = await w.cabinet.create(SHARED, { kind: 'note', title: 'Shared note' }, 'user');

    // server: only the note
    const rows = w.srv.db.prepare('SELECT kind, title, items, meta FROM cabinet').all();
    assert.deepStrictEqual(rows.map((r) => r.kind), ['note']);
    assert.ok(!JSON.stringify(rows).includes('secret details') && !JSON.stringify(rows).includes('second bug'));
    // no request carried QA content (POST/PATCH bodies are only for the note)
    assert.strictEqual(calls.filter(([m]) => m === 'POST').length, 1);
    // local store: only the QA doc (the non-QA doc is not duplicated locally)
    assert.deepStrictEqual(w.store.get('cabinet')[SHARED].map((d) => d.kind), ['qa']);
    // the app still sees both; agents (find/index) never see QA
    const all = await w.cabinet.list(SHARED);
    assert.deepStrictEqual(all.map((d) => d.kind).sort(), ['note', 'qa']);
    assert.strictEqual(await w.cabinet.find(SHARED, qa.id), null);
    assert.ok(!(await w.cabinet.index(SHARED)).includes('Bug report'));
    // deleting the shared note leaves the QA doc alone
    await w.cabinet.deleteDoc(SHARED, note.id);
    assert.deepStrictEqual((await w.cabinet.list(SHARED)).map((d) => d.kind), ['qa']);
  } finally { await w.srv.close(); }
});

test('a local project and a bound project never leak into each other', async () => {
  const w = await world();
  try {
    const lc = await w.cabinet.create(LOCAL, { kind: 'note', title: 'local only' });
    const sc = await w.cabinet.create(SHARED, { kind: 'note', title: 'shared only' });

    assert.deepStrictEqual((await w.cabinet.list(LOCAL)).map((d) => d.id), [lc.id]);
    assert.deepStrictEqual((await w.cabinet.list(SHARED)).map((d) => d.id), [sc.id]);
    // electron-store holds the local project only
    assert.deepStrictEqual(Object.keys(w.store.get('cabinet')), [LOCAL]);
    // the server holds the bound project only
    assert.deepStrictEqual(w.srv.db.prepare('SELECT title FROM cabinet').all().map((r) => r.title), ['shared only']);

    // unbinding returns to local storage: the (never-synced) local view is empty, server data is untouched
    w.bindings.unbind(SHARED);
    assert.deepStrictEqual(await w.cabinet.list(SHARED), []);
    assert.strictEqual(w.srv.db.prepare('SELECT COUNT(*) c FROM cabinet WHERE deleted_at IS NULL').get().c, 1);
  } finally { await w.srv.close(); }
});

test('local projects never touch the network, and concurrent local writes are not lost', async () => {
  const fetchImpl = async () => { throw new Error('network must not be used for local projects'); };
  const store = mem();
  const cs = new CabinetStore(store, { fetchImpl });
  const doc = await cs.create(LOCAL, { kind: 'checklist', title: 't' });
  await Promise.all(Array.from({ length: 10 }, (_, i) => cs.addItem(LOCAL, doc.id, { text: `item ${i}` })));
  assert.strictEqual((await cs.list(LOCAL))[0].items.length, 10);
});
