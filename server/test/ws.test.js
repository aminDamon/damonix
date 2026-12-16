'use strict';
// Phase 5: WebSocket live sync + instant revoke. Fake data only, in-memory SQLite, real socket on port 0.
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { openDb } = require('../src/db');
const { buildApp } = require('../src/app');
const { loadConfig } = require('../src/config');

async function setup(overrides = {}) {
  const db = openDb(':memory:');
  const app = buildApp({ db, config: { ...loadConfig({}), ...overrides } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const port = app.server.address().port;
  const sockets = [];

  const call = async (method, url, { token, body } = {}) => {
    const res = await app.inject({ method, url, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.json() };
  };
  const register = async (username) => {
    const r = await call('POST', '/auth/register', { body: { username, password: 'fake-password-1' } });
    assert.equal(r.status, 201);
    return { token: r.body.token, id: r.body.user.id };
  };

  // Client with an inbox: next(pred) resolves with the first (queued or future) message matching pred.
  const connect = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws);
    const inbox = [];
    const waiters = [];
    let closed = null;
    const closeWaiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      const i = waiters.findIndex((w) => w.pred(m));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(m); else inbox.push(m);
    });
    ws.on('close', (code) => { closed = code; closeWaiters.splice(0).forEach((r) => r(code)); });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const timeout = (ms, what) => new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout waiting for ${what}`)), ms));
    return {
      ws,
      send: (o) => ws.send(JSON.stringify(o)),
      next: (pred = () => true, ms = 2000) => {
        const i = inbox.findIndex(pred);
        if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
        return Promise.race([new Promise((resolve) => waiters.push({ pred, resolve })), timeout(ms, 'message')]);
      },
      // Assert nothing matching arrives within ms.
      quiet: async (pred = () => true, ms = 250) => {
        await new Promise((r) => setTimeout(r, ms));
        assert.deepEqual(inbox.filter(pred), []);
      },
      closed: (ms = 2000) => (closed !== null ? Promise.resolve(closed)
        : Promise.race([new Promise((r) => closeWaiters.push(r)), timeout(ms, 'close')])),
    };
  };
  const login = async (token) => {
    const c = await connect();
    c.send({ type: 'auth', token });
    assert.equal((await c.next()).type, 'authed');
    return c;
  };
  const subscribed = async (token, pid) => {
    const c = await login(token);
    c.send({ type: 'subscribe', projectId: pid });
    const m = await c.next();
    assert.equal(m.type, 'subscribed');
    return c;
  };
  const cleanup = async () => { for (const s of sockets) s.terminate(); await app.close(); db.close(); };

  // owner + editor member of one project
  const world = async (editorRole = 'editor') => {
    const owner = await register('owner1');
    const other = await register('other1');
    const pid = (await call('POST', '/projects', { token: owner.token, body: { name: 'P' } })).body.project.id;
    const inv = (await call('POST', `/projects/${pid}/invites`, { token: owner.token, body: { role: editorRole } })).body.invite;
    assert.equal((await call('POST', `/invites/${inv.code}/accept`, { token: other.token })).status, 200);
    return { owner, other, pid };
  };
  return { db, app, call, register, connect, login, subscribed, cleanup, world };
}

const isEvent = (m) => m.type === 'event';

test('auth: must send a valid token first; bad token / bad first message / timeout close with 4401', async () => {
  const t = await setup({ wsAuthTimeoutMs: 150 });
  try {
    const u = await t.register('alice');

    const bad = await t.connect();
    bad.send({ type: 'auth', token: 'bogus' });
    assert.equal((await bad.next()).type, 'error');
    assert.equal(await bad.closed(), 4401);

    const noAuth = await t.connect();
    noAuth.send({ type: 'subscribe', projectId: 'x' });
    assert.equal(await noAuth.closed(), 4401);

    const silent = await t.connect(); // never authenticates
    assert.equal(await silent.closed(), 4401);

    const ok = await t.login(u.token);
    ok.send({ type: 'ping' });
    assert.equal((await ok.next()).type, 'pong');
    await new Promise((r) => setTimeout(r, 300)); // past the auth timeout: an authed socket stays open
    assert.equal(ok.ws.readyState, WebSocket.OPEN);
  } finally { await t.cleanup(); }
});

test('subscribe: non-member gets the same "not found" as REST; member gets role', async () => {
  const t = await setup();
  try {
    const { owner, pid } = await t.world();
    const stranger = await t.register('stranger');
    const c = await t.login(stranger.token);
    c.send({ type: 'subscribe', projectId: pid });
    const err = await c.next();
    assert.equal(err.type, 'error');
    assert.equal(err.error, 'project not found');
    const bogus = await t.call('GET', `/projects/${pid}`, { token: stranger.token });
    assert.equal(bogus.status, 404);
    c.send({ type: 'subscribe', projectId: 'does-not-exist' });
    assert.equal((await c.next()).error, err.error); // existing and missing projects look the same
    await c.quiet(isEvent);

    const o = await t.login(owner.token);
    o.send({ type: 'subscribe', projectId: pid });
    const s = await o.next();
    assert.deepEqual([s.type, s.role], ['subscribed', 'owner']);
  } finally { await t.cleanup(); }
});

for (const [resource, createBody, patchBody] of [
  ['cabinet', { kind: 'note', title: 'N1', body: 'hi' }, { title: 'N2' }],
]) {
  test(`live sync: two subscribed users see ${resource} create/update/delete without refresh`, async () => {
    const t = await setup();
    try {
      const { owner, other, pid } = await t.world();
      const a = await t.subscribed(owner.token, pid);
      const b = await t.subscribed(other.token, pid);

      const created = await t.call('POST', `/projects/${pid}/${resource}`, { token: owner.token, body: createBody });
      assert.equal(created.status, 201);
      const id = created.body.doc.id;
      for (const c of [a, b]) {
        const e = await c.next(isEvent);
        assert.deepEqual(e, { type: 'event', projectId: pid, resource, op: 'create', id, version: 1, by: owner.id });
      }

      // the second user (editor) edits; both sides are told, and the event carries no document body
      const upd = await t.call('PATCH', `/projects/${pid}/${resource}/${id}`, { token: other.token, body: { ...patchBody, version: 1 } });
      assert.equal(upd.status, 200);
      for (const c of [a, b]) {
        const e = await c.next(isEvent);
        assert.deepEqual(e, { type: 'event', projectId: pid, resource, op: 'update', id, version: 2, by: other.id });
      }

      assert.equal((await t.call('DELETE', `/projects/${pid}/${resource}/${id}`, { token: owner.token })).status, 200);
      for (const c of [a, b]) {
        const e = await c.next(isEvent);
        assert.deepEqual(e, { type: 'event', projectId: pid, resource, op: 'delete', id, version: 3, by: owner.id });
      }

      // failed writes (version conflict, validation) must not emit anything
      const conflict = await t.call('POST', `/projects/${pid}/${resource}`, { token: owner.token, body: { nope: 1 } });
      assert.equal(conflict.status, 400);
      await a.quiet(isEvent);
    } finally { await t.cleanup(); }
  });
}

test('events are scoped to the project channel', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world();
    const p2 = (await t.call('POST', '/projects', { token: owner.token, body: { name: 'P2' } })).body.project.id;
    const onP1 = await t.subscribed(other.token, pid);
    await t.call('POST', `/projects/${p2}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'x' } });
    await onP1.quiet(isEvent);
  } finally { await t.cleanup(); }
});

