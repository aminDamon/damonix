'use strict';
/**
 * Email connection for the marketing agent (Gmail, OAuth 2.0 PKCE, loopback redirect).
 * - No raw password is ever stored. The user supplies a Google "Desktop app" OAuth client id (secret optional);
 *   tokens are encrypted with Electron safeStorage (Windows DPAPI / Credential-Manager-backed) before they touch disk.
 * - Scopes: gmail.readonly (read) + gmail.compose (drafts / send). Nothing else.
 * - Agents never get tokens. They call a local bridge (127.0.0.1, random port, per-run bearer token passed only to the
 *   marketing process env). Creating a draft and sending both require an explicit native approval dialog in main.
 */
const http = require('http');
const crypto = require('crypto');

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const LIMITS = { LIST_MAX: 25, BODY_CHARS: 8000, SEND_BODY: 50000, SUBJECT: 300, RECIPIENTS: 20 };
const EMAIL_RE = /^[^\s<>"',;()]+@[^\s<>"',;()]+\.[^\s<>"',;()]+$/;

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function cleanHeader(v) { return String(v == null ? '' : v).replace(/[\r\n\0]+/g, ' ').trim(); }

function validateMessage(m) {
  const errors = [];
  const to = (Array.isArray(m && m.to) ? m.to : String((m && m.to) || '').split(/[,;]/)).map((x) => String(x).trim()).filter(Boolean);
  const cc = (Array.isArray(m && m.cc) ? m.cc : String((m && m.cc) || '').split(/[,;]/)).map((x) => String(x).trim()).filter(Boolean);
  if (!to.length) errors.push('"to" is required');
  if (to.length + cc.length > LIMITS.RECIPIENTS) errors.push(`max ${LIMITS.RECIPIENTS} recipients`);
  for (const a of [...to, ...cc]) if (!EMAIL_RE.test(a)) errors.push(`invalid address: ${a.slice(0, 80)}`);
  const subject = cleanHeader(m && m.subject).slice(0, LIMITS.SUBJECT);
  const body = String((m && m.body) || '');
  if (!body.trim()) errors.push('"body" is required');
  if (body.length > LIMITS.SEND_BODY) errors.push('body too long');
  const threadId = m && m.threadId ? String(m.threadId).replace(/[^\w-]/g, '').slice(0, 64) : '';
  const inReplyTo = m && m.inReplyTo ? cleanHeader(m.inReplyTo).slice(0, 300) : '';
  if (errors.length) return { ok: false, error: errors.join('; ') };
  return { ok: true, value: { to, cc, subject, body, threadId, inReplyTo } };
}

