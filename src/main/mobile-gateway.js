'use strict';
// HTTP + WebSocket gateway for the mobile PWA. It exposes an explicit allowlist of the desktop IPC handlers and fans
// a filtered set of main -> renderer events out to authenticated WS clients. Pure Node (no electron import) so it can
// be tested outside the app. The desktop IPC path is untouched: handlers are the very same functions ipcMain uses.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { IPC } = require('../shared/constants');

const DEFAULT_PORT = 4290; // 4180 belongs to server/ (shared-server); keep this one separate
const MAX_BODY = 1024 * 1024;
const MAX_CLIENTS = 8;
const AUTH_TIMEOUT_MS = 5000;
const FAIL_LIMIT = 5; // failed auth attempts per IP per window
const FAIL_WINDOW_MS = 60000;
const MAX_PROMPT_CHARS = 20000;

// How each allowed channel names the chat / project it touches, so the boundary check is explicit per channel.
// session: index of the sessionId argument (or 'payload' = object/string payload); project: index of the projectPath.
const INVOKE = new Map([
  [IPC.SESSIONS_LIST, {}],
  [IPC.SEND_PROMPT, { session: 1, needSession: true }],
  // Chat management. A new chat only goes into a project the computer already has (project = arg 0); adding projects, and deleting chats, stay on the computer.
  [IPC.SESSION_CREATE, { project: 0, orNewFolder: true }], // a project the computer has open, or a folder the phone browsed to (canAddProject)
  ['mobile:browse', { pick: ['path'] }], // folder names only, see mobile-paths.js
  ['chatlog:load', { session: 0, needSession: true }],
  ['chatlog:save', { session: 0, needSession: true }],
  [IPC.SESSION_RENAME, { session: 0, needSession: true }],
  [IPC.SESSION_PIN, { session: 0, needSession: true }],
  [IPC.SESSION_SET_POWER, { session: 0, needSession: true }],
  [IPC.CONFIRMATION_RESPONSE, { session: 1, needSession: true }],
  [IPC.GOAL_GET, { session: 'payload', needSession: true }],
  [IPC.GOAL_START, { session: 'payload', needSession: true }],
  [IPC.GOAL_PAUSE, { session: 'payload', needSession: true }],
  [IPC.GOAL_RESUME, { session: 'payload', needSession: true }],
  [IPC.GOAL_CANCEL, { session: 'payload', needSession: true }],
  [IPC.GOAL_RAISE_BUDGET, { session: 'payload', needSession: true }],
  [IPC.GOAL_ANSWER, { session: 'payload', needSession: true }],
  ['cabinet:list', { project: 0 }],
  ['cabinet:mutate', { project: 'payload' }],
  ['cabinet:answer', { session: 1, needSession: true }],
  ['usage:report', { usage: true }],
  // Company (Founder) and mission (Autopilot) state so the phone shows the real thing instead of demo data. State is scrubbed
  // (no env / token-like keys); mode switches and mission controls are the same idle-checked handlers the desktop uses.
  [IPC.FOUNDER_GET, { project: 'payload', pick: ['projectPath'], result: 'state' }],
  [IPC.FOUNDER_SET_MODE, { project: 'payload', pick: ['projectPath', 'mode'], enum: { mode: ['classic', 'founder', 'autopilot'] }, result: 'state' }],
  [IPC.AUTOPILOT_GET, { project: 'payload', pick: ['projectPath'], result: 'state' }],
  [IPC.AUTOPILOT_CONTROL, { project: 'payload', pick: ['projectPath', 'action'], enum: { action: ['pause', 'resume', 'finish', 'stop', 'accept', 'reassess'] }, result: 'state' }],
  [IPC.AUTOPILOT_ACCOUNT, { project: 'payload', pick: ['projectPath'], result: 'state' }],
  // The Autopilot advisor chat (read-only consultant). "Save the brief as .md" is left out: it opens a save dialog on the computer.
  [IPC.AUTOPILOT_ADVISOR_GET, { project: 'payload', pick: ['projectPath'], result: 'state' }],
  [IPC.AUTOPILOT_ADVISOR_SEND, { project: 'payload', result: 'state' }],
  [IPC.AUTOPILOT_ADVISOR_MODEL, { project: 'payload', result: 'state' }],
  [IPC.AUTOPILOT_ADVISOR_RESET, { project: 'payload', pick: ['projectPath'], result: 'state' }],
  [IPC.AUTOPILOT_ADVISOR_COMPACT, { project: 'payload', pick: ['projectPath'], result: 'state' }],
  [IPC.AUTOPILOT_ADVISOR_APPLY, { project: 'payload', pick: ['projectPath', 'messageId', 'target'], enum: { target: ['form', 'mission'] }, result: 'state' }],
]);

