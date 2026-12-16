'use strict';
/**
 * Live sync with the Damon server: one WebSocket per app (not per project).
 *
 * - Subscribes to every bound project, so when the OTHER person changes the cabinet the renderer reloads
 *   (`onChanged(projectPath, resource)`). Events carry no document body; the stores re-fetch over REST.
 * - Receives user-level pushes: a new / revoked invite (`onInvites()`), so the invitee is notified without polling.
 * - Loss of access (`revoked`, `project-deleted`) drops the local binding (the folder goes back to its own local data).
 * - Reconnects with backoff; every (re)connect re-subscribes and emits a catch-up change for all bound projects
 *   because events sent while offline are not replayed.
 *
 * tick() is cheap and idempotent: call it on a timer and after anything that changes bindings (accept / leave / first share).
 */
const { normUrl } = require('./storage/bindings');
const { PinnedWebSocket } = require('./server-pin');

const OPEN = 1;

function wsUrl(serverUrl) {
  return `${normUrl(serverUrl).replace(/^http/i, 'ws')}/ws`;
}

/**
 * deps: { link (server-link), bindings, onChanged(projectPath, resource), onInvites(), onAccessLost(projectPath),
 *         WebSocketImpl? (default globalThis.WebSocket), setTimeoutImpl? }
 */
function createServerSync({ link, bindings, onChanged, onInvites, onAccessLost, WebSocketImpl }) {
  const WS = () => WebSocketImpl || PinnedWebSocket; // ws client; trusts only the pinned cert for the official server
  let conn = null; // { ws, url, authed, subs:Set<projectId>, userId }
  let connecting = false;
  let backoff = 1000;
  let nextTry = 0;
  let stopped = false;

  const boundOn = (url) => bindings.paths()
    .map((p) => ({ path: p, b: bindings.resolve(p) }))
    .filter((x) => x.b.mode === 'server' && normUrl(x.b.serverUrl) === normUrl(url));
  const pathsFor = (url, projectId) => boundOn(url).filter((x) => x.b.projectId === projectId).map((x) => x.path);

  function send(c, msg) { if (c.ws.readyState === OPEN) { try { c.ws.send(JSON.stringify(msg)); } catch { /* closing */ } } }

  function syncSubs(c) {
    if (!c.authed) return;
    const want = new Set(boundOn(c.url).map((x) => x.b.projectId));
    for (const id of want) if (!c.subs.has(id)) { c.subs.add(id); send(c, { type: 'subscribe', projectId: id }); }
    for (const id of [...c.subs]) if (!want.has(id)) { c.subs.delete(id); send(c, { type: 'unsubscribe', projectId: id }); }
  }

  function catchUp(c) {
    for (const x of boundOn(c.url)) { onChanged(x.path, 'cabinet'); onChanged(x.path, 'members'); }
    onInvites();
  }

  function lose(c, projectId) {
    c.subs.delete(projectId);
    for (const p of pathsFor(c.url, projectId)) { bindings.unbind(p); onAccessLost(p); }
  }

  function onMessage(c, raw) {
    let m;
    try { m = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')); } catch { return; }
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'authed': c.authed = true; c.userId = m.userId; backoff = 1000; syncSubs(c); catchUp(c); break;
      case 'event':
        if (m.by && m.by === c.userId) break; // our own write: the store already has it
        for (const p of pathsFor(c.url, m.projectId)) onChanged(p, m.resource);
        break;
      case 'role':
        for (const p of pathsFor(c.url, m.projectId)) {
          const b = bindings.resolve(p);
          if (b.mode === 'server' && b.role !== m.role) { bindings.bind(p, { serverUrl: b.serverUrl, projectId: b.projectId, role: m.role }); onChanged(p, 'members'); }
        }
        break;
      case 'revoked': case 'project-deleted': lose(c, m.projectId); break;
      case 'invite': onInvites(); break;
      default: break;
    }
  }

  async function connect() {
    if (connecting || conn || stopped || !WS() || Date.now() < nextTry) return;
    connecting = true;
    try {
      const st = await link.ensureAccount();
      const acct = st && st.ok && st.accounts && st.accounts[0];
      if (!acct) return;
      const { token } = await link.credentials.get(acct.serverUrl);
      const c = { url: acct.serverUrl, authed: false, subs: new Set(), userId: null, ws: null };
      c.ws = new (WS())(wsUrl(acct.serverUrl));
      conn = c;
      c.ws.addEventListener('open', () => send(c, { type: 'auth', token }));
      c.ws.addEventListener('message', (ev) => onMessage(c, ev.data));
      c.ws.addEventListener('close', (ev) => {
        if (conn === c) conn = null;
        nextTry = Date.now() + backoff;
        backoff = Math.min(backoff * 2, 30000);
        if (ev && ev.code === 4401) link.dropSession(); // expired / logged out: next tick logs in again
      });
      c.ws.addEventListener('error', () => { /* close follows */ });
    } catch {
      nextTry = Date.now() + backoff;
      backoff = Math.min(backoff * 2, 30000);
    } finally { connecting = false; }
  }

  /** Make sure we are connected and subscribed to exactly the bound projects. */
  async function tick() {
    if (stopped) return;
    if (!conn) await connect();
    else syncSubs(conn);
  }

  function stop() {
    stopped = true;
    if (conn) { try { conn.ws.close(); } catch { /* already closed */ } conn = null; }
  }

  return { tick, stop, status: () => ({ connected: !!(conn && conn.authed) }) };
}

module.exports = { createServerSync, wsUrl };
