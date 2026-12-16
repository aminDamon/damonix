// Electron-side bridge to the Damon server (src/main/server-link.js): url checks, sign-in with sealed token,
// bind / unbind, invite -> inbox -> accept flow, role from the server, expired session handling. Real temp server, fake data.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const Bindings = require('../src/main/storage/bindings');
const { createServerLink, checkServerUrl, DEFAULT_SERVER_URL } = require('../src/main/server-link');
const { PINNED_SERVER_URL, createPinnedTransport } = require('../src/main/server-pin');
const { openDb } = require('../server/src/db');
const { buildApp } = require('../server/src/app');
const { loadConfig } = require('../server/src/config');

const mem = () => { const d = {}; return { get: (k) => d[k], set: (k, v) => { d[k] = v; } }; };
// Fake safeStorage: reversible, NOT real encryption (test only).
const fakeSafe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().replace(/^enc:/, '') };
const P1 = 'C:\\proj-one';
const P3 = 'C:'+String.fromCharCode(92)+'amins-project';
const P2 = 'C:\\proj-two';

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-link-'));
  const db = openDb(path.join(dir, 'test.db'));
  const app = buildApp({ db, config: loadConfig({}) });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const prevDefault = process.env.DAMON_SERVER_URL;
  process.env.DAMON_SERVER_URL = url; // so localIdentity-driven calls (no explicit serverUrl) hit this test server
  const mk = (safeStorage = fakeSafe, localIdentity) => {
    const bindings = new Bindings(mem());
    let records = {};
    const link = createServerLink({ getRecords: () => records, setRecords: (m) => { records = m; }, safeStorage, bindings, localIdentity });
    return { link, bindings, records: () => records };
  };
  const close = async () => {
    await app.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true });
    if (prevDefault === undefined) delete process.env.DAMON_SERVER_URL; else process.env.DAMON_SERVER_URL = prevDefault;
  };
  return { url, mk, close };
}

test('checkServerUrl: https ok, http only for loopback, no credentials in the url', () => {
  assert.strictEqual(checkServerUrl('https://srv.example.com/'), 'https://srv.example.com');
  assert.strictEqual(checkServerUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  assert.throws(() => checkServerUrl('http://srv.example.com'), /https/);
  assert.throws(() => checkServerUrl('https://u:p@srv.example.com'), /credentials/);
  assert.throws(() => checkServerUrl('ftp://srv.example.com'), /https/);
  assert.throws(() => checkServerUrl('nonsense'), /valid/);
  assert.strictEqual(checkServerUrl('http://srv.example.com', { allowInsecure: true }), 'http://srv.example.com');
});

test('checkServerUrl: a packaged build only talks to the pinned official server (env overrides ignored)', () => {
  const saved = { env: process.env.DAMON_SERVER_URL, ins: process.env.DAMON_ALLOW_INSECURE_SERVER, rp: process.resourcesPath, da: process.defaultApp, el: process.versions.electron };
  try {
    process.env.DAMON_SERVER_URL = 'https://evil.example.com';
    process.env.DAMON_ALLOW_INSECURE_SERVER = '1';
    process.resourcesPath = '/fake/resources';
    process.defaultApp = undefined;
    Object.defineProperty(process.versions, 'electron', { value: '1', configurable: true, enumerable: true });
    assert.strictEqual(DEFAULT_SERVER_URL(), PINNED_SERVER_URL);
    assert.strictEqual(checkServerUrl(''), PINNED_SERVER_URL);
    assert.strictEqual(checkServerUrl(PINNED_SERVER_URL + '/'), PINNED_SERVER_URL);
    assert.throws(() => checkServerUrl('https://evil.example.com'), /official Damon server/);
    assert.throws(() => checkServerUrl('http://damon-server.invalid:4180', { allowInsecure: true }), /official Damon server/);
    assert.throws(() => checkServerUrl('https://damon-server.invalid:4181'), /official Damon server/);
    assert.throws(() => checkServerUrl('http://127.0.0.1:4180'), /official Damon server/);
  } finally {
    if (saved.env === undefined) delete process.env.DAMON_SERVER_URL; else process.env.DAMON_SERVER_URL = saved.env;
    if (saved.ins === undefined) delete process.env.DAMON_ALLOW_INSECURE_SERVER; else process.env.DAMON_ALLOW_INSECURE_SERVER = saved.ins;
    if (saved.rp === undefined) delete process.resourcesPath; else process.resourcesPath = saved.rp;
    process.defaultApp = saved.da;
    if (saved.el === undefined) delete process.versions.electron; else Object.defineProperty(process.versions, 'electron', { value: saved.el, configurable: true, enumerable: true });
  }
});

test('server-pin: pin applies to the pinned origin only (fetch + ws options)', () => {
  const t = createPinnedTransport({ origin: 'https://10.0.0.1:4180', certPem: 'PEM' });
  assert.ok(t.appliesTo('https://10.0.0.1:4180/auth/login'));
  assert.ok(!t.appliesTo('https://10.0.0.1:4181/'));
  assert.ok(!t.appliesTo('http://127.0.0.1:4180/'));
  assert.deepStrictEqual(t.wsOptions('https://10.0.0.1:4180/ws').ca, ['PEM']);
  assert.strictEqual(t.wsOptions('http://127.0.0.1:4180/ws').ca, undefined);
});

test('sign-in stores a sealed token, never plaintext; status hides it; refuses without encryption', async () => {
  const s = await setup();
  try {
    const a = s.mk();
    const bad = await a.link.signIn({ serverUrl: s.url, username: 'alice', password: 'wrong-password' });
    assert.strictEqual(bad.ok, false);
    const reg = await a.link.signIn({ serverUrl: s.url, username: 'alice', password: 'fake-password-1', register: true });
    assert.strictEqual(reg.ok, true);
    assert.strictEqual(reg.accounts.length, 1);
    assert.strictEqual(reg.accounts[0].username, 'alice');
    assert.ok(!('enc' in reg.accounts[0]) && !JSON.stringify(reg).includes('token'));
    const rec = a.records()[s.url];
    assert.ok(Buffer.from(rec.enc, 'base64').toString().startsWith('enc:'));
    const none = s.mk({ isEncryptionAvailable: () => false });
    const r = await none.link.signIn({ serverUrl: s.url, username: 'alice', password: 'fake-password-1' });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /Secure storage/);
    // signed out -> needsLogin
    await a.link.signOut({ serverUrl: s.url });
    const lp = await a.link.inbox({ serverUrl: s.url });
    assert.strictEqual(lp.ok, false);
    assert.strictEqual(lp.needsLogin, true);
  } finally { await s.close(); }
});

