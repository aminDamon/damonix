'use strict';
// WebSocket hub: live "something changed" notifications plus instant access revoke.
//
// LIMITATION (by design, for now): the hub is purely in-memory and single-process. Channels
// (projectId -> Set<conn>) live in this process only, so there is NO cross-process broadcast: if the
// server is ever run as several processes/instances, a write handled by one instance is not seen by
// sockets connected to another. Scaling out needs a shared bus (Redis pub/sub, Postgres LISTEN/NOTIFY,
// ...) behind notify()/kick()/roleChanged()/projectDeleted(); the callers do not need to change.
//
// Protocol (JSON text frames):
//   client -> server  {type:"auth", token}              must be the first message, within authTimeoutMs
//                     {type:"subscribe", projectId}     gated by membership; non-member = "project not found"
//                     {type:"unsubscribe", projectId}
//                     {type:"ping"}
//   server -> client  {type:"authed", userId}  {type:"subscribed", projectId, role}  {type:"unsubscribed", projectId}
//                     {type:"error", error, projectId?}  {type:"pong"}
//                     {type:"event", projectId, resource, op, id, version, by}   (small; clients re-fetch via REST)
//                     {type:"revoked", projectId}        membership removed (socket stays open, channel left)
//                     {type:"role", projectId, role}     the user's role changed
//                     {type:"project-deleted", projectId}
//                     {type:"invite", op:"create"|"revoke", inviteId, projectId}   pushed to the invitee on every authed socket (no subscribe needed)
//   Close codes: 4401 = unauthenticated / auth timeout / logged out / session expired.
//
// Security rule: membership (and session validity) is re-checked at send time for EVERY broadcast,
// so a revoke can never be raced by a stale channel entry.

const OPEN = 1;
const CLOSE_UNAUTH = 4401;
const MAX_SUBSCRIPTIONS = 50;

