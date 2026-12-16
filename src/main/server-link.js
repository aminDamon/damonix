'use strict';
/**
 * Bridge between the Electron app and the Damon server (server/): sign-in, project bind, members and invites.
 * Everything the renderer can do with a server goes through here; the renderer never sees a token.
 *
 * - Accounts: one record per server URL in the per-user settings (`serverAccounts`), the session token sealed with
 *   safeStorage (same pattern as api-key-secrets.js / email-connect.js). Only base64 ciphertext is persisted.
 * - `credentials` (get(serverUrl) -> { serverUrl, token }) is what CabinetStore / ServerClient use.
 * - The role stored in a binding always comes from the server (never from the renderer).
 * - Plain http is refused except for loopback hosts (passwords and tokens would travel in clear);
 *   DAMON_ALLOW_INSECURE_SERVER=1 overrides it.
 */
const { normUrl } = require('./storage/bindings');
const { ServerClient, ServerError } = require('./storage/server-client');
const { PINNED_SERVER_URL, pinnedFetch } = require('./server-pin');

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

// There is exactly one Damon server; the renderer never asks for a URL. Override with DAMON_SERVER_URL
// (e.g. once the server is actually deployed, or to point a test at a throwaway server) instead of
// exposing a field in the UI. Read lazily (not frozen at require time) so tests can set it per-run.
// Public HTTPS address of the Damon server (no domain yet: IP + self-signed cert pinned in server-pin.js).
// Installed (packaged) builds talk to this address ONLY: DAMON_SERVER_URL and DAMON_ALLOW_INSECURE_SERVER are
// ignored there, so neither a stray environment variable nor a pasted URL can redirect the password and session
// token somewhere else. Unpackaged (dev/test) runs keep both overrides and default to the loopback dev server.
// Moving to a real domain: change this to the https:// domain and drop the pin (see server-pin.js).
const PUBLIC_SERVER_URL = PINNED_SERVER_URL;
const LOCAL_DEV_SERVER_URL = 'http://127.0.0.1:4180';
const isPackagedApp = () => !!process.versions.electron && !process.defaultApp && !!process.resourcesPath;
const DEFAULT_SERVER_URL = () => (isPackagedApp() ? PUBLIC_SERVER_URL : (process.env.DAMON_SERVER_URL || PUBLIC_SERVER_URL || LOCAL_DEV_SERVER_URL));