test('revoke: removed member is told, gets no more events, and REST returns 404', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world();
    const a = await t.subscribed(owner.token, pid);
    const b = await t.subscribed(other.token, pid);

    const r = await t.call('DELETE', `/projects/${pid}/members/${other.id}`, { token: owner.token });
    assert.equal(r.status, 200);
    assert.deepEqual(await b.next((m) => m.type === 'revoked'), { type: 'revoked', projectId: pid });
    const me = await a.next((m) => m.type === 'event' && m.resource === 'members');
    assert.deepEqual([me.op, me.id], ['delete', other.id]);

    await t.call('POST', `/projects/${pid}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'after' } });
    await a.next(isEvent); // owner still sees it
    await b.quiet((m) => m.type !== 'pong');
    assert.equal((await t.call('GET', `/projects/${pid}/cabinet`, { token: other.token })).status, 404);
    assert.equal((await t.call('POST', `/projects/${pid}/cabinet`, { token: other.token, body: { kind: 'note', title: 'x' } })).status, 404);

    // and cannot re-subscribe
    b.send({ type: 'subscribe', projectId: pid });
    assert.equal((await b.next()).error, 'project not found');
  } finally { await t.cleanup(); }
});

test('revoke: a member who leaves is kicked too', async () => {
  const t = await setup();
  try {
    const { other, pid } = await t.world();
    const b = await t.subscribed(other.token, pid);
    assert.equal((await t.call('DELETE', `/projects/${pid}/members/${other.id}`, { token: other.token })).status, 200);
    assert.equal((await b.next((m) => m.type === 'revoked')).projectId, pid);
  } finally { await t.cleanup(); }
});

test('revoke race: membership deleted behind the hub is caught at send time', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world();
    const b = await t.subscribed(other.token, pid);
    // remove the member directly in the DB (no hub.kick), then broadcast: the send-time check must catch it
    t.db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(pid, other.id);
    await t.call('POST', `/projects/${pid}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'secret' } });
    assert.equal((await b.next((m) => m.type === 'revoked')).projectId, pid);
    await b.quiet(isEvent);
    assert.equal(t.app.hub.stats().channels, 0);
  } finally { await t.cleanup(); }
});

test('revoking an invite notifies the project (owner UI) without touching members', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world();
    const a = await t.subscribed(owner.token, pid);
    const inv = (await t.call('POST', `/projects/${pid}/invites`, { token: owner.token, body: {} })).body.invite;
    const created = await a.next(isEvent);
    assert.deepEqual([created.resource, created.op, created.sub], ['members', 'create', 'invite']);
    assert.equal((await t.call('DELETE', `/projects/${pid}/invites/${inv.id}`, { token: owner.token })).status, 200);
    const e = await a.next(isEvent);
    assert.deepEqual([e.resource, e.op, e.sub, e.id], ['members', 'delete', 'invite', inv.id]);
    assert.equal((await t.call('GET', `/projects/${pid}`, { token: other.token })).status, 200); // still a member
  } finally { await t.cleanup(); }
});

