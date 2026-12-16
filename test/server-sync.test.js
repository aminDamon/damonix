// Live sync + invite push (src/main/server-sync.js) against a real temp server, plus adoptLocal of the stores.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const Bindings = require('../src/main/storage/bindings');
const { createServerLink } = require('../src/main/server-link');
const { createServerSync } = require('../src/main/server-sync');
const CabinetStore = require('../src/main/cabinet-store');
const { openDb } = require('../server/src/db');
const { buildApp } = require('../server/src/app');
const { loadConfig } = require('../server/src/config');
const WebSocket = require('../server/node_modules/ws');

const mem = () => { const d = {}; return { get: (k) => d[k], set: (k, v) => { d[k] = v; } }; };
const fakeSafe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().replace(/^enc:/, '') };
const OWNER_DIR = 'C:' + String.fromCharCode(92) + 'owner-proj';
const GUEST_DIR = 'D:' + String.fromCharCode(92) + 'somewhere-else' + String.fromCharCode(92) + 'guest-proj';

const until = async (fn, ms = 4000) => {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
};

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-sync-'));
  const db = openDb(path.join(dir, 'test.db'));
  const app = buildApp({ db, config: loadConfig({}) });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const prev = process.env.DAMON_SERVER_URL;
  process.env.DAMON_SERVER_URL = url;
  const mk = (username, adoptLocal) => {
    const store = mem();
    const bindings = new Bindings(store);
    let records = {};
    const link = createServerLink({ getRecords: () => records, setRecords: (m) => { records = m; }, safeStorage: fakeSafe, bindings, localIdentity: () => ({ username, secret: `secret-${username}` }), adoptLocal });
    return { store, bindings, link };
  };
  const close = async () => {
    await app.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DAMON_SERVER_URL; else process.env.DAMON_SERVER_URL = prev;
  };
  return { url, mk, close };
}

test('sync: invite push reaches the invitee, the other member\'s cabinet change reloads, lost access unbinds', async () => {
  const s = await setup();
  const syncs = [];
  try {
    const owner = s.mk('olivia');
    const guest = s.mk('gus');
    await guest.link.ensureAccount();

    const guestEvents = { invites: 0, changed: [], lost: [] };
    const gsync = createServerSync({
      link: guest.link, bindings: guest.bindings, WebSocketImpl: WebSocket,
      onChanged: (p, r) => guestEvents.changed.push([p, r]),
      onInvites: () => { guestEvents.invites += 1; },
      onAccessLost: (p) => guestEvents.lost.push(p),
    });
    syncs.push(gsync);
    await gsync.tick();
    assert.ok(await until(() => gsync.status().connected), 'guest socket authed');
    const base = guestEvents.invites; // the connect catch-up also asks for the inbox once

    // the owner invites by username -> the guest is notified without polling
    const inv = await owner.link.invite({ projectPath: OWNER_DIR, username: 'gus' });
    assert.strictEqual(inv.ok, true);
    assert.ok(await until(() => guestEvents.invites > base), 'invite push');
    const box = await guest.link.inbox({});
    assert.strictEqual(box.invites.length, 1);

    // accept into a different folder on the guest's computer, then subscribe
    const acc = await guest.link.acceptInvite({ inviteId: box.invites[0].id, projectPath: GUEST_DIR });
    assert.strictEqual(acc.ok, true);
    await gsync.tick();
    await new Promise((r) => setTimeout(r, 200));

    // the owner writes a cabinet doc: the guest is told which of ITS folders changed
    const ob = owner.bindings.resolve(OWNER_DIR);
    const before = guestEvents.changed.length;
    await owner.link.client.create(ob.serverUrl, 'cabinet', ob.projectId, { kind: 'note', title: 'hello', body: 'from the owner', items: [], meta: {} });
    assert.ok(await until(() => guestEvents.changed.slice(before).some(([p, r]) => p === GUEST_DIR && r === 'cabinet')), 'cabinet change reaches the guest');

    // and the guest can read it through its own binding (different path, same project)
    const gb = guest.bindings.resolve(GUEST_DIR);
    const docs = await guest.link.client.list(gb.serverUrl, 'cabinet', gb.projectId);
    assert.deepStrictEqual(docs.map((d) => d.title), ['hello']);

    // the owner removes the guest -> the guest's folder is local again
    const me = guest.link.status(GUEST_DIR).accounts[0];
    await owner.link.removeMember({ projectPath: OWNER_DIR, userId: me.userId });
    assert.ok(await until(() => guestEvents.lost.includes(GUEST_DIR)), 'access lost');
    assert.strictEqual(guest.bindings.resolve(GUEST_DIR).mode, 'local');
  } finally { syncs.forEach((x) => x.stop()); await s.close(); }
});

test('adoptLocal: existing local docs are copied up on first share (QA stays local); the invitee then sees them', async () => {
  const s = await setup();
  try {
    let cabinet = null;
    const owner = s.mk('olga', (p) => cabinet.adoptLocal(p));
    cabinet = new CabinetStore(owner.store, { bindings: owner.bindings, credentials: owner.link.credentials, client: owner.link.client });
    // written while the folder is still local
    const note = await cabinet.create(OWNER_DIR, { kind: 'note', title: 'Existing note', body: 'kept' });
    const qa = await cabinet.create(OWNER_DIR, { kind: 'qa', title: 'private qa' });

    const guest = s.mk('greg');
    await guest.link.ensureAccount();
    const inv = await owner.link.invite({ projectPath: OWNER_DIR, username: 'greg' });
    assert.strictEqual(inv.ok, true);
    assert.strictEqual(inv.skipped, 0);

    const titles = (await cabinet.list(OWNER_DIR)).map((d) => d.title).sort();
    assert.deepStrictEqual(titles, ['Existing note', 'private qa']); // nothing disappeared for the owner

    const box = await guest.link.inbox({});
    await guest.link.acceptInvite({ inviteId: box.invites[0].id, projectPath: GUEST_DIR });
    const gcab = new CabinetStore(guest.store, { bindings: guest.bindings, credentials: guest.link.credentials, client: guest.link.client });
    const gdocs = await gcab.list(GUEST_DIR);
    assert.deepStrictEqual(gdocs.map((d) => d.title), ['Existing note']); // QA never left the owner's machine
    assert.strictEqual(gdocs[0].id, note.id);
    assert.ok(qa.id);
  } finally { await s.close(); }
});