/** A flat object of scalars (the advisor's "draft" mission form): at most 30 keys, plain names, bounded values; anything else is dropped. */
function scalarObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = {};
  for (const [k, val] of Object.entries(v).slice(0, 30)) {
    if (!/^[A-Za-z0-9_]{1,40}$/.test(k)) continue;
    if (typeof val === 'string') out[k] = val.slice(0, 130000);
    else if (typeof val === 'number' && Number.isFinite(val)) out[k] = val;
    else if (typeof val === 'boolean' || val === null) out[k] = val;
  }
  return out;
}

const SECRET_KEY = /^(env|apikey|api_key|token|secret|password|headers|authorization|cookie)$/i;
/** Deep copy for the network: drops secret-looking keys, caps depth, list length and string size. */
function scrub(v, depth = 0) {
  if (depth > 14) return undefined;
  if (Array.isArray(v)) return v.slice(0, 2000).map((x) => scrub(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = scrub(val, depth + 1);
    return out;
  }
  return typeof v === 'string' && v.length > 200000 ? v.slice(0, 200000) : v;
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);

// Outbound events: channel -> sanitizer(payload) returning the payload to send, or null to drop. Anything not listed
// here (agent:fileChange with paths/diffs, install/rules dialogs, update status, ...) never reaches the phone.
const EVENTS = new Map([
  [IPC.PROGRESS, (p) => {
    const out = { sessionId: p.sessionId, taskId: p.taskId, type: str(p.type, 40), agent: str(p.agent, 60), message: str(p.message, 4000) };
    const d = p.data;
    if (p.type === 'complete' && d && typeof d === 'object') out.data = { response: str(d.response, 100000) };
    else if (p.type === 'confirmation_needed' && d && typeof d === 'object') out.data = { target: str(d.target, 60), remaining: d.remaining };
    return out; // no diff / edits / file path fields, no raw tool payloads
  }],
  [IPC.CONFIRMATION_REQUIRED, (p) => ({ sessionId: p.sessionId, taskId: p.taskId, agent: p.agent, remaining: p.remaining, message: str(p.message, 2000) })],
  ['autopilot:advisor-changed', (p) => ({ projectPath: str(p && p.projectPath, 2000) })],
  ['autopilot:changed', (p) => ({ projectPath: str(p && p.projectPath, 2000) })],
  [IPC.FOUNDER_CHANGED, (p) => ({ projectPath: str(p && p.projectPath, 2000) })],
  ['cabinet:proposals', (p) => ({ sessionId: p.sessionId, taskId: p.taskId, agent: p.agent, proposals: p.proposals })],
  ['cabinet:changed', (p) => ({ projectPath: p.projectPath })],
  [IPC.GOAL_UPDATE, (p) => p],
  [IPC.GOAL_BUDGET_REACHED, (p) => p],
  [IPC.TASK_FINISHED, (p) => p],
  ['dialog:resolved', (p) => p], // first answer (desktop or phone) won; the other side should close its dialog
]);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.map': 'application/json; charset=utf-8',
};