/** Validate + normalise a server URL. Throws a user-facing Error. */
function checkServerUrl(raw, { allowInsecure = process.env.DAMON_ALLOW_INSECURE_SERVER === '1' } = {}) {
  const packaged = isPackagedApp();
  const target = raw || DEFAULT_SERVER_URL();
  if (!target) throw new Error('This build has no server configured yet. Set DAMON_SERVER_URL.');
  const url = normUrl(target);
  let u;
  try { u = new URL(url); } catch { throw new Error('Enter a valid server URL (https://…).'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('The server URL must start with https://');
  if (u.username || u.password) throw new Error('Do not put credentials in the server URL.');
  if (packaged) {
    // Installed build: exactly the pinned server, https only, no insecure override.
    if (u.origin !== new URL(PUBLIC_SERVER_URL).origin) throw new Error('This build only connects to the official Damon server.');
  } else if (u.protocol === 'http:' && !LOOPBACK.has(u.hostname) && !allowInsecure) {
    throw new Error('Plain http is only allowed for localhost. Use https:// so your password and session stay encrypted.');
  }
  return normUrl(`${u.protocol}//${u.host}${u.pathname}`);
}

/**
 * deps: { getRecords() -> { [url]: rec }, setRecords(map), safeStorage, bindings, fetchImpl?, localIdentity?, adoptLocal? }
 * adoptLocal(projectPath) -> Promise<{ skipped }>: copies the folder's existing local cabinet to the server project right after
 * it is first shared (so nothing the owner already wrote disappears from view).
 * rec = { username, displayName, userId, enc }
 *
 * localIdentity(): () -> { username, secret } | null. When given, the caller is already identified by the
 * app's own (local, per-machine) login, so there is no separate server sign-in step for the person to go
 * through: the server account for that local username is created or logged into automatically, using a
 * per-user secret the app generates once and never shows (not a password the person chooses or types).
 */
function createServerLink({ getRecords, setRecords, safeStorage, bindings, fetchImpl, allowInsecure, localIdentity, adoptLocal }) {
  const doFetch = fetchImpl || pinnedFetch; // trusts only the pinned cert for the official server, plain fetch otherwise
  const canEncrypt = () => !!(safeStorage && safeStorage.isEncryptionAvailable());
  const seal = (plain) => safeStorage.encryptString(plain).toString('base64');
  const unseal = (enc) => safeStorage.decryptString(Buffer.from(enc, 'base64'));
  const records = () => { const r = getRecords(); return r && typeof r === 'object' ? r : {}; };
  const urlOpts = { allowInsecure };

  const credentials = {
    async get(serverUrl) {
      const url = normUrl(serverUrl);
      const rec = records()[url];
      if (!rec || !rec.enc) { const e = new Error(`not signed in to ${url}`); e.code = 'NO_CREDENTIALS'; throw e; }
      let token;
      try { token = unseal(rec.enc); } catch { const e = new Error(`stored session for ${url} is unreadable; sign in again`); e.code = 'NO_CREDENTIALS'; throw e; }
      return { serverUrl: url, token };
    },
  };
  const client = new ServerClient({ credentials, fetchImpl: doFetch });

  const fail = (error) => ({ ok: false, error });
  /** Forget the stored session (expired / revoked). With localIdentity the next call logs in again by itself. */
  const dropSession = () => { setRecords({}); };
  /** Wrap a handler: turn thrown errors into { ok:false, error } with a readable message. */
  const guard = (fn) => async (...args) => {
    try { return await fn(...args); } catch (err) {
      if (err && err.code === 'NO_CREDENTIALS') return { ...fail('Not signed in to this server.'), needsLogin: true };
      if (err instanceof ServerError) {
        if (err.status === 401) { if (localIdentity) dropSession(); return { ...fail('Your server session has expired. Sign in again.'), needsLogin: true }; }
        return { ...fail(err.message), status: err.status };
      }
      return fail((err && err.message) || 'Failed.');
    }
  };

  // Exactly one server account can exist locally (there is only one server). publicAccounts() stays a
  // list for the renderer's existing shape, but it holds at most one entry (the default server).
  const publicAccounts = () => Object.entries(records()).map(([serverUrl, r]) => ({
    serverUrl, username: r.username || '', displayName: r.displayName || r.username || '', userId: r.userId || '',
  }));
  const bindingOf = (projectPath) => {
    if (!projectPath) return null;
    const b = bindings.resolve(projectPath);
    return b.mode === 'server' ? { serverUrl: b.serverUrl, projectId: b.projectId, role: b.role } : null;
  };
  const status = (projectPath) => ({ ok: true, encryption: canEncrypt(), accounts: publicAccounts(), binding: bindingOf(projectPath) });

  async function authCall(serverUrl, path, body) {
    const res = await doFetch(`${serverUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON */ }
    if (res.status >= 200 && res.status < 300 && json && json.token) return json;
    throw new ServerError(res.status, (json && json.error) || (json && json.message) || `server returned ${res.status}`);
  }

  /** { username, password, register?, displayName? } — against the one Damon server (serverUrl override is test-only). */
  const signIn = guard(async ({ serverUrl, username, password, register, displayName } = {}) => {
    if (!canEncrypt()) return fail('Secure storage (OS encryption) is not available; refusing to store the session.');
    const url = checkServerUrl(serverUrl || DEFAULT_SERVER_URL(), urlOpts);
    const user = String(username || '').trim();
    if (!user || !password) return fail('Username and password are required.');
    const body = { username: user, password: String(password) };
    if (register && displayName && String(displayName).trim()) body.displayName = String(displayName).trim();
    const r = await authCall(url, register ? '/auth/register' : '/auth/login', body);
    setRecords({ ...records(), [url]: { username: r.user?.username || user, displayName: r.user?.displayName || r.user?.username || user, userId: r.user?.id || '', enc: seal(r.token) } });
    return status();
  });

  /** Best-effort server logout, then drop the local token. Bindings are kept (the project stays bound, just locked until sign-in). */
  const signOut = guard(async ({ serverUrl } = {}) => {
    const url = normUrl(serverUrl || DEFAULT_SERVER_URL());
    try { await client.request(url, 'POST', '/auth/logout', {}); } catch { /* offline / already expired: still sign out locally */ }
    const next = { ...records() };
    delete next[url];
    setRecords(next);
    return status();
  });

  // Silent identity: the person already proved who they are by unlocking the app (local, per-machine login).
  // We reuse that username on the server, authenticated with a per-user secret the app generated once and
  // never shows — logging in (or, the first time, registering) without ever asking for a password here.
  let provisioning = null; // de-dupes concurrent callers while one provision call is in flight
  async function ensureServerAccount() {
    if (!localIdentity) return null;
    const id = localIdentity();
    if (!id || !id.username || !id.secret) return null;
    const url = checkServerUrl(DEFAULT_SERVER_URL(), urlOpts);
    const existing = records()[url];
    if (existing && existing.enc && existing.username === id.username) return url; // already provisioned this session
    if (!canEncrypt()) return null; // caller's guard turns the resulting NO_CREDENTIALS into a readable error
    if (!provisioning) {
      provisioning = (async () => {
        const body = { username: id.username, password: id.secret };
        let r;
        try { r = await authCall(url, '/auth/login', body); }
        catch (err) { if (err instanceof ServerError && err.status === 401) r = await authCall(url, '/auth/register', body); else throw err; }
        setRecords({ ...records(), [url]: { username: r.user?.username || id.username, displayName: r.user?.displayName || r.user?.username || id.username, userId: r.user?.id || '', enc: seal(r.token) } });
      })().finally(() => { provisioning = null; });
    }
    await provisioning;
    return url;
  }

  const needBinding = (projectPath) => {
    const b = bindingOf(projectPath);
    if (!b) throw new ServerError(400, 'This project is not shared through a server.');
    return b;
  };

  /** Members of the bound project; owners also get the pending invites they sent. */
  const members = guard(async ({ projectPath } = {}) => {
    await ensureServerAccount();
    if (!bindingOf(projectPath)) return { ok: true, binding: null, members: [], invites: [] }; // not shared yet
    const b = needBinding(projectPath);
    const pid = encodeURIComponent(b.projectId);
    const m = await client.request(b.serverUrl, 'GET', `/projects/${pid}/members`);
    let invites = [];
    if (b.role === 'owner') {
      try { invites = ((await client.request(b.serverUrl, 'GET', `/projects/${pid}/invites`)).invites || []).filter((i) => !i.revokedAt && !i.declinedAt && i.usedCount < i.maxUses && i.expiresAt >= Date.now()); } catch { /* owner list is optional */ }
    }
    return { ok: true, binding: b, members: m.members || [], invites };
  });

  const folderName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || 'Project';

  /**
   * Invite by username only. A folder is a project: the first invite lazily turns it into a server project (the caller becomes
   * owner, the folder is bound, existing local cabinet are copied up). Later invites reuse the binding.
   */
  const invite = guard(async ({ projectPath, username } = {}) => {
    if (!projectPath || typeof projectPath !== 'string') return fail('No project.');
    const u = String(username || '').trim();
    if (!/^[A-Za-z0-9_.-]{3,40}$/.test(u)) return fail('Enter a valid username (3-40 letters, digits, . _ -).');
    await ensureServerAccount();
    const url = checkServerUrl(DEFAULT_SERVER_URL(), urlOpts);
    let b = bindingOf(projectPath);
    let justShared = false;
    if (!b) {
      const r = await client.request(url, 'POST', '/projects', { name: folderName(projectPath) });
      bindings.bind(projectPath, { serverUrl: url, projectId: r.project.id, role: r.project.role || 'owner' });
      b = bindingOf(projectPath);
      justShared = true;
    }
    if (b.role !== 'owner') return fail('Only the project owner can invite people.');
    let skipped = 0;
    if (justShared && adoptLocal) { try { skipped = (await adoptLocal(projectPath))?.skipped || 0; } catch { /* the invite still goes out; local data stays on disk */ } }
    try {
      const r = await client.request(b.serverUrl, 'POST', `/projects/${encodeURIComponent(b.projectId)}/invites`, { username: u, role: 'editor' });
      return { ok: true, invite: r.invite, shared: justShared, skipped };
    } catch (err) {
      // A typo'd username must not leave a half-shared project behind: undo what this call just created.
      if (justShared) {
        try { await client.request(b.serverUrl, 'DELETE', `/projects/${encodeURIComponent(b.projectId)}`); } catch { /* best effort */ }
        bindings.unbind(projectPath);
      }
      throw err;
    }
  });

  const revokeInvite = guard(async ({ projectPath, inviteId } = {}) => {
    await ensureServerAccount();
    const b = needBinding(projectPath);
    if (!inviteId) return fail('No invite.');
    await client.request(b.serverUrl, 'DELETE', `/projects/${encodeURIComponent(b.projectId)}/invites/${encodeURIComponent(inviteId)}`);
    return { ok: true };
  });

  /** Owner removes a member; a member may remove themself (leave, which also unbinds locally). */
  const removeMember = guard(async ({ projectPath, userId } = {}) => {
    await ensureServerAccount();
    const b = needBinding(projectPath);
    if (!userId) return fail('No member.');
    await client.request(b.serverUrl, 'DELETE', `/projects/${encodeURIComponent(b.projectId)}/members/${encodeURIComponent(userId)}`);
    const acct = records()[b.serverUrl];
    const left = !!(acct && acct.userId === userId);
    if (left) bindings.unbind(projectPath);
    return { ok: true, left, ...status(projectPath) };
  });

  /** The caller's pending invites on the server. */
  const inbox = guard(async ({ serverUrl } = {}) => {
    await ensureServerAccount();
    const r = await client.request(checkServerUrl(serverUrl || DEFAULT_SERVER_URL(), urlOpts), 'GET', '/me/invites');
    return { ok: true, invites: r.invites || [] };
  });

  /** Accept by invite id into a folder the person picked on this computer; the folder must not already be a shared project. */
  const acceptInvite = guard(async ({ serverUrl, inviteId, projectPath } = {}) => {
    if (!inviteId) return fail('No invite.');
    if (!projectPath || typeof projectPath !== 'string') return fail('Pick a folder for this project.');
    if (bindingOf(projectPath)) return fail('That folder is already a shared project. Pick another folder.');
    await ensureServerAccount();
    const url = checkServerUrl(serverUrl || DEFAULT_SERVER_URL(), urlOpts);
    const r = await client.request(url, 'POST', `/invites/${encodeURIComponent(inviteId)}/accept`, {});
    const p = r.project;
    if (!p) return fail('Project not found on the server.');
    bindings.bind(projectPath, { serverUrl: url, projectId: p.id, role: p.role });
    return { ok: true, project: p, ...status(projectPath) };
  });

  const declineInvite = guard(async ({ serverUrl, inviteId } = {}) => {
    if (!inviteId) return fail('No invite.');
    await ensureServerAccount();
    await client.request(checkServerUrl(serverUrl || DEFAULT_SERVER_URL(), urlOpts), 'POST', `/invites/${encodeURIComponent(inviteId)}/decline`, {});
    return { ok: true };
  });

  /** Called by SERVER_STATUS before reading status(), so the renderer sees the auto-provisioned account right away. */
  const ensureAccount = guard(async (projectPath) => { await ensureServerAccount(); return status(projectPath); });

  return { credentials, client, status, ensureAccount, signIn, signOut, members, invite, revokeInvite, removeMember, inbox, acceptInvite, declineInvite, dropSession, serverAccount: () => (Object.entries(records())[0] || null) };
}

module.exports = { createServerLink, checkServerUrl, DEFAULT_SERVER_URL };