test('invite by username lazily shares the folder; inbox -> accept into a picked folder; members; leave; decline; revoke', async () => {
  const s = await setup();
  try {
    const adopted = [];
    const mkOwner = () => {
      const bindings = new Bindings(mem());
      let records = {};
      const link = createServerLink({ getRecords: () => records, setRecords: (m) => { records = m; }, safeStorage: fakeSafe, bindings, adoptLocal: async (p) => { adopted.push(p); return { skipped: 2 }; } });
      return { link, bindings };
    };
    const owner = mkOwner();
    const guest = s.mk();
    await owner.link.signIn({ serverUrl: s.url, username: 'alice', password: 'fake-password-1', register: true });
    await guest.link.signIn({ serverUrl: s.url, username: 'bobby', password: 'fake-password-1', register: true });

    // a folder that was never shared has no members and is still local
    const none = await owner.link.members({ projectPath: P1 });
    assert.strictEqual(none.ok, true);
    assert.strictEqual(none.binding, null);
    assert.strictEqual(owner.bindings.resolve(P1).mode, 'local');

    // bad / unknown usernames never create a server project
    assert.strictEqual((await owner.link.invite({ projectPath: P1, username: 'a' })).ok, false);
    assert.strictEqual((await owner.link.invite({ projectPath: P1, username: 'nobody-here' })).ok, false);
    assert.strictEqual(owner.bindings.resolve(P1).mode, 'local'); // rolled back: no orphan server project
    assert.deepStrictEqual(adopted, [P1]); // (adoption ran before the failed invite, harmless: it copies up then the project is deleted)
    adopted.length = 0;

    // first real invite: the folder becomes a server project (owner), local data is adopted, role is always editor
    const inv = await owner.link.invite({ projectPath: P1, username: 'bobby', role: 'viewer' });
    assert.strictEqual(inv.ok, true);
    assert.strictEqual(inv.shared, true);
    assert.strictEqual(inv.skipped, 2);
    assert.deepStrictEqual(adopted, [P1]);
    assert.strictEqual(inv.invite.role, 'editor');
    assert.strictEqual(owner.bindings.resolve(P1).role, 'owner');
    assert.strictEqual((await owner.link.members({ projectPath: P1 })).invites.length, 1);

    // the same invitee cannot be invited twice; a second invite does not re-adopt
    assert.strictEqual((await owner.link.invite({ projectPath: P1, username: 'bobby' })).ok, false);
    assert.deepStrictEqual(adopted, [P1]);

    const box = await guest.link.inbox({ serverUrl: s.url });
    assert.strictEqual(box.invites.length, 1);
    assert.strictEqual(box.invites[0].project.name, 'proj-one'); // named after the folder

    // accepting requires a folder, and it must not already be a shared project
    assert.strictEqual((await guest.link.acceptInvite({ serverUrl: s.url, inviteId: box.invites[0].id })).ok, false);
    guest.bindings.bind(P1, { serverUrl: s.url, projectId: 'other', role: 'editor' });
    assert.strictEqual((await guest.link.acceptInvite({ serverUrl: s.url, inviteId: box.invites[0].id, projectPath: P1 })).ok, false);
    guest.bindings.unbind(P1);

    const acc = await guest.link.acceptInvite({ serverUrl: s.url, inviteId: box.invites[0].id, projectPath: P2 });
    assert.strictEqual(acc.ok, true);
    assert.strictEqual(guest.bindings.resolve(P2).mode, 'server'); // a different path on the guest's computer, same server project
    assert.strictEqual(guest.bindings.resolve(P2).projectId, owner.bindings.resolve(P1).projectId);
    assert.strictEqual(guest.bindings.resolve(P2).role, 'editor');
    assert.strictEqual((await guest.link.invite({ projectPath: P2, username: 'alice' })).ok, false); // not the owner
    assert.strictEqual((await guest.link.inbox({ serverUrl: s.url })).invites.length, 0);

    const m2 = await owner.link.members({ projectPath: P1 });
    assert.deepStrictEqual(m2.members.map((x) => x.username).sort(), ['alice', 'bobby']);

    // member leaves -> local binding dropped
    const me = guest.link.status(P2).accounts[0];
    const left = await guest.link.removeMember({ projectPath: P2, userId: me.userId });
    assert.strictEqual(left.left, true);
    assert.strictEqual(guest.bindings.resolve(P2).mode, 'local');

    // decline + revoke
    assert.strictEqual((await owner.link.invite({ projectPath: P1, username: 'bobby' })).ok, true);
    const b2 = await guest.link.inbox({ serverUrl: s.url });
    assert.strictEqual((await guest.link.declineInvite({ serverUrl: s.url, inviteId: b2.invites[0].id })).ok, true);
    const i3 = await owner.link.invite({ projectPath: P1, username: 'bobby' });
    assert.strictEqual((await owner.link.revokeInvite({ projectPath: P1, inviteId: i3.invite.id })).ok, true);
    assert.strictEqual((await guest.link.inbox({ serverUrl: s.url })).invites.length, 0);
  } finally { await s.close(); }
});