/**
 * The built index.html carries a strict CSP (`connect-src 'self'`) for the Electron window. A phone reaches the gateway
 * over WebSocket on this very host; CSP3 lets 'self' cover that, but older Safari/WebViews do not, and the page would
 * silently never connect. Served from the gateway only, the CSP also lists this host's ws:// and wss:// origin (taken
 * from the Host header, shape-checked so a forged header cannot inject anything into the policy).
 */
function withGatewayCsp(html, hostHeader) {
  const host = typeof hostHeader === 'string' && /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(hostHeader) ? hostHeader : null;
  if (!host) return html;
  const text = html.toString('utf8');
  const next = text.replace(/connect-src 'self'(?=[;"])/, `connect-src 'self' ws://${host} wss://${host}`);
  return next === text ? html : Buffer.from(next, 'utf8');
}

function createMobileGateway({ tokenStore, getHandlers, hasSession, hasProject, canAddProject = () => false, port, host, staticDir = path.join(__dirname, '../renderer/dist'), log = console }) {
  let server = null;
  let wss = null;
  let boundPort = null;
  const clients = new Set(); // authenticated sockets
  const fails = new Map(); // ip -> [timestamps]

  const eq = (a, b) => {
    const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const token = () => {
    let t = tokenStore.get();
    if (typeof t !== 'string' || t.length < 32) { t = crypto.randomBytes(32).toString('hex'); tokenStore.set(t); }
    return t;
  };
  const tooMany = (ip) => {
    const now = Date.now();
    const list = (fails.get(ip) || []).filter((t) => now - t < FAIL_WINDOW_MS);
    fails.set(ip, list);
    return list.length >= FAIL_LIMIT;
  };
  const fail = (ip) => { const l = fails.get(ip) || []; l.push(Date.now()); fails.set(ip, l); };
  const checkToken = (ip, given) => {
    if (tooMany(ip)) return 'RATE_LIMITED';
    if (typeof given === 'string' && eq(given, token())) return null;
    fail(ip);
    return 'UNAUTHORIZED';
  };

  /** Validate and run one allowed channel. Returns { ok:false, code } style errors; throws never. */
  async function invoke(channel, args) {
    const rule = INVOKE.get(channel);
    const handler = rule && getHandlers().get(channel);
    if (!rule || !handler) return { ok: false, code: 'CHANNEL_NOT_ALLOWED', error: 'Unknown or disallowed channel.' };
    let a = Array.isArray(args) ? args.slice(0, 6) : [];
    const payloadObj = a[0] && typeof a[0] === 'object' ? a[0] : null;
    const sidOf = (v) => (v && typeof v === 'object' ? v.sessionId || v.sid : v);
    // Chat / project boundary: ids must belong to the signed-in account's current chats.
    if (rule.session !== undefined) {
      const sid = rule.session === 'payload' ? sidOf(a[0]) : a[rule.session];
      if (typeof sid !== 'string' || !hasSession(sid)) {
        if (rule.needSession) return { ok: false, code: 'NO_SESSION', error: 'Unknown chat.' };
      }
    }
    if (rule.project !== undefined) {
      const pp = rule.project === 'payload' ? (payloadObj && payloadObj.projectPath) : a[rule.project];
      if (typeof pp !== 'string' || !(hasProject(pp) || (rule.orNewFolder && canAddProject(pp)))) return { ok: false, code: 'NO_PROJECT', error: 'Unknown project, or a folder that is not allowed.' };
    }
    if (rule.pick) { // object payload with only the listed string fields, each checked against its allowed values
      const o = payloadObj || {};
      const next = {};
      for (const k of rule.pick) {
        const val = o[k];
        if (val === undefined) continue;
        if (typeof val !== 'string' || val.length > 2000 || (rule.enum && rule.enum[k] && !rule.enum[k].includes(val))) return { ok: false, code: 'BAD_ARGS', error: 'Invalid ' + k + '.' };
        next[k] = val;
      }
      a = [next];
    }
    if (rule.usage) {
      const o = payloadObj || {};
      if (o.sessionId !== undefined && (typeof o.sessionId !== 'string' || !hasSession(o.sessionId))) return { ok: false, code: 'NO_SESSION', error: 'Unknown chat.' };
      if (o.projectPath !== undefined && (typeof o.projectPath !== 'string' || !hasProject(o.projectPath))) return { ok: false, code: 'NO_PROJECT', error: 'Unknown project.' };
      a = [{ scope: o.scope, range: o.range, sessionId: o.sessionId, projectPath: o.projectPath }];
    }
    if (channel === IPC.SEND_PROMPT) {
      const [prompt, sid, taskId, maxCost] = a;
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_CHARS) return { ok: false, code: 'BAD_PROMPT', error: 'Invalid prompt.' };
      // goalTask (6th arg) is never accepted from the network: it would impersonate an internal goal iteration.
      a = [prompt, sid, typeof taskId === 'string' ? taskId : undefined, typeof maxCost === 'number' && maxCost > 0 ? maxCost : undefined];
    } else if (channel === IPC.SESSION_CREATE) {
      // Only { newChat, title }: no autoTask marker, and the desktop's active chat is not switched under the user.
      const title = a[1] && typeof a[1] === 'object' ? str(a[1].title, 80) : undefined;
      a = [a[0], { newChat: true, activate: false, ...(title ? { title } : {}) }];
    } else if (channel === IPC.AUTOPILOT_ADVISOR_SEND) {
      const o = payloadObj || {};
      if (typeof o.text !== 'string' || !o.text.trim() || o.text.length > MAX_PROMPT_CHARS) return { ok: false, code: 'BAD_PROMPT', error: 'Invalid message.' };
      const attachments = Array.isArray(o.attachments)
        ? o.attachments.slice(0, 6).filter((x) => x && typeof x.text === 'string').map((x) => ({ name: str(x.name, 200) || 'file', text: x.text.slice(0, 200000) }))
        : [];
      const draft = scalarObject(o.draft);
      a = [{ projectPath: o.projectPath, text: o.text, ...(attachments.length ? { attachments } : {}), ...(draft ? { draft } : {}) }];
    } else if (channel === IPC.AUTOPILOT_ADVISOR_MODEL) {
      const o = payloadObj || {};
      a = [{ projectPath: o.projectPath, model: typeof o.model === 'string' && o.model.trim() ? o.model.slice(0, 100) : null }];
    } else if (channel === 'chatlog:save') {
      // Same limits the desktop handler applies, applied before it so one oversized call cannot cost the socket.
      a = [a[0], Array.isArray(a[1]) ? a[1].slice(-300) : []];
    } else if (channel === IPC.SESSION_RENAME) {
      if (typeof a[1] !== 'string' || !a[1].trim()) return { ok: false, code: 'BAD_ARGS', error: 'A chat needs a name.' };
      a = [a[0], a[1].slice(0, 120)];
    } else if (channel === IPC.SESSION_PIN) {
      a = [a[0], a[1] === true];
    } else if (channel === IPC.SESSION_SET_POWER) {
      a = [a[0], typeof a[1] === 'string' ? a[1].slice(0, 20) : ''];
    } else if (channel === IPC.CONFIRMATION_RESPONSE || channel === 'cabinet:answer') {
      a = [a[0], a[1], typeof a[2] === 'string' ? a[2] : undefined];
    }
    try {
      const res = await handler({ sender: null, mobile: true }, ...a);
      return rule.result === 'state' ? scrub(res) : res;
    } catch (err) {
      return { ok: false, code: err && err.code ? String(err.code) : 'HANDLER_ERROR', error: err && err.message ? String(err.message) : 'Failed.' };
    }
  }

  function broadcast(channel, payload) {
    if (!clients.size) return;
    const sanitize = EVENTS.get(channel);
    if (!sanitize || !payload || typeof payload !== 'object') return;
    if (payload.sessionId !== undefined && !hasSession(payload.sessionId)) return; // account boundary
    if (payload.projectPath !== undefined && !hasProject(payload.projectPath)) return;
    let out;
    try { out = sanitize(payload); } catch { return; }
    if (!out) return;
    let msg;
    try { msg = JSON.stringify({ type: 'event', channel, payload: out }); } catch { return; }
    for (const ws of clients) if (ws.readyState === 1) ws.send(msg);
  }

  const cors = (res) => {
    res.setHeader('Access-Control-Allow-Origin', '*'); // bearer token, no cookies: no ambient authority to protect
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  };
  const json = (res, code, body) => { cors(res); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

  // Static PWA files (the built renderer). GET only, confined to staticDir, no token: it is public HTML/JS/CSS.
  // Unknown paths without a file extension fall back to index.html (SPA routes); unknown files with one are a real 404.
  const staticRoot = path.resolve(staticDir);
  async function serveStatic(pathname, res, hostHeader) {
    const notFound = () => json(res, 404, { ok: false, error: 'Not found.' });
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { return notFound(); }
    if (rel.includes('\0')) return notFound();
    const wanted = path.resolve(staticRoot, '.' + (rel.startsWith('/') ? rel : '/' + rel));
    if (wanted !== staticRoot && !wanted.startsWith(staticRoot + path.sep)) return notFound();
    const readFile = async (p) => { const st = await fs.promises.stat(p); return st.isFile() ? fs.promises.readFile(p) : null; };
    let file = wanted; let data = null;
    try { data = await readFile(file); } catch { /* missing */ }
    if (!data) {
      const ext = path.extname(wanted).toLowerCase();
      if (ext && ext !== '.html') return notFound();
      file = path.join(staticRoot, 'index.html');
      try { data = await readFile(file); } catch { /* missing */ }
      if (!data) return notFound();
    }
    const base = path.basename(file);
    if (base === 'index.html') data = withGatewayCsp(data, hostHeader);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      // index/sw/manifest must revalidate so an app update reaches the phone; hashed assets can be cached.
      'Cache-Control': /^(index\.html|sw\.js|manifest\.webmanifest|pwa-register\.js)$/.test(base) ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(data);
  }

  function onRequest(req, res) {
    const ip = req.socket.remoteAddress || '?';
    if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); res.end(); return; }
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
    const m = /^\/api\/invoke\/(.+)$/.exec(url.pathname);
    if (req.method === 'GET' && !m) return void serveStatic(url.pathname, res, req.headers.host);
    if (!(req.method === 'POST' && m)) return json(res, 404, { ok: false, error: 'Not found.' });
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const bad = checkToken(ip, bearer && bearer[1]);
    if (bad) return json(res, bad === 'RATE_LIMITED' ? 429 : 401, { ok: false, code: bad });
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { json(res, 413, { ok: false, code: 'TOO_LARGE' }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', async () => {
      if (size > MAX_BODY) return;
      let body = {};
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return json(res, 400, { ok: false, code: 'BAD_JSON' }); }
      let channel;
      try { channel = decodeURIComponent(m[1]); } catch { return json(res, 400, { ok: false, code: 'BAD_CHANNEL' }); }
      const result = await invoke(channel, body && body.args);
      json(res, 200, result === undefined ? { ok: true } : result);
    });
  }

  function onConnection(ws, req) {
    const ip = req.socket.remoteAddress || '?';
    let authed = false;
    const timer = setTimeout(() => { if (!authed) ws.close(1008, 'auth timeout'); }, AUTH_TIMEOUT_MS);
    const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    const accept = () => {
      if (clients.size >= MAX_CLIENTS) { send({ type: 'error', code: 'TOO_MANY_CLIENTS' }); ws.close(1013, 'busy'); return; }
      authed = true; clearTimeout(timer); clients.add(ws); send({ type: 'ready' });
    };
    const hdr = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (hdr) {
      const bad = checkToken(ip, hdr[1]);
      if (bad) { send({ type: 'error', code: bad }); ws.close(1008, bad); clearTimeout(timer); return; }
      accept();
    }
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch { return send({ type: 'error', code: 'BAD_JSON' }); }
      if (!msg || typeof msg !== 'object') return;
      if (!authed) {
        if (msg.type !== 'auth') { send({ type: 'error', code: 'UNAUTHORIZED' }); ws.close(1008, 'unauthorized'); return; }
        const bad = checkToken(ip, msg.token);
        if (bad) { send({ type: 'error', code: bad }); ws.close(1008, bad); return; }
        return accept();
      }
      if (msg.type === 'invoke') {
        const result = await invoke(typeof msg.channel === 'string' ? msg.channel : '', msg.args);
        send({ type: 'result', id: msg.id, result: result === undefined ? { ok: true } : result });
      } else if (msg.type === 'ping') send({ type: 'pong' });
    });
    ws.on('close', () => { clearTimeout(timer); clients.delete(ws); });
    ws.on('error', () => { clearTimeout(timer); clients.delete(ws); });
  }

  let pingTimer = null;
  return {
    token,
    port: () => boundPort,
    broadcast,
    isInvokeAllowed: (channel) => INVOKE.has(channel),
    start() {
      return new Promise((resolve) => {
        server = http.createServer(onRequest);
        wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_BODY });
        wss.on('connection', onConnection);
        server.once('error', (err) => { log.warn(`[mobile-gateway] not started: ${err.message}`); resolve(false); });
        server.listen(port === undefined ? DEFAULT_PORT : port, host || '127.0.0.1', () => {
          boundPort = server.address().port;
          pingTimer = setInterval(() => { for (const ws of clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 30000);
          if (pingTimer.unref) pingTimer.unref();
          resolve(true);
        });
      });
    },
    stop() {
      clearInterval(pingTimer);
      for (const ws of clients) { try { ws.terminate(); } catch { /* gone */ } }
      clients.clear();
      try { wss && wss.close(); } catch { /* closed */ }
      try { server && server.close(); } catch { /* closed */ }
    },
  };
}