/** RFC 5322 message, UTF-8 safe (RFC 2047 subject, base64 body), base64url for the Gmail API. */
function buildRaw({ to, cc, subject, body, inReplyTo }, from) {
  const h = [];
  if (from) h.push(`From: ${cleanHeader(from)}`);
  h.push(`To: ${to.join(', ')}`);
  if (cc && cc.length) h.push(`Cc: ${cc.join(', ')}`);
  h.push(`Subject: =?UTF-8?B?${Buffer.from(subject || '', 'utf8').toString('base64')}?=`);
  if (inReplyTo) { h.push(`In-Reply-To: ${inReplyTo}`); h.push(`References: ${inReplyTo}`); }
  h.push('MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64');
  const bodyB64 = Buffer.from(body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return b64url(h.join('\r\n') + '\r\n\r\n' + bodyB64);
}

function decodePart(data) { return Buffer.from(String(data || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); }

function extractText(payload) {
  if (!payload) return '';
  const walk = (p, mime) => {
    if (p.mimeType === mime && p.body && p.body.data) return decodePart(p.body.data);
    for (const c of p.parts || []) { const r = walk(c, mime); if (r) return r; }
    return '';
  };
  let t = walk(payload, 'text/plain');
  if (!t) t = walk(payload, 'text/html').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  return t.trim();
}

const hdr = (payload, name) => ((payload && payload.headers || []).find((x) => x.name.toLowerCase() === name) || {}).value || '';

function createEmailService({ getRecord, setRecord, safeStorage, openExternal, confirm, fetchImpl, featureGuard }) {
  // License feature flag ("gmail"): featureGuard() throws an Error with code FEATURE_LOCKED when the license lacks it.
  const guard = () => { if (featureGuard) featureGuard(); };
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  let bridge = null; // { server, port, token }
  let pendingConnect = null;

  const canEncrypt = () => !!(safeStorage && safeStorage.isEncryptionAvailable());
  const seal = (obj) => safeStorage.encryptString(JSON.stringify(obj)).toString('base64');
  const unseal = (enc) => JSON.parse(safeStorage.decryptString(Buffer.from(enc, 'base64')));

  function status() {
    const r = getRecord();
    return { ok: true, connected: !!(r && r.enc), email: r && r.email || '', clientId: r && r.clientId || '', readEnabled: !!(r && r.readEnabled), encryption: canEncrypt(), scopes: SCOPES };
  }

  async function tokenRequest(params) {
    const res = await doFetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new Error(j.error_description || j.error || `token request failed (${res.status})`);
    return j;
  }

  // Concurrent callers (list() fans out several Gmail calls) share one refresh instead of racing and overwriting each other.
  let refreshing = null;
  function accessToken() {
    if (refreshing) return refreshing;
    const p = loadAccessToken();
    refreshing = p;
    const clear = () => { if (refreshing === p) refreshing = null; };
    p.then(clear, clear);
    return p;
  }

  async function loadAccessToken() {
    const r = getRecord();
    if (!r || !r.enc) throw Object.assign(new Error('Email is not connected.'), { code: 'NOT_CONNECTED' });
    const t = unseal(r.enc);
    if (t.access_token && t.expiry && Date.now() < t.expiry - 60000) return t.access_token;
    const p = { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: r.clientId };
    if (t.clientSecret) p.client_secret = t.clientSecret;
    let j;
    try { j = await tokenRequest(p); } catch (e) {
      if (/invalid_grant/.test(e.message)) { setRecord(null); throw Object.assign(new Error('Email access was revoked. Connect again.'), { code: 'NOT_CONNECTED' }); }
      throw e;
    }
    const next = { ...t, access_token: j.access_token, expiry: Date.now() + (j.expires_in || 3600) * 1000 };
    setRecord({ ...r, enc: seal(next) });
    return next.access_token;
  }

  async function api(path, opts = {}) {
    const token = await accessToken();
    const res = await doFetch(GMAIL + path, { ...opts, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((j.error && j.error.message) || `Gmail API error (${res.status})`);
    return j;
  }

  /** Interactive connect. Opens the system browser; resolves when the loopback redirect delivers the code. */
  async function connect({ clientId, clientSecret }) {
    guard();
    if (!canEncrypt()) return { ok: false, error: 'Secure storage (OS encryption) is not available; refusing to store tokens.' };
    clientId = String(clientId || '').trim();
    clientSecret = String(clientSecret || '').trim();
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) return { ok: false, error: 'Enter a valid Google OAuth client id (…apps.googleusercontent.com).' };
    if (pendingConnect) return { ok: false, error: 'A connection attempt is already in progress.' };
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    let server;
    try {
      const code = await new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
          const u = new URL(req.url, 'http://127.0.0.1');
          if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
          const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
          res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(ok ? '<p>Connected. You can close this tab and return to Damonix.</p>' : '<p>Authorization failed. You can close this tab.</p>');
          if (ok) resolve(u.searchParams.get('code')); else reject(new Error(u.searchParams.get('error') || 'Authorization failed.'));
        });
        pendingConnect = server;
        const timer = setTimeout(() => reject(new Error('Timed out waiting for authorization.')), 3 * 60 * 1000);
        server.on('close', () => clearTimeout(timer));
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
          const redirect = `http://127.0.0.1:${server.address().port}/callback`;
          server.redirect = redirect;
          const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256', state });
          Promise.resolve(openExternal(`${AUTH_URL}?${q}`)).catch(reject);
        });
      });
      const p = { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: server.redirect, code_verifier: verifier };
      if (clientSecret) p.client_secret = clientSecret;
      const j = await tokenRequest(p);
      if (!j.refresh_token) throw new Error('Google did not return a refresh token. Remove the app from your Google account permissions and retry.');
      const tokens = { refresh_token: j.refresh_token, access_token: j.access_token, expiry: Date.now() + (j.expires_in || 3600) * 1000, clientSecret };
      const prof = await (await doFetch(`${GMAIL}/profile`, { headers: { Authorization: `Bearer ${j.access_token}` } })).json();
      setRecord({ clientId, email: prof.emailAddress || '', readEnabled: true, enc: seal(tokens) });
      return status();
    } catch (e) {
      return { ok: false, error: e.message };
    } finally {
      pendingConnect = null;
      try { server && server.close(); } catch { /* ignore */ }
    }
  }

  async function disconnect() {
    const r = getRecord();
    if (r && r.enc && canEncrypt()) {
      try { const t = unseal(r.enc); await doFetch(`${REVOKE_URL}?token=${encodeURIComponent(t.refresh_token)}`, { method: 'POST' }); } catch { /* best effort */ }
    }
    setRecord(null);
    return status();
  }

  function setReadEnabled(on) {
    guard();
    const r = getRecord();
    if (!r) return status();
    setRecord({ ...r, readEnabled: !!on });
    return status();
  }

  const requireRead = () => {
    guard();
    const r = getRecord();
    if (!r || !r.enc) throw Object.assign(new Error('Email is not connected.'), { code: 'NOT_CONNECTED' });
    if (!r.readEnabled) throw Object.assign(new Error('Reading email is turned off by the user.'), { code: 'READ_DISABLED' });
  };

  async function list({ query, max } = {}) {
    requireRead();
    const n = Math.max(1, Math.min(LIMITS.LIST_MAX, parseInt(max, 10) || 10));
    const q = new URLSearchParams({ maxResults: String(n) });
    if (query) q.set('q', String(query).slice(0, 300));
    const j = await api(`/messages?${q}`);
    const out = [];
    for (const m of (j.messages || []).slice(0, n)) {
      const d = await api(`/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
      out.push({ id: d.id, threadId: d.threadId, from: hdr(d.payload, 'from'), subject: hdr(d.payload, 'subject'), date: hdr(d.payload, 'date'), snippet: d.snippet });
    }
    return { ok: true, messages: out };
  }

  async function read({ id }) {
    requireRead();
    if (!/^[\w-]{6,64}$/.test(String(id || ''))) return { ok: false, error: 'Invalid message id.' };
    const d = await api(`/messages/${id}?format=full`);
    const text = extractText(d.payload);
    return { ok: true, message: { id: d.id, threadId: d.threadId, from: hdr(d.payload, 'from'), to: hdr(d.payload, 'to'), subject: hdr(d.payload, 'subject'), date: hdr(d.payload, 'date'), messageId: hdr(d.payload, 'message-id'), body: text.slice(0, LIMITS.BODY_CHARS), truncated: text.length > LIMITS.BODY_CHARS } };
  }

  async function draft(input) {
    guard();
    const r = getRecord();
    if (!r || !r.enc) throw Object.assign(new Error('Email is not connected.'), { code: 'NOT_CONNECTED' });
    const v = validateMessage(input);
    if (!v.ok) return v;
    if (!(await confirm({ action: 'draft', account: r.email, ...v.value }))) return { ok: false, code: 'DECLINED', error: 'The user declined this draft.' };
    const msg = { raw: buildRaw(v.value, r.email) };
    if (v.value.threadId) msg.threadId = v.value.threadId;
    const d = await api('/drafts', { method: 'POST', body: JSON.stringify({ message: msg }) });
    return { ok: true, draftId: d.id };
  }

  async function send(input) {
    guard();
    const r = getRecord();
    if (!r || !r.enc) throw Object.assign(new Error('Email is not connected.'), { code: 'NOT_CONNECTED' });
    const v = validateMessage(input);
    if (!v.ok) return v;
    if (!(await confirm({ action: 'send', account: r.email, ...v.value }))) return { ok: false, code: 'DECLINED', error: 'The user declined to send this email.' };
    const msg = { raw: buildRaw(v.value, r.email) };
    if (v.value.threadId) msg.threadId = v.value.threadId;
    const d = await api('/messages/send', { method: 'POST', body: JSON.stringify(msg) });
    return { ok: true, id: d.id };
  }

  /** Local HTTP bridge for the marketing agent. Bearer token + exact Host check (anti DNS-rebinding), POST JSON only. */
  function startBridge() {
    if (bridge) return Promise.resolve(bridge);
    const token = b64url(crypto.randomBytes(32));
    const actions = { list, read, draft, send, status: async () => status() };
    const server = http.createServer((req, res) => {
      const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
      const port = server.address().port;
      const auth = String(req.headers.authorization || '');
      const a = Buffer.from(auth), b = Buffer.from(`Bearer ${token}`);
      if (req.headers.host !== `127.0.0.1:${port}` || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return reply(401, { ok: false, error: 'Unauthorized.' });
      const action = req.method === 'POST' && req.url.startsWith('/email/') ? req.url.slice(7).split('?')[0] : '';
      if (!Object.prototype.hasOwnProperty.call(actions, action)) return reply(404, { ok: false, error: 'Unknown action. Use list|read|draft|send|status.' });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 200000) req.destroy(); });
      req.on('end', async () => {
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { return reply(400, { ok: false, error: 'Invalid JSON.' }); }
        try { reply(200, await actions[action](body)); } catch (e) { reply(200, { ok: false, code: e.code || 'ERROR', error: e.message }); }
      });
    });
    return new Promise((resolve) => {
      server.on('error', () => resolve(null));
      server.listen(0, '127.0.0.1', () => { bridge = { server, port: server.address().port, token }; resolve(bridge); });
    });
  }

  /** Env vars for the marketing agent process only (empty until the bridge is listening). */
  function agentEnv() {
    try { guard(); } catch { return {}; } // no bridge URL/token for the agent without the "gmail" feature
    return bridge ? { DAMON_EMAIL_URL: `http://127.0.0.1:${bridge.port}/email`, DAMON_EMAIL_TOKEN: bridge.token } : {};
  }

  function stop() { try { bridge && bridge.server.close(); } catch { /* ignore */ } bridge = null; try { pendingConnect && pendingConnect.close(); } catch { /* ignore */ } }

  return { status, connect, disconnect, setReadEnabled, list, read, draft, send, startBridge, agentEnv, stop };
}

module.exports = { createEmailService, validateMessage, buildRaw, extractText, SCOPES, LIMITS };