// deps: authenticate(token) -> { userId, tokenHash } | null
//       sessionAlive(tokenHash) -> boolean
//       memberRole(projectId, userId) -> role | null
function createHub({ authenticate, sessionAlive, memberRole, authTimeoutMs = 5000, sweepMs = 30000 }) {
  const channels = new Map(); // projectId -> Set<conn>
  const all = new Set(); // every open connection (also unauthenticated ones)

  function send(conn, msg) {
    if (conn.socket.readyState !== OPEN) return;
    try { conn.socket.send(JSON.stringify(msg)); } catch { /* socket is going away; close handler cleans up */ }
  }

  function leave(conn, pid) {
    conn.projects.delete(pid);
    const ch = channels.get(pid);
    if (ch) { ch.delete(conn); if (!ch.size) channels.delete(pid); }
  }

  function drop(conn) {
    clearTimeout(conn.authTimer);
    for (const pid of [...conn.projects]) leave(conn, pid);
    all.delete(conn);
  }

  function close(conn, code, reason) {
    drop(conn);
    try { conn.socket.close(code, reason); } catch { try { conn.socket.terminate(); } catch { /* already gone */ } }
  }

  function subscribe(conn, pid) {
    if (typeof pid !== 'string' || !pid || pid.length > 100) return send(conn, { type: 'error', error: 'invalid projectId' });
    const role = memberRole(pid, conn.userId);
    // Same answer as REST for non-members: do not reveal whether the project exists.
    if (!role) return send(conn, { type: 'error', error: 'project not found', projectId: pid });
    if (!conn.projects.has(pid) && conn.projects.size >= MAX_SUBSCRIPTIONS) return send(conn, { type: 'error', error: 'too many subscriptions', projectId: pid });
    let ch = channels.get(pid);
    if (!ch) channels.set(pid, (ch = new Set()));
    ch.add(conn);
    conn.projects.add(pid);
    send(conn, { type: 'subscribed', projectId: pid, role });
  }

  function onMessage(conn, raw, isBinary) {
    let msg;
    try { msg = isBinary ? null : JSON.parse(raw.toString('utf8')); } catch { msg = null; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
      if (!conn.userId) return close(conn, CLOSE_UNAUTH, 'authentication required');
      return send(conn, { type: 'error', error: 'invalid message' });
    }
    if (!conn.userId) {
      if (msg.type !== 'auth') return close(conn, CLOSE_UNAUTH, 'authentication required');
      const who = typeof msg.token === 'string' ? authenticate(msg.token) : null;
      if (!who) { send(conn, { type: 'error', error: 'invalid or expired session' }); return close(conn, CLOSE_UNAUTH, 'invalid or expired session'); }
      clearTimeout(conn.authTimer);
      conn.userId = who.userId;
      conn.tokenHash = who.tokenHash;
      return send(conn, { type: 'authed', userId: who.userId });
    }
    // Every later message re-validates the session (a logged-out token must not keep working).
    if (!sessionAlive(conn.tokenHash)) return close(conn, CLOSE_UNAUTH, 'session expired');
    switch (msg.type) {
      case 'subscribe': return subscribe(conn, msg.projectId);
      case 'unsubscribe':
        if (typeof msg.projectId === 'string') { leave(conn, msg.projectId); send(conn, { type: 'unsubscribed', projectId: msg.projectId }); }
        return undefined;
      case 'ping': return send(conn, { type: 'pong' });
      default: return send(conn, { type: 'error', error: 'unknown message type' });
    }
  }

  // Called by the /ws route for every new socket.
  function attach(socket) {
    const conn = { socket, userId: null, tokenHash: null, projects: new Set(), authTimer: null };
    all.add(conn);
    conn.authTimer = setTimeout(() => { if (!conn.userId) close(conn, CLOSE_UNAUTH, 'authentication timeout'); }, authTimeoutMs);
    socket.on('message', (raw, isBinary) => {
      try { onMessage(conn, raw, isBinary); } catch { close(conn, 1011, 'internal error'); }
    });
    socket.on('close', () => drop(conn));
    socket.on('error', () => { drop(conn); try { socket.terminate(); } catch { /* already gone */ } });
    return conn;
  }

  // Revoke one user's access to one project: tell their sockets and remove them from the channel.
  function kick(pid, uid) {
    const ch = channels.get(pid);
    if (!ch) return;
    for (const conn of [...ch]) {
      if (conn.userId !== uid) continue;
      send(conn, { type: 'revoked', projectId: pid });
      leave(conn, pid);
    }
  }

  function roleChanged(pid, uid, role) {
    const ch = channels.get(pid);
    if (!ch) return;
    for (const conn of ch) if (conn.userId === uid) send(conn, { type: 'role', projectId: pid, role });
  }

  function projectDeleted(pid) {
    const ch = channels.get(pid);
    if (!ch) return;
    for (const conn of [...ch]) { send(conn, { type: 'project-deleted', projectId: pid }); leave(conn, pid); }
    channels.delete(pid);
  }

  // Send `msg` to every subscriber of pid, re-checking session + membership per socket at send time.
  function broadcast(pid, msg) {
    const ch = channels.get(pid);
    if (!ch) return;
    for (const conn of [...ch]) {
      try {
        if (!sessionAlive(conn.tokenHash)) { close(conn, CLOSE_UNAUTH, 'session expired'); continue; }
        if (!memberRole(pid, conn.userId)) { send(conn, { type: 'revoked', projectId: pid }); leave(conn, pid); continue; }
        send(conn, msg);
      } catch { /* one bad socket must not stop the others (or the REST write that triggered this) */ }
    }
  }

  function notify({ projectId, resource, op, id = null, version = null, by = null, ...extra }) {
    broadcast(projectId, { type: 'event', projectId, resource, op, id, version, by, ...extra });
  }

  // Per-user push (not tied to a project channel): e.g. a new invite addressed to this user. Session re-checked per socket.
  function notifyUser(userId, msg) {
    for (const conn of [...all]) {
      if (conn.userId !== userId) continue;
      try {
        if (!sessionAlive(conn.tokenHash)) { close(conn, CLOSE_UNAUTH, 'session expired'); continue; }
        send(conn, msg);
      } catch { /* one bad socket must not stop the others */ }
    }
  }

  // Logout: close every socket that authenticated with this token.
  function closeToken(tokenHash) {
    for (const conn of [...all]) if (conn.tokenHash === tokenHash) close(conn, CLOSE_UNAUTH, 'logged out');
  }

  // Safety net for expired sessions (no timer per socket: sessions can outlive setTimeout's 24.8 day cap).
  const sweeper = setInterval(() => {
    for (const conn of [...all]) if (conn.tokenHash && !sessionAlive(conn.tokenHash)) close(conn, CLOSE_UNAUTH, 'session expired');
  }, sweepMs);
  sweeper.unref();

  function closeAll() {
    clearInterval(sweeper);
    for (const conn of [...all]) close(conn, 1001, 'server shutting down');
    channels.clear();
  }

  const stats = () => ({ connections: all.size, channels: channels.size });

  return { attach, kick, roleChanged, projectDeleted, broadcast, notify, notifyUser, closeToken, closeAll, stats };
}

module.exports = { createHub };