/** Port/host from env: LAN exposure only with an explicit DAMON_MOBILE_HOST=0.0.0.0; anything else stays on loopback. */
function resolveBind(env = process.env) {
  const p = Number(env.DAMON_MOBILE_PORT);
  const port = Number.isInteger(p) && p >= 0 && p < 65536 ? p : DEFAULT_PORT;
  const host = env.DAMON_MOBILE_HOST === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
  return { port, host };
}

const VIRTUAL_NIC = ['vethernet', 'virtual', 'vmware', 'vmnet', 'hyper-v', 'wsl', 'tun', 'tap', 'loopback', 'hotspot shield', 'default switch', 'npcap', 'docker'];
const REAL_NIC = ['wi-fi', 'wlan', 'wireless', 'ethernet'];

/** 169.254.0.0/16 (APIPA): the adapter got no DHCP lease, so a phone can never reach it. */
function isLinkLocal(address) {
  const p = String(address).split('.');
  return Number(p[0]) === 169 && Number(p[1]) === 254;
}

/** Best LAN IPv4 from os.networkInterfaces(): never link-local; real Wi-Fi/Ethernet first, then any non-virtual, then any other, else loopback. */
function pickLanIPv4(nets) {
  const cands = [];
  for (const [name, list] of Object.entries(nets || {})) {
    for (const n of list || []) {
      if ((n.family === 'IPv4' || n.family === 4) && !n.internal && n.address && !isLinkLocal(n.address)) cands.push({ name: String(name).toLowerCase(), address: n.address });
    }
  }
  const virtual = (c) => VIRTUAL_NIC.some((v) => c.name.includes(v));
  const real = cands.filter((c) => !virtual(c));
  const hit = real.find((c) => REAL_NIC.some((r) => c.name.includes(r))) || real[0] || cands[0];
  return hit ? hit.address : '127.0.0.1';
}

module.exports = { scrub, withGatewayCsp, createMobileGateway, resolveBind, pickLanIPv4, DEFAULT_PORT };