test('role change: user gets {type:"role"}; downgraded editor can no longer write (403) but keeps receiving events', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world();
    const a = await t.subscribed(owner.token, pid);
    const b = await t.subscribed(other.token, pid);

    assert.equal((await t.call('PATCH', `/projects/${pid}/members/${other.id}`, { token: owner.token, body: { role: 'viewer' } })).status, 200);
    assert.deepEqual(await b.next((m) => m.type === 'role'), { type: 'role', projectId: pid, role: 'viewer' });
    const upd = await a.next((m) => m.type === 'event');
    assert.deepEqual([upd.resource, upd.op, upd.id], ['members', 'update', other.id]);
    await a.quiet((m) => m.type === 'role'); // only the affected user gets it

    assert.equal((await t.call('POST', `/projects/${pid}/cabinet`, { token: other.token, body: { kind: 'note', title: 'x' } })).status, 403);
    await t.call('POST', `/projects/${pid}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'N' } });
    assert.equal((await b.next((m) => m.type === 'event' && m.resource === 'cabinet')).op, 'create');
  } finally { await t.cleanup(); }
});

test('viewers can subscribe and receive events but get 403 on every write', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world('viewer');
    const v = await t.login(other.token);
    v.send({ type: 'subscribe', projectId: pid });
    const s = await v.next();
    assert.deepEqual([s.type, s.role], ['subscribed', 'viewer']);

    const doc = await t.call('POST', `/projects/${pid}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'N' } });
    assert.equal((await v.next(isEvent)).op, 'create');
    const id = doc.body.doc.id;

    assert.equal((await t.call('POST', `/projects/${pid}/cabinet`, { token: other.token, body: { kind: 'note', title: 'x' } })).status, 403);
    assert.equal((await t.call('PATCH', `/projects/${pid}/cabinet/${id}`, { token: other.token, body: { title: 'y', version: 1 } })).status, 403);
    assert.equal((await t.call('DELETE', `/projects/${pid}/cabinet/${id}`, { token: other.token })).status, 403);
    await v.quiet(isEvent); // rejected writes broadcast nothing
  } finally { await t.cleanup(); }
});

test('project rename notifies; project delete sends project-deleted to everyone and closes the channel', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world();
    const a = await t.subscribed(owner.token, pid);
    const b = await t.subscribed(other.token, pid);

    await t.call('PATCH', `/projects/${pid}`, { token: owner.token, body: { name: 'Renamed' } });
    for (const c of [a, b]) {
      const e = await c.next(isEvent);
      assert.deepEqual([e.resource, e.op, e.id], ['project', 'update', pid]);
    }

    assert.equal((await t.call('DELETE', `/projects/${pid}`, { token: owner.token })).status, 200);
    for (const c of [a, b]) assert.deepEqual(await c.next((m) => m.type === 'project-deleted'), { type: 'project-deleted', projectId: pid });
    assert.equal(t.app.hub.stats().channels, 0);
    assert.equal((await t.call('GET', `/projects/${pid}`, { token: other.token })).status, 404);
  } finally { await t.cleanup(); }
});

test('logout closes that token\'s sockets only', async () => {
  const t = await setup();
  try {
    const { owner, other, pid } = await t.world();
    const a1 = await t.subscribed(owner.token, pid);
    const a2 = await t.subscribed(owner.token, pid); // second socket, same token
    const b = await t.subscribed(other.token, pid);

    assert.equal((await t.call('POST', '/auth/logout', { token: owner.token })).status, 200);
    assert.equal(await a1.closed(), 4401);
    assert.equal(await a2.closed(), 4401);
    assert.equal(b.ws.readyState, WebSocket.OPEN);

    await t.call('POST', `/projects/${pid}/cabinet`, { token: other.token, body: { kind: 'note', title: 'x' } });
    assert.equal((await b.next(isEvent)).op, 'create');
  } finally { await t.cleanup(); }
});

test('expired session: sweep closes the socket and broadcasts skip it', async () => {
  const t = await setup({ wsSweepMs: 60 });
  try {
    const { owner, other, pid } = await t.world();
    const b = await t.subscribed(other.token, pid);
    t.db.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, other.id);
    assert.equal(await b.closed(), 4401);
    await t.call('POST', `/projects/${pid}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'x' } });
    assert.equal(t.app.hub.stats().connections, 0);
  } finally { await t.cleanup(); }
});

test('expired session is also caught at send time (before any sweep)', async () => {
  const t = await setup({ wsSweepMs: 3600000 });
  try {
    const { owner, other, pid } = await t.world();
    const b = await t.subscribed(other.token, pid);
    t.db.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, other.id);
    await t.call('POST', `/projects/${pid}/cabinet`, { token: owner.token, body: { kind: 'note', title: 'x' } });
    assert.equal(await b.closed(), 4401);
  } finally { await t.cleanup(); }
});
