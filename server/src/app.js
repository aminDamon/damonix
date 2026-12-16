'use strict';
const Fastify = require('fastify');
const websocket = require('@fastify/websocket');
const { createHub } = require('./hub');
const {
  hashPassword, verifyPassword, newToken, hashToken, newId, newInviteCode,
} = require('./auth');
const { loadConfig } = require('./config');
const { createLicenseTokens } = require('./license-token');
const { registerLicenseRoutes } = require('./license-routes');
const { registerUpdateRoutes } = require('./update-routes');

const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 };
const LIMITS = { name: 200, title: 300, body: 100000, json: 500000 };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

const str = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const ID_PROP = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,100}$' };
const parseJson = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

// Pino config used when buildApp gets logger:true. Fastify's default req serializer already omits headers/body,
// but errors and custom log lines can carry them, so these paths are censored defensively.
const LOGGER_OPTIONS = {
  level: process.env.DAMON_SERVER_LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization', 'req.headers.cookie', 'req.headers["x-admin-secret"]', 'res.headers["set-cookie"]',
      'headers.authorization', 'authorization',
      'req.body.password', 'req.body.passwordHash', 'req.body.token', 'req.body.migrationToken',
      'body.password', 'body.passwordHash', 'body.token',
      'password', 'passwordHash', 'token',
    ],
    censor: '[redacted]',
  },
};