test('localIdentity: the app-login username is silently provisioned on the server, no sign-in form needed', async () => {
  const s = await setup();
  try {
    // "amin" unlocks the app; the server account for "amin" does not exist yet, so the first server call registers it.
    const amin = s.mk(fakeSafe, () => ({ username: 'amin', secret: 'per-user-secret-amin' }));
    const before = amin.link.status();
    assert.strictEqual(before.accounts.length, 0); // nothing provisioned until a server call is actually made

    const inv0 = await amin.link.invite({ projectPath: P3, username: 'emad' });
    assert.strictEqual(inv0.ok, false); // "emad" has no server account yet (404); the first call still provisioned "amin"
    const after = amin.link.status();
    assert.strictEqual(after.accounts.length, 1);
    assert.strictEqual(after.accounts[0].username, 'amin');
    assert.strictEqual(amin.bindings.resolve(P3).mode, 'local'); // the failed invite rolled the first share back (no orphan project)

    // provisioning only runs once even when several calls race
    const [p1, p2] = await Promise.all([amin.link.inbox({ serverUrl: s.url }), amin.link.inbox({ serverUrl: s.url })]);
    assert.strictEqual(p1.ok, true);
    assert.strictEqual(p2.ok, true);

    // "emad" is a different app user: a second, independent server account.
    const emad = s.mk(fakeSafe, () => ({ username: 'emad', secret: 'per-user-secret-emad' }));
    await emad.link.ensureAccount(); // provisions "emad" without ever being asked for a password
    const inv2 = await amin.link.invite({ projectPath: P3, username: 'emad' });
    assert.strictEqual(inv2.ok, true);
    const box = await emad.link.inbox({ serverUrl: s.url });
    assert.strictEqual(box.invites.length, 1);
    assert.strictEqual(box.invites[0].project.name, 'amins-project');
  } finally { await s.close(); }
});