// buildApp({ db, config }) -> Fastify instance. No listen here (see index.js),
// so tests can use app.inject() without opening a port.
function buildApp({ db, config = loadConfig(), logger = false, https = null, licenseTokens = null }) {
  // `https` = { key, cert } (PEM) makes Fastify serve https/wss itself (see index.js); null = plain http (tests, loopback).
  // logger: true -> LOGGER_OPTIONS (redacts credentials); an object/stream config is passed through as given.
  const app = Fastify({
    logger: logger === true ? LOGGER_OPTIONS : logger,
    bodyLimit: 1024 * 1024,
    trustProxy: config.trustProxy || false,
    ...(https ? { https } : {}),
  });
  const now = () => Date.now();

  // Baseline security headers (no @fastify/helmet: this is a pure JSON API, so a fixed set is enough).
  // HSTS only when this process terminates TLS itself. Browsers ignore HSTS for bare IPs, but it is correct once a domain is used.
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    // update-routes.js sets its own cache-control (no-cache for latest.yml, long-lived immutable for installers).
    if (!reply.getHeader('cache-control')) reply.header('cache-control', 'no-store');
    if (https) reply.header('strict-transport-security', 'max-age=31536000');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err.retryAfter) reply.header('retry-after', String(err.retryAfter));
    if (err instanceof HttpError) return reply.code(err.status).send({ ok: false, error: err.message, ...(err.current ? { current: err.current } : {}) });
    if (err.validation) return reply.code(400).send({ ok: false, error: err.message });
    req.log.error(err);
    return reply.code(err.statusCode && err.statusCode < 500 ? err.statusCode : 500)
      .send({ ok: false, error: err.statusCode && err.statusCode < 500 ? err.message : 'internal error' });
  });
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ ok: false, error: 'not found' }));

  // ---------- helpers ----------
  const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name, createdAt: u.created_at });

  function createSession(userId) {
    const token = newToken();
    const t = now();
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)')
      .run(hashToken(token), userId, t, t + config.sessionTtlMs);
    return token;
  }

  // Session lookup shared by REST (requireAuth) and the WebSocket auth message.
  // Returns { user, tokenHash } or null (an expired session row is deleted on the way).
  function lookupSession(token) {
    const th = hashToken(token);
    const row = db.prepare(
      `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
    ).get(th);
    if (!row || row.expires_at < now()) {
      if (row) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(th);
      return null;
    }
    return { user: row, tokenHash: th };
  }

  // preHandler: resolves req.user from "Authorization: Bearer <token>".
  async function requireAuth(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m) fail(401, 'authentication required');
    const sess = lookupSession(m[1]);
    if (!sess) fail(401, 'invalid or expired session');
    req.user = sess.user;
    req.tokenHash = sess.tokenHash;
  }
  const auth = { preHandler: requireAuth };

  // Membership check. Non-members get 404 (do not leak project existence).
  function memberRole(projectId, userId) {
    const r = db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').get(projectId, userId);
    return r ? r.role : null;
  }
  function needRole(req, min = 'viewer') {
    const role = memberRole(req.params.pid, req.user.id);
    if (!role) fail(404, 'project not found');
    if (ROLE_RANK[role] < ROLE_RANK[min]) fail(403, `requires ${min} role`);
    return role;
  }
  const touchProject = (pid) => db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now(), pid);

  // ---------- live sync hub (see hub.js; in-memory, single process, no cross-process broadcast) ----------
  const hub = createHub({
    authenticate: (token) => { const s = lookupSession(token); return s ? { userId: s.user.id, tokenHash: s.tokenHash } : null; },
    sessionAlive: (th) => {
      const r = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(th);
      return !!r && r.expires_at >= now();
    },
    memberRole,
    authTimeoutMs: config.wsAuthTimeoutMs || 5000,
    sweepMs: config.wsSweepMs || 30000,
  });
  app.decorate('hub', hub);
  app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  app.register(async (scope) => { scope.get('/ws', { websocket: true }, (socket) => { hub.attach(socket); }); });
  app.addHook('onClose', async () => hub.closeAll());

  app.get('/health', async () => ({ ok: true, service: 'damon-server', time: now() }));

  // ---------- auto-update feed (see update-routes.js) ----------
  registerUpdateRoutes(app, { config, fail });

  // ---------- auth ----------
  const credsBody = {
    type: 'object', required: ['username', 'password'], additionalProperties: false,
    properties: {
      username: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,40}$' },
      password: str(200, 8),
      displayName: str(80),
    },
  };

  app.post('/auth/register', { schema: { body: credsBody } }, async (req, reply) => {
    if (!config.openRegistration) fail(403, 'registration is closed');
    const { username, password, displayName } = req.body;
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) fail(409, 'username already taken');
    const id = newId();
    db.prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?,?,?,?,?)')
      .run(id, username, displayName || username, hashPassword(password), now());
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return reply.code(201).send({ ok: true, user: publicUser(user), token: createSession(id) });
  });

  app.post('/auth/login', { schema: { body: { ...credsBody, required: ['username', 'password'], properties: { username: str(40), password: str(200) } } } }, async (req) => {
    const lr = config.loginRate || { windowMs: 60000, ipMax: 20, userMax: 5 };
    const ipKey = `login-ip:${req.ip}`;
    const userKey = `login-user:${String(req.body.username).toLowerCase()}`;
    loginBlocked(ipKey, lr.ipMax, lr.windowMs);
    loginBlocked(userKey, lr.userMax, lr.windowMs);
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(req.body.username);
    // Same error for unknown user and wrong password.
    if (!user || !verifyPassword(req.body.password, user.password_hash)) {
      loginFailed(ipKey);
      loginFailed(userKey);
      fail(401, 'invalid credentials');
    }
    hits.delete(userKey);
    return { ok: true, user: publicUser(user), token: createSession(user.id) };
  });

  app.post('/auth/logout', auth, async (req) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.tokenHash);
    hub.closeToken(req.tokenHash);
    return { ok: true };
  });

  app.get('/me', auth, async (req) => ({ ok: true, user: publicUser(req.user) }));

  // ---------- projects ----------
  const projectOut = (p, role) => ({
    id: p.id, name: p.name, ownerId: p.owner_id, role, createdAt: p.created_at, updatedAt: p.updated_at,
  });

  app.post('/projects', { ...auth, schema: { body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: str(LIMITS.name) } } } }, async (req, reply) => {
    const id = newId();
    const t = now();
    db.transaction(() => {
      db.prepare('INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES (?,?,?,?,?)').run(id, req.body.name, req.user.id, t, t);
      db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(id, req.user.id, 'owner', t);
    })();
    return reply.code(201).send({ ok: true, project: projectOut(db.prepare('SELECT * FROM projects WHERE id = ?').get(id), 'owner') });
  });

  app.get('/projects', auth, async (req) => {
    const rows = db.prepare(
      `SELECT p.*, m.role FROM projects p JOIN project_members m ON m.project_id = p.id
       WHERE m.user_id = ? ORDER BY p.updated_at DESC`
    ).all(req.user.id);
    return { ok: true, projects: rows.map((r) => projectOut(r, r.role)) };
  });

  app.get('/projects/:pid', auth, async (req) => {
    const role = needRole(req);
    return { ok: true, project: projectOut(db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.pid), role) };
  });

  app.patch('/projects/:pid', { ...auth, schema: { body: { type: 'object', additionalProperties: false, properties: { name: str(LIMITS.name) } } } }, async (req) => {
    const role = needRole(req, 'owner');
    if (req.body.name) {
      db.prepare('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?').run(req.body.name, now(), req.params.pid);
      hub.notify({ projectId: req.params.pid, resource: 'project', op: 'update', id: req.params.pid, by: req.user.id });
    }
    return { ok: true, project: projectOut(db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.pid), role) };
  });

  app.delete('/projects/:pid', auth, async (req) => {
    needRole(req, 'owner');
    db.prepare('DELETE FROM projects WHERE id = ?').run(req.params.pid); // cascades
    hub.projectDeleted(req.params.pid);
    return { ok: true };
  });

  // ---------- members ----------
  app.get('/projects/:pid/members', auth, async (req) => {
    needRole(req);
    const rows = db.prepare(
      `SELECT u.id, u.username, u.display_name, m.role, m.joined_at FROM project_members m
       JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.joined_at`
    ).all(req.params.pid);
    return { ok: true, members: rows.map((r) => ({ userId: r.id, username: r.username, displayName: r.display_name, role: r.role, joinedAt: r.joined_at })) };
  });

  app.patch('/projects/:pid/members/:uid', { ...auth, schema: { body: { type: 'object', required: ['role'], additionalProperties: false, properties: { role: { enum: ['editor', 'viewer'] } } } } }, async (req) => {
    needRole(req, 'owner');
    const target = memberRole(req.params.pid, req.params.uid);
    if (!target) fail(404, 'member not found');
    if (target === 'owner') fail(400, 'the owner role cannot be changed');
    db.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?').run(req.body.role, req.params.pid, req.params.uid);
    hub.roleChanged(req.params.pid, req.params.uid, req.body.role);
    hub.notify({ projectId: req.params.pid, resource: 'members', op: 'update', id: req.params.uid, by: req.user.id });
    return { ok: true };
  });

  // Owner removes anyone else; any member may remove themself (leave). Owner cannot leave.
  app.delete('/projects/:pid/members/:uid', auth, async (req) => {
    const role = needRole(req);
    const self = req.params.uid === req.user.id;
    if (!self && role !== 'owner') fail(403, 'requires owner role');
    const target = memberRole(req.params.pid, req.params.uid);
    if (!target) fail(404, 'member not found');
    if (target === 'owner') fail(400, 'the owner cannot be removed; delete the project instead');
    db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(req.params.pid, req.params.uid);
    hub.kick(req.params.pid, req.params.uid); // instant revoke: their sockets get {type:"revoked"} and leave the channel
    hub.notify({ projectId: req.params.pid, resource: 'members', op: 'delete', id: req.params.uid, by: req.user.id });
    return { ok: true };
  });

  // ---------- invites ----------
  const inviteOut = (i) => ({
    id: i.id, projectId: i.project_id, code: i.code, role: i.role, createdBy: i.created_by,
    createdAt: i.created_at, expiresAt: i.expires_at, maxUses: i.max_uses, usedCount: i.used_count, revokedAt: i.revoked_at,
    inviteeUserId: i.invitee_user_id || null, declinedAt: i.declined_at || null,
  });
  // Pending = can still be accepted: not revoked, declined, expired or used up.
  const isPending = (i) => !i.revoked_at && !i.declined_at && i.expires_at >= now() && i.used_count < i.max_uses;

  app.post('/projects/:pid/invites', { ...auth, schema: { body: { type: 'object', additionalProperties: false, properties: {
    role: { enum: ['editor', 'viewer'] }, maxUses: { type: 'integer', minimum: 1, maximum: 100 }, expiresInDays: { type: 'integer', minimum: 1, maximum: 90 },
    username: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,40}$' },
  } } } }, async (req, reply) => {
    needRole(req, 'owner');
    const b = req.body || {};
    // Rate limit every invite creation per user (also stops username enumeration through 404/409).
    const ir = config.inviteRate || { windowMs: 60000, createMax: 20 };
    limited(`invite:${req.user.id}`, ir.createMax, { windowMs: ir.windowMs, message: 'too many invites, slow down' });
    let invitee = null;
    if (b.username) {
      invitee = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(b.username);
      if (!invitee) fail(404, 'user not found');
      if (memberRole(req.params.pid, invitee.id)) fail(409, 'user is already a member of this project');
      const dup = db.prepare('SELECT * FROM invites WHERE project_id = ? AND invitee_user_id = ?').all(req.params.pid, invitee.id).some(isPending);
      if (dup) fail(409, 'a pending invite for this user already exists');
    }
    const t = now();
    const id = newId();
    db.prepare(`INSERT INTO invites (id, project_id, code, role, created_by, created_at, expires_at, max_uses, invitee_user_id) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, req.params.pid, newInviteCode(), b.role || 'editor', req.user.id, t,
        t + (b.expiresInDays ? b.expiresInDays * 86400000 : config.inviteTtlMs), invitee ? 1 : (b.maxUses || 1), invitee ? invitee.id : null);
    hub.notify({ projectId: req.params.pid, resource: 'members', op: 'create', id, by: req.user.id, sub: 'invite' });
    if (invitee) hub.notifyUser(invitee.id, { type: 'invite', op: 'create', inviteId: id, projectId: req.params.pid });
    return reply.code(201).send({ ok: true, invite: inviteOut(db.prepare('SELECT * FROM invites WHERE id = ?').get(id)) });
  });

  // Inbox: pending invites addressed to the logged-in user (the code is not exposed here; use the id).
  app.get('/me/invites', auth, async (req) => {
    const rows = db.prepare(
      `SELECT i.*, p.name AS project_name, u.username AS inviter_username, u.display_name AS inviter_display_name
       FROM invites i JOIN projects p ON p.id = i.project_id JOIN users u ON u.id = i.created_by
       WHERE i.invitee_user_id = ? ORDER BY i.created_at DESC`
    ).all(req.user.id).filter(isPending);
    return { ok: true, invites: rows.map((i) => ({
      id: i.id, role: i.role, createdAt: i.created_at, expiresAt: i.expires_at,
      project: { id: i.project_id, name: i.project_name },
      inviter: { id: i.created_by, username: i.inviter_username, displayName: i.inviter_display_name },
    })) };
  });

  app.get('/projects/:pid/invites', auth, async (req) => {
    needRole(req, 'owner');
    return { ok: true, invites: db.prepare('SELECT * FROM invites WHERE project_id = ? ORDER BY created_at DESC').all(req.params.pid).map(inviteOut) };
  });

  app.delete('/projects/:pid/invites/:iid', auth, async (req) => {
    needRole(req, 'owner');
    const r = db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND project_id = ? AND revoked_at IS NULL').run(now(), req.params.iid, req.params.pid);
    if (!r.changes) fail(404, 'invite not found');
    const revoked = db.prepare('SELECT invitee_user_id FROM invites WHERE id = ?').get(req.params.iid);
    if (revoked && revoked.invitee_user_id) hub.notifyUser(revoked.invitee_user_id, { type: 'invite', op: 'revoke', inviteId: req.params.iid, projectId: req.params.pid });
    hub.notify({ projectId: req.params.pid, resource: 'members', op: 'delete', id: req.params.iid, by: req.user.id, sub: 'invite' });
    return { ok: true };
  });

  // Resolve an invite for the caller by code or by id. Unknown, revoked, declined, expired, used-up and
  // addressed-to-someone-else all look the same (404) so nothing leaks.
  function pendingInviteFor(req) {
    const inv = db.prepare('SELECT * FROM invites WHERE code = ? OR id = ?').get(req.params.code, req.params.code);
    if (!inv || !isPending(inv) || (inv.invitee_user_id && inv.invitee_user_id !== req.user.id)) fail(404, 'invite not found or no longer valid');
    return inv;
  }

  // `:code` accepts either the invite code (existing flow) or the invite id (inbox flow).
  app.post('/invites/:code/accept', auth, async (req) => {
    const inv = pendingInviteFor(req);
    if (memberRole(inv.project_id, req.user.id)) fail(409, 'already a member of this project');
    db.transaction(() => {
      db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(inv.project_id, req.user.id, inv.role, now());
      db.prepare('UPDATE invites SET used_count = used_count + 1 WHERE id = ?').run(inv.id);
    })();
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(inv.project_id);
    hub.notify({ projectId: inv.project_id, resource: 'members', op: 'create', id: req.user.id, by: req.user.id });
    return { ok: true, project: projectOut(p, inv.role) };
  });

  // Only username-addressed invites can be declined (a code invite has no addressee).
  app.post('/invites/:code/decline', auth, async (req) => {
    const inv = pendingInviteFor(req);
    if (inv.invitee_user_id !== req.user.id) fail(404, 'invite not found or no longer valid');
    db.prepare('UPDATE invites SET declined_at = ? WHERE id = ?').run(now(), inv.id);
    hub.notify({ projectId: inv.project_id, resource: 'members', op: 'update', id: inv.id, by: req.user.id, sub: 'invite' });
    return { ok: true };
  });

  // ---------- cabinet (shared document CRUD) ----------
  // Soft delete and optimistic concurrency via `version`.
  function docRoutes({ path, table, bodyProps, create, patchCols, out, listKey, itemKey }) {
    const createSchema = { type: 'object', required: bodyProps.required, additionalProperties: false, properties: bodyProps.properties };
    const patchSchema = { type: 'object', required: ['version'], additionalProperties: false, properties: { ...bodyProps.properties, version: { type: 'integer', minimum: 1 } } };
    delete patchSchema.properties.kind; // kind is immutable
    delete patchSchema.properties.id; // id is immutable (client-supplied only on create)

    const load = (req) => {
      const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`).get(req.params.id, req.params.pid);
      if (!row) fail(404, 'not found');
      return row;
    };

    app.post(`/projects/:pid/${path}`, { ...auth, schema: { body: createSchema } }, async (req, reply) => {
      needRole(req, 'editor');
      // The client may supply the id (the local app already has ids); ids are global, so a taken id (any project,
      // also a soft-deleted row) is a 409 and the client reloads.
      const id = req.body.id || newId();
      if (req.body.id && db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) fail(409, 'a document with this id already exists');
      const t = now();
      create(id, t, req);
      touchProject(req.params.pid);
      hub.notify({ projectId: req.params.pid, resource: path, op: 'create', id, version: 1, by: req.user.id });
      return reply.code(201).send({ ok: true, [itemKey]: out(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)) });
    });

    app.get(`/projects/:pid/${path}`, auth, async (req) => {
      needRole(req);
      const rows = db.prepare(`SELECT * FROM ${table} WHERE project_id = ? AND deleted_at IS NULL ORDER BY created_at`).all(req.params.pid);
      return { ok: true, [listKey]: rows.map(out) };
    });

    app.get(`/projects/:pid/${path}/:id`, auth, async (req) => {
      needRole(req);
      return { ok: true, [itemKey]: out(load(req)) };
    });

    app.patch(`/projects/:pid/${path}/:id`, { ...auth, schema: { body: patchSchema } }, async (req) => {
      needRole(req, 'editor');
      const row = load(req);
      if (req.body.version !== row.version) {
        const err = new HttpError(409, 'version conflict: the document changed since you loaded it');
        err.current = out(row);
        throw err;
      }
      const sets = [];
      const vals = [];
      for (const [prop, col, enc] of patchCols) {
        if (req.body[prop] !== undefined) { sets.push(`${col} = ?`); vals.push(enc ? enc(req.body[prop]) : req.body[prop]); }
      }
      db.prepare(`UPDATE ${table} SET ${sets.concat(['version = version + 1', 'updated_at = ?']).join(', ')} WHERE id = ?`).run(...vals, now(), row.id);
      touchProject(req.params.pid);
      const updated = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id);
      hub.notify({ projectId: req.params.pid, resource: path, op: 'update', id: row.id, version: updated.version, by: req.user.id });
      return { ok: true, [itemKey]: out(updated) };
    });

    app.delete(`/projects/:pid/${path}/:id`, auth, async (req) => {
      needRole(req, 'editor');
      const row = load(req);
      db.prepare(`UPDATE ${table} SET deleted_at = ?, version = version + 1 WHERE id = ?`).run(now(), row.id);
      touchProject(req.params.pid);
      hub.notify({ projectId: req.params.pid, resource: path, op: 'delete', id: row.id, version: row.version + 1, by: req.user.id });
      return { ok: true };
    });
  }

  const jsonSize = (v) => JSON.stringify(v).length;
  const checkJson = (v) => { if (jsonSize(v) > LIMITS.json) fail(413, 'document too large'); return JSON.stringify(v); };

  docRoutes({
    path: 'cabinet', table: 'cabinet', listKey: 'docs', itemKey: 'doc',
    bodyProps: {
      required: ['kind', 'title'],
      properties: {
        id: ID_PROP,
        kind: { enum: ['checklist', 'qa', 'note', 'article'] },
        title: str(LIMITS.title),
        body: { type: 'string', maxLength: LIMITS.body },
        items: { type: 'array', maxItems: 500, items: { type: 'object' } },
        meta: { type: 'object' },
      },
    },
    create: (id, t, req) => {
      const b = req.body;
      db.prepare(`INSERT INTO cabinet (id, project_id, kind, title, body, items, meta, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(id, req.params.pid, b.kind, b.title, b.body || '', checkJson(b.items || []), checkJson(b.meta || {}), req.user.id, t, t);
    },
    patchCols: [['title', 'title'], ['body', 'body'], ['items', 'items', checkJson], ['meta', 'meta', checkJson]],
    out: (r) => ({ id: r.id, projectId: r.project_id, kind: r.kind, title: r.title, body: r.body, items: parseJson(r.items, []), meta: parseJson(r.meta, {}), legacyId: r.legacy_id, version: r.version, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at }),
  });

  // ---------- Phase 2: migration from the local app ----------
  // Flow: POST /migrate/account (username + password + the local scrypt hash) -> migration token ->
  // POST /import (one transaction per call, idempotent through legacy_id) -> GET /migrate/summary.
  // Migration tokens are a separate, short-lived credential: normal session tokens do not work here.
  const rate = config.migrateRate || { windowMs: 60000, accountMax: 10, importMax: 30 };
  const hits = new Map(); // bucket key -> request timestamps inside the window
  function limited(key, max, { windowMs = rate.windowMs, message = 'too many migration requests, slow down' } = {}) {
    const t = now();
    const recent = (hits.get(key) || []).filter((x) => t - x < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      const err = new HttpError(429, message);
      err.retryAfter = Math.max(1, Math.ceil((recent[0] + windowMs - t) / 1000));
      throw err;
    }
    recent.push(t);
    hits.set(key, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < Math.max(windowMs, rate.windowMs))) hits.delete(k);
  }

  // Login brute-force guard: only FAILED attempts count, per IP and per username (case-insensitive).
  // Blocked buckets answer 429 + retry-after before the password is even checked.
  function loginBlocked(key, max, windowMs) {
    const t = now();
    const recent = (hits.get(key) || []).filter((x) => t - x < windowMs);
    hits.set(key, recent);
    if (recent.length >= max) {
      const err = new HttpError(429, 'too many failed login attempts, try again later');
      err.retryAfter = Math.max(1, Math.ceil((recent[0] + windowMs - t) / 1000));
      throw err;
    }
  }
  function loginFailed(key) {
    const arr = hits.get(key) || [];
    arr.push(now());
    hits.set(key, arr);
  }

  async function requireMigrationToken(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m) fail(401, 'migration token required');
    const row = db.prepare(
      `SELECT u.*, t.expires_at FROM migration_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`
    ).get(hashToken(m[1]));
    if (!row || row.expires_at < now()) fail(401, 'invalid or expired migration token');
    req.user = row;
    limited(`user:${row.id}`, rate.importMax);
  }
  const migAuth = { preHandler: requireMigrationToken };

  // ---------- license (see license-routes.js). Token signing keys come from the env only (license-token.js). ----------
  registerLicenseRoutes(app, { db, config, auth, fail, limited, now, tokens: licenseTokens || createLicenseTokens() });

  app.post('/migrate/account', {
    preHandler: async (req) => limited(`ip:${req.ip}`, rate.accountMax),
    schema: { body: { type: 'object', required: ['username', 'password', 'passwordHash'], additionalProperties: false, properties: {
      username: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,40}$' },
      password: str(200, 1),
      passwordHash: str(1000), // the local app's stored hash (scrypt$N$r$p$salt$key)
      displayName: str(80),
    } } },
  }, async (req, reply) => {
    const { username, password, passwordHash, displayName } = req.body;
    // The hash must belong to the supplied password, so nobody can plant an arbitrary hash.
    if (!verifyPassword(password, passwordHash)) fail(401, 'invalid credentials');
    let user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    let created = false;
    if (user) {
      if (!verifyPassword(password, user.password_hash)) fail(401, 'invalid credentials');
    } else {
      if (!config.openRegistration) fail(403, 'registration is closed');
      const id = newId();
      db.prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?,?,?,?,?)')
        .run(id, username, displayName || username, passwordHash, now());
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      created = true;
    }
    const t = now();
    db.prepare('DELETE FROM migration_tokens WHERE expires_at < ?').run(t);
    const token = newToken();
    db.prepare('INSERT INTO migration_tokens (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)')
      .run(hashToken(token), user.id, t, t + config.migrationTokenTtlMs);
    return reply.code(created ? 201 : 200).send({ ok: true, created, user: publicUser(user), migrationToken: token, expiresAt: t + config.migrationTokenTtlMs });
  });

  const CAB_KINDS = ['checklist', 'note', 'article']; // 'qa' is user-only and never leaves the machine
  const isId = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 100;
  const okTime = (v, dflt) => (Number.isSafeInteger(v) && v > 0 ? v : dflt);
  const MAX_DOCS = 2000;

  app.post('/import', {
    ...migAuth,
    bodyLimit: 16 * 1024 * 1024,
    schema: { body: { type: 'object', additionalProperties: false, properties: {
      projectId: str(100),
      project: { type: 'object', required: ['legacyId', 'name'], additionalProperties: false, properties: { legacyId: str(100), name: str(LIMITS.name) } },
      cabinet: { type: 'array', maxItems: MAX_DOCS, items: { type: 'object' } },
    } } },
  }, async (req) => {
    const b = req.body;
    if (!!b.projectId === !!b.project) fail(400, 'give exactly one of projectId or project');
    const cabinet = b.cabinet || [];

    // Anything that makes the request itself bad is rejected BEFORE the DB is touched: a qa doc or a
    // malformed entry rejects the whole import (nothing is written).
    const seen = new Set();
    for (const d of cabinet) {
      if (!isId(d.id)) fail(400, 'every cabinet doc needs a string id (1-100 chars)');
      if (d.kind === 'qa') fail(400, `cabinet doc "${d.id}" is kind qa; qa documents are user-only and are not migrated`);
      if (!CAB_KINDS.includes(d.kind)) fail(400, `cabinet doc "${d.id}" has an unsupported kind`);
      if (typeof d.title !== 'string' || !d.title.trim()) fail(400, `cabinet doc "${d.id}" needs a title`);
      if (d.body != null && typeof d.body !== 'string') fail(400, `cabinet doc "${d.id}" body must be text`);
      if (d.items != null && !Array.isArray(d.items)) fail(400, `cabinet doc "${d.id}" items must be a list`);
      if (seen.has(d.id)) fail(400, `duplicate cabinet id "${d.id}"`);
      seen.add(d.id);
    }

    const report = {
      imported: { cabinet: 0 }, existing: { cabinet: 0 },
      skipped: [], attachmentsSkipped: 0,
    };
    const skip = (d, reason) => report.skipped.push({ type: 'cabinet', legacyId: d.id, title: d.title.slice(0, 80), reason });
    const jsonLen = (v) => JSON.stringify(v).length;

    const run = db.transaction(() => {
      const t = now();
      let project;
      let projectCreated = false;
      if (b.projectId) {
        const role = memberRole(b.projectId, req.user.id);
        if (!role) fail(404, 'project not found');
        if (role !== 'owner') fail(403, 'requires owner role');
        project = db.prepare('SELECT * FROM projects WHERE id = ?').get(b.projectId);
      } else {
        project = db.prepare('SELECT * FROM projects WHERE owner_id = ? AND legacy_id = ?').get(req.user.id, b.project.legacyId);
        if (!project) {
          const id = newId();
          db.prepare('INSERT INTO projects (id, name, owner_id, legacy_id, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(id, b.project.name, req.user.id, b.project.legacyId, t, t);
          db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(id, req.user.id, 'owner', t);
          project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
          projectCreated = true;
        }
      }

      const hasCab = db.prepare('SELECT 1 FROM cabinet WHERE project_id = ? AND legacy_id = ?');
      const insCab = db.prepare(`INSERT INTO cabinet (id, project_id, kind, title, body, items, meta, legacy_id, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      for (const d of cabinet) {
        if (hasCab.get(project.id, d.id)) { report.existing.cabinet++; continue; } // idempotent re-import (also covers soft-deleted rows)
        if (Array.isArray(d.attachments)) report.attachmentsSkipped += d.attachments.length;
        const body = d.body || '';
        const items = Array.isArray(d.items) ? d.items : [];
        const meta = { createdByLocal: typeof d.createdBy === 'string' ? d.createdBy.slice(0, 80) : null };
        if (d.kind === 'article' && d.articleMeta && typeof d.articleMeta === 'object') meta.articleMeta = d.articleMeta;
        if (d.title.length > LIMITS.title) { skip(d, `title longer than ${LIMITS.title} chars`); continue; }
        if (body.length > LIMITS.body) { skip(d, `body longer than ${LIMITS.body} chars`); continue; }
        if (items.length > 500) { skip(d, 'more than 500 items'); continue; }
        if (jsonLen(items) > LIMITS.json) { skip(d, `items JSON larger than ${LIMITS.json} chars`); continue; }
        if (jsonLen(meta) > LIMITS.json) { skip(d, `meta JSON larger than ${LIMITS.json} chars`); continue; }
        const created = okTime(d.createdAt, t);
        insCab.run(newId(), project.id, d.kind, d.title, body, JSON.stringify(items), JSON.stringify(meta), d.id, req.user.id, created, okTime(d.updatedAt, created));
        report.imported.cabinet++;
      }

      if (report.imported.cabinet) touchProject(project.id);
      return { project: { id: project.id, legacyId: project.legacy_id, name: project.name, created: projectCreated } };
    });
    // better-sqlite3 rolls the whole transaction back when the callback throws (HttpError or DB error).
    const result = run();
    // Bulk write: one coarse cabinet resync event (id null); clients re-fetch the list.
    const pid = result.project.id;
    if (report.imported.cabinet) hub.notify({ projectId: pid, resource: 'cabinet', op: 'create', by: req.user.id });
    return { ok: true, ...result, ...report };
  });

  app.get('/migrate/summary', migAuth, async (req) => {
    const projects = db.prepare('SELECT * FROM projects WHERE owner_id = ? AND legacy_id IS NOT NULL ORDER BY created_at').all(req.user.id);
    const cabCount = db.prepare('SELECT kind, COUNT(*) c FROM cabinet WHERE project_id = ? AND legacy_id IS NOT NULL AND deleted_at IS NULL GROUP BY kind');
    return {
      ok: true,
      user: publicUser(req.user),
      projects: projects.map((p) => {
        const byKind = Object.fromEntries(cabCount.all(p.id).map((r) => [r.kind, r.c]));
        return {
          id: p.id, legacyId: p.legacy_id, name: p.name,
          cabinet: { total: Object.values(byKind).reduce((a, n) => a + n, 0), byKind },
        };
      }),
    };
  });

  return app;
}

module.exports = { buildApp, HttpError, LOGGER_OPTIONS };
