'use strict';
// Mobile gateway: auth, allowlist, failed-auth rate limit and event filtering (in-process, stub handlers, no Electron).
const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { createMobileGateway, resolveBind, pickLanIPv4, withGatewayCsp } =require('../src/main/mobile-gateway');

async function makeGateway() {
  const handlers = new Map([['sessions:list', () => ({ sessions: [{ id: 's1' }], activeSessionId: 's1' })]]);
  let stored = null;
  const gw = createMobileGateway({
    port: 0, host: '127.0.0.1', log: { warn: () => {} },
    tokenStore: { get: () => stored, set: (v) => { stored = v; } },
    getHandlers: () => handlers, hasSession: (id) => id === 's1', hasProject: (p) => p === 'C:/demo',
  });
  assert(await gw.start(), 'gateway failed to start');
  return { gw, token: gw.token(), http: `http://127.0.0.1:${gw.port()}`, ws: `ws://127.0.0.1:${gw.port()}/ws` };
}

const wsOpen = (url) => new Promise((resolve, reject) => { const w = new WebSocket(url); w.once('open', () => resolve(w)); w.once('error', reject); });
const nextMsg = (w, pred = () => true, ms = 3000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { w.off('message', on); reject(new Error('timeout waiting for message')); }, ms);
  const on = (raw) => { const m = JSON.parse(raw.toString()); if (pred(m)) { clearTimeout(t); w.off('message', on); resolve(m); } };
  w.on('message', on);
});
async function authed(env) {
  const w = await wsOpen(env.ws);
  const ready = nextMsg(w, (m) => m.type === 'ready');
  w.send(JSON.stringify({ type: 'auth', token: env.token }));
  await ready;
  return w;
}

test('no token is rejected on WS and HTTP', async () => {
  const env = await makeGateway();
  try {
    const w = await wsOpen(env.ws);
    const err = nextMsg(w, (m) => m.type === 'error');
    w.send(JSON.stringify({ type: 'auth' }));
    assert.strictEqual((await err).code, 'UNAUTHORIZED');
    w.close();
    const r = await fetch(`${env.http}/api/invoke/sessions:list`, { method: 'POST', body: '{}' });
    assert.strictEqual(r.status, 401);
  } finally { env.gw.stop(); }
});

test('valid token gets an answer on an allowed channel (WS and HTTP)', async () => {
  const env = await makeGateway();
  try {
    const w = await authed(env);
    const res = nextMsg(w, (m) => m.type === 'result' && m.id === 1);
    w.send(JSON.stringify({ type: 'invoke', id: 1, channel: 'sessions:list', args: [] }));
    assert(Array.isArray((await res).result.sessions));
    w.close();
    const h = await fetch(`${env.http}/api/invoke/sessions:list`, { method: 'POST', headers: { Authorization: `Bearer ${env.token}` }, body: '{}' });
    assert.strictEqual(h.status, 200);
    assert(Array.isArray((await h.json()).sessions));
  } finally { env.gw.stop(); }
});

test('channel outside the allowlist is refused', async () => {
  const env = await makeGateway();
  try {
    const w = await authed(env);
    const res = nextMsg(w, (m) => m.type === 'result' && m.id === 2);
    w.send(JSON.stringify({ type: 'invoke', id: 2, channel: 'fs:mutate', args: [] }));
    assert.strictEqual((await res).result.code, 'CHANNEL_NOT_ALLOWED');
    assert.strictEqual(env.gw.isInvokeAllowed('fs:mutate'), false);
    w.close();
  } finally { env.gw.stop(); }
});

test('rate limit: 5 failed auths per minute per IP, the 6th is blocked (even with the right token)', async () => {
  const env = await makeGateway();
  try {
    for (let i = 0; i < 5; i += 1) {
      const r = await fetch(`${env.http}/api/invoke/sessions:list`, { method: 'POST', headers: { Authorization: 'Bearer wrong' }, body: '{}' });
      assert.strictEqual(r.status, 401, `attempt ${i + 1}`);
    }
    const blocked = await fetch(`${env.http}/api/invoke/sessions:list`, { method: 'POST', headers: { Authorization: 'Bearer wrong' }, body: '{}' });
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual((await blocked.json()).code, 'RATE_LIMITED');
    const good = await fetch(`${env.http}/api/invoke/sessions:list`, { method: 'POST', headers: { Authorization: `Bearer ${env.token}` }, body: '{}' });
    assert.strictEqual(good.status, 429);
    // the WS path shares the same counter
    const w = await wsOpen(env.ws);
    const err = nextMsg(w, (m) => m.type === 'error');
    w.send(JSON.stringify({ type: 'auth', token: env.token }));
    assert.strictEqual((await err).code, 'RATE_LIMITED');
    w.close();
  } finally { env.gw.stop(); }
});

test('events: agent:fileChange is dropped, agent:progress is sanitized, other chats are filtered', async () => {
  const env = await makeGateway();
  try {
    const w = await authed(env);
    const got = [];
    w.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.type === 'event') got.push(m); });
    env.gw.broadcast('agent:fileChange', { sessionId: 's1', path: 'src/a.js', diff: '+secret' });
    env.gw.broadcast('agent:progress', { sessionId: 'other', taskId: 't', type: 'tool', message: 'x' });
    env.gw.broadcast('agent:progress', { sessionId: 's1', taskId: 't', type: 'tool', agent: 'coding', message: 'hi', data: { diff: '+x', path: 'a.js' } });
    await new Promise((r) => setTimeout(r, 200));
    assert.strictEqual(got.length, 1, 'only the s1 agent:progress event may arrive');
    assert.strictEqual(got[0].channel, 'agent:progress');
    assert.strictEqual(got[0].payload.sessionId, 's1');
    assert(!('data' in got[0].payload), 'progress data must be dropped for non-complete events');
    w.close();
  } finally { env.gw.stop(); }
});

test('resolveBind stays on loopback unless DAMON_MOBILE_HOST=0.0.0.0', () => {
  assert.deepStrictEqual(resolveBind({}), { port: 4290, host: '127.0.0.1' });
  assert.strictEqual(resolveBind({ DAMON_MOBILE_HOST: '192.168.1.5' }).host, '127.0.0.1');
  assert.strictEqual(resolveBind({ DAMON_MOBILE_HOST: '0.0.0.0' }).host, '0.0.0.0');
});

test('static PWA files: served without a token, SPA fallback, no traversal, invoke unaffected', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-mobile-static-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>app</title>');
  fs.writeFileSync(path.join(dir, 'manifest.webmanifest'), '{"name":"x"}');
  fs.writeFileSync(path.join(dir, 'assets', 'a.js'), 'console.log(1)');
  fs.writeFileSync(path.join(path.dirname(dir), 'damon-secret.txt'), 'secret');
  const handlers = new Map([['sessions:list', () => ({ sessions: [] })]]);
  let stored = null;
  const gw = createMobileGateway({
    port: 0, host: '127.0.0.1', staticDir: dir, log: { warn: () => {} },
    tokenStore: { get: () => stored, set: (v) => { stored = v; } },
    getHandlers: () => handlers, hasSession: () => true, hasProject: () => true,
  });
  assert(await gw.start());
  const base = `http://127.0.0.1:${gw.port()}`;
  try {
    let r = await fetch(`${base}/`);
    assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/);
    r = await fetch(`${base}/manifest.webmanifest`);
    assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /application\/manifest\+json/);
    r = await fetch(`${base}/assets/a.js`);
    assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/);
    r = await fetch(`${base}/some/client/route`); // SPA fallback
    assert.strictEqual(r.status, 200); assert.match(await r.text(), /<title>app<\/title>/);
    assert.strictEqual((await fetch(`${base}/assets/missing.js`)).status, 404); // real 404 for a missing file
    assert.strictEqual((await fetch(`${base}/..%2fdamon-secret.txt`)).status, 404); // traversal
    assert.strictEqual((await fetch(`${base}/%2e%2e/damon-secret.txt`)).status, 404);
    assert.strictEqual((await fetch(`${base}/x%00.html`)).status, 404);
    r = await fetch(`${base}/health`); assert.strictEqual((await r.json()).ok, true);
    r = await fetch(`${base}/api/invoke/sessions:list`, { method: 'POST', headers: { Authorization: `Bearer ${gw.token()}` }, body: '{}' });
    assert.strictEqual(r.status, 200);
    r = await fetch(`${base}/api/invoke/sessions:list`, { method: 'POST', body: '{}' });
    assert.strictEqual(r.status, 401); // still token-gated
  } finally { gw.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.join(path.dirname(dir), 'damon-secret.txt'), { force: true }); }
});

test("index.html CSP gets this host's ws:// origin (older Safari); a forged Host header cannot inject policy", async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
  const csp = "default-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-mobile-csp-'));
  fs.writeFileSync(path.join(dir, 'index.html'), `<meta http-equiv="Content-Security-Policy" content="${csp}"><title>app</title>`);
  let stored = null;
  const gw = createMobileGateway({
    port: 0, host: '127.0.0.1', staticDir: dir, log: { warn: () => {} },
    tokenStore: { get: () => stored, set: (v) => { stored = v; } },
    getHandlers: () => new Map(), hasSession: () => true, hasProject: () => true,
  });
  assert(await gw.start());
  const get = (hostHeader) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: gw.port(), path: '/', headers: { Host: hostHeader } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b));
    }).on('error', reject);
  });
  try {
    assert.match(await get('192.168.1.6:4290'), /connect-src 'self' ws:\/\/192\.168\.1\.6:4290 wss:\/\/192\.168\.1\.6:4290;/);
    const forged = await get('x; script-src *');
    assert.match(forged, /connect-src 'self';/); // unchanged, nothing injected
    assert.doesNotMatch(forged, /script-src \*/);
  } finally { gw.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
  assert.strictEqual(withGatewayCsp(Buffer.from('<p>no csp</p>'), 'h:1').toString(), '<p>no csp</p>');
});

test('company / mission state: allowed per project, secrets scrubbed, controls validated', async () => {
  const calls = [];
  const handlers = new Map([
    ['founder:get', (_e, a) => { calls.push(['founder:get', a]); return { ok: true, state: { enabled: true, pending: [{ proposal: { name: 'x', env: { API_KEY: 'sk-secret' } } }] }, limits: {} }; }],
    ['autopilot:get', (_e, a) => { calls.push(['autopilot:get', a]); return { ok: true, state: { mission: { title: 'M', budgetTokens: 5, tokens: 1 } }, account: { fiveHourPct: 12 } }; }],
    ['autopilot:control', (_e, a) => { calls.push(['autopilot:control', a]); return { ok: true, state: { mission: { status: 'paused' } } }; }],
    ['founder:set-mode', (_e, a) => { calls.push(['founder:set-mode', a]); return { ok: true, state: {} }; }],
  ]);
  let stored = null;
  const gw = createMobileGateway({
    port: 0, host: '127.0.0.1', log: { warn: () => {} },
    tokenStore: { get: () => stored, set: (v) => { stored = v; } },
    getHandlers: () => handlers, hasSession: () => true, hasProject: (p) => p === 'C:/demo',
  });
  assert(await gw.start());
  const call = async (channel, payload) => (await fetch(`http://127.0.0.1:${gw.port()}/api/invoke/${encodeURIComponent(channel)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${gw.token()}` }, body: JSON.stringify({ args: [payload] }),
  })).json();
  try {
    let r = await call('founder:get', { projectPath: 'C:/demo', extra: 'dropped' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(JSON.stringify(r).includes('sk-secret'), false, 'env must not reach the phone');
    assert.deepStrictEqual(calls[0][1], { projectPath: 'C:/demo' }); // only the picked fields reach the handler
    r = await call('autopilot:get', { projectPath: 'C:/demo' });
    assert.strictEqual(r.state.mission.title, 'M'); assert.strictEqual(r.account.fiveHourPct, 12);
    assert.strictEqual((await call('autopilot:get', { projectPath: 'C:/other' })).code, 'NO_PROJECT'); // another project
    assert.strictEqual((await call('autopilot:control', { projectPath: 'C:/demo', action: 'pause' })).ok, true);
    assert.strictEqual((await call('autopilot:control', { projectPath: 'C:/demo', action: 'rm -rf' })).code, 'BAD_ARGS');
    assert.strictEqual((await call('founder:set-mode', { projectPath: 'C:/demo', mode: 'hacker' })).code, 'BAD_ARGS');
    assert.strictEqual((await call('founder:set-mode', { projectPath: 'C:/demo', mode: 'autopilot' })).ok, true);
    assert.strictEqual((await call('autopilot:start', { projectPath: 'C:/demo' })).code, 'CHANNEL_NOT_ALLOWED'); // missions are started on the computer
    assert.strictEqual((await call('founder:fire', { projectPath: 'C:/demo' })).code, 'CHANNEL_NOT_ALLOWED');
  } finally { gw.stop(); }
});

test('chat management from the phone: new chat only in an open project, inputs reduced, delete/add-project not allowed', async () => {
  const seen = {};
  const handlers = new Map([
    ['sessions:create', (_e, ...a) => { seen.create = a; return { ok: true, session: { id: 'n1', projectPath: a[0] } }; }],
    ['sessions:rename', (_e, ...a) => { seen.rename = a; return { ok: true, title: a[1] }; }],
    ['sessions:pin', (_e, ...a) => { seen.pin = a; return { ok: true, pinned: a[1] }; }],
    ['sessions:setPower', (_e, ...a) => { seen.power = a; return { ok: true, power: a[1] }; }],
    ['sessions:delete', () => ({ ok: true })],
  ]);
  let stored = null;
  const gw = createMobileGateway({
    port: 0, host: '127.0.0.1', log: { warn: () => {} },
    tokenStore: { get: () => stored, set: (v) => { stored = v; } },
    getHandlers: () => handlers, hasSession: (id) => id === 's1', hasProject: (p) => p === 'C:/demo',
  });
  assert(await gw.start());
  const call = async (channel, ...args) => (await fetch(`http://127.0.0.1:${gw.port()}/api/invoke/${encodeURIComponent(channel)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${gw.token()}` }, body: JSON.stringify({ args }),
  })).json();
  try {
    let r = await call('sessions:create', 'C:/demo', { newChat: false, autoTask: { id: 'x' }, activate: true, title: 'Ideas' });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(seen.create, ['C:/demo', { newChat: true, activate: false, title: 'Ideas' }]); // autoTask dropped, desktop chat not switched
    assert.strictEqual((await call('sessions:create', 'C:/not-open', {})).code, 'NO_PROJECT'); // no new projects from the network
    assert.strictEqual((await call('sessions:rename', 's1', '  ')).code, 'BAD_ARGS');
    assert.strictEqual((await call('sessions:rename', 's2', 'x')).code, 'NO_SESSION');
    assert.strictEqual((await call('sessions:rename', 's1', 'Plan')).title, 'Plan');
    assert.strictEqual((await call('sessions:pin', 's1', 'yes')).pinned, false); // only a real boolean pins
    assert.strictEqual((await call('sessions:pin', 's1', true)).pinned, true);
    assert.strictEqual((await call('sessions:setPower', 's1', 'high')).power, 'high');
    assert.strictEqual((await call('sessions:delete', 's1')).code, 'CHANNEL_NOT_ALLOWED'); // deleting a chat stays on the computer
  } finally { gw.stop(); }
});

test('phone: a new project only in a folder the computer allows; history is read and saved; folder browser is picked-args only', async () => {
  const seen = {};
  const handlers = new Map([
    ['sessions:create', (_e, ...a) => { seen.create = a; return { ok: true, session: { id: 'n2', projectPath: a[0] } }; }],
    ['chatlog:load', (_e, id) => ({ ok: true, messages: [{ id: 'm1', role: 'user', text: 'hi', at: 1 }], id })],
    ['chatlog:save', (_e, ...a) => { seen.save = a; return { ok: true }; }],
    ['mobile:browse', (_e, a) => { seen.browse = a; return { ok: true, path: '', dirs: [] }; }],
  ]);
  let stored = null;
  const gw = createMobileGateway({
    port: 0, host: '127.0.0.1', log: { warn: () => {} },
    tokenStore: { get: () => stored, set: (v) => { stored = v; } },
    getHandlers: () => handlers, hasSession: (id) => id === 's1', hasProject: (p) => p === 'C:/demo',
    canAddProject: (p) => p === 'D:/work/new-site',
  });
  assert(await gw.start());
  const call = async (channel, ...args) => (await fetch(`http://127.0.0.1:${gw.port()}/api/invoke/${encodeURIComponent(channel)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${gw.token()}` }, body: JSON.stringify({ args }),
  })).json();
  try {
    assert.strictEqual((await call('sessions:create', 'D:/work/new-site', { newChat: false, title: 'T' })).ok, true); // a new project
    assert.deepStrictEqual(seen.create, ['D:/work/new-site', { newChat: true, activate: false, title: 'T' }]);
    assert.strictEqual((await call('sessions:create', 'C:/Users/me/.ssh', {})).code, 'NO_PROJECT'); // refused by the computer's folder rules
    assert.strictEqual((await call('chatlog:load', 's1')).messages[0].id, 'm1');
    assert.strictEqual((await call('chatlog:load', 's9')).code, 'NO_SESSION'); // another chat is not readable
    const many = Array.from({ length: 450 }, (_, i) => ({ id: `m${i}`, role: 'user', text: 'x' }));
    assert.strictEqual((await call('chatlog:save', 's1', many)).ok, true);
    assert.strictEqual(seen.save[1].length, 300); assert.strictEqual(seen.save[1][299].id, 'm449'); // the newest 300
    assert.strictEqual((await call('chatlog:save', 's9', many)).code, 'NO_SESSION');
    assert.strictEqual((await call('mobile:browse', { path: 'D:/work', evil: 'x' })).ok, true);
    assert.deepStrictEqual(seen.browse, { path: 'D:/work' });
    assert.strictEqual((await call('mobile:browse', { path: 42 })).code, 'BAD_ARGS');
  } finally { gw.stop(); }
});

test('autopilot advisor from the phone: send/model inputs reduced, apply target checked, saving a file is not allowed', async () => {
  const seen = {};
  const rec = (k, ret) => (_e, a) => { seen[k] = a; return { ok: true, ...ret }; };
  const handlers = new Map([
    ['autopilot:advisor-get', rec('get', { advisor: { messages: [{ id: 'a1', text: 'hi', env: { K: 'sk-secret' } }] } })],
    ['autopilot:advisor-send', rec('send', { message: { id: 'a2' } })],
    ['autopilot:advisor-model', rec('model', { advisor: {} })],
    ['autopilot:advisor-reset', rec('reset', { advisor: {} })],
    ['autopilot:advisor-compact', rec('compact', { advisor: {} })],
    ['autopilot:advisor-apply', rec('apply', { proposal: {} })],
    ['autopilot:advisor-save', rec('save', { path: 'C:/x.md' })],
  ]);
  let stored = null;
  const gw = createMobileGateway({
    port: 0, host: '127.0.0.1', log: { warn: () => {} },
    tokenStore: { get: () => stored, set: (v) => { stored = v; } },
    getHandlers: () => handlers, hasSession: () => true, hasProject: (p) => p === 'C:/demo',
  });
  assert(await gw.start());
  const call = async (channel, payload) => (await fetch(`http://127.0.0.1:${gw.port()}/api/invoke/${encodeURIComponent(channel)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${gw.token()}` }, body: JSON.stringify({ args: [payload] }),
  })).json();
  const P = 'C:/demo';
  try {
    const g = await call('autopilot:advisor-get', { projectPath: P });
    assert.strictEqual(JSON.stringify(g).includes('sk-secret'), false); // scrubbed
    assert.strictEqual((await call('autopilot:advisor-get', { projectPath: 'C:/other' })).code, 'NO_PROJECT');
    const files = Array.from({ length: 9 }, (_, i) => ({ name: `f${i}.md`, text: 'body', extra: 'x' }));
    const r = await call('autopilot:advisor-send', { projectPath: P, text: 'plan it', attachments: files, draft: { title: 'T', budgetTokens: 5, nested: { a: 1 }, 'bad key!': 1, ok: true }, evil: 'x' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(seen.send.attachments.length, 6); // at most 6 files
    assert.deepStrictEqual(Object.keys(seen.send.attachments[0]).sort(), ['name', 'text']);
    assert.deepStrictEqual(seen.send.draft, { title: 'T', budgetTokens: 5, ok: true }); // scalars with plain names only
    assert.strictEqual('evil' in seen.send, false);
    assert.strictEqual((await call('autopilot:advisor-send', { projectPath: P, text: '   ' })).code, 'BAD_PROMPT');
    await call('autopilot:advisor-model', { projectPath: P, model: 'sonnet', evil: 1 });
    assert.deepStrictEqual(seen.model, { projectPath: P, model: 'sonnet' });
    await call('autopilot:advisor-model', { projectPath: P, model: { x: 1 } });
    assert.strictEqual(seen.model.model, null);
    assert.strictEqual((await call('autopilot:advisor-apply', { projectPath: P, messageId: 'a2', target: 'mission' })).ok, true);
    assert.strictEqual((await call('autopilot:advisor-apply', { projectPath: P, messageId: 'a2', target: 'rm' })).code, 'BAD_ARGS');
    assert.strictEqual((await call('autopilot:advisor-reset', { projectPath: P })).ok, true);
    assert.strictEqual((await call('autopilot:advisor-compact', { projectPath: P })).ok, true);
    assert.strictEqual((await call('autopilot:advisor-save', { projectPath: P, messageId: 'a2' })).code, 'CHANNEL_NOT_ALLOWED'); // would open a save dialog on the computer
  } finally { gw.stop(); }
});

test('pickLanIPv4 prefers the real Wi-Fi/Ethernet adapter over virtual ones', () => {
  const nic = (address, internal = false) => [{ family: 'IPv4', address, internal }];
  const nets = {
    'vEthernet (Default Switch)': nic('172.18.80.1'),
    'vEthernet (WSL)': nic('172.23.48.1'),
    'VMware Network Adapter VMnet8': nic('192.168.200.1'),
    singbox_tun: nic('172.19.0.1'),
    'Wi-Fi 2': nic('192.168.1.6'),
    'Loopback Pseudo-Interface 1': nic('127.0.0.1', true),
  };
  assert.strictEqual(pickLanIPv4(nets), '192.168.1.6');
  // only virtual adapters: fall back to the first non-internal IPv4
  assert.strictEqual(pickLanIPv4({ 'vEthernet (WSL)': nic('172.23.48.1'), lo: nic('127.0.0.1', true) }), '172.23.48.1');
  // a non-virtual adapter without a Wi-Fi/Ethernet name beats virtual ones
  assert.strictEqual(pickLanIPv4({ 'vEthernet (WSL)': nic('172.23.48.1'), en0: nic('10.0.0.5') }), '10.0.0.5');
  assert.strictEqual(pickLanIPv4({}), '127.0.0.1');
});

test('pickLanIPv4 never returns a link-local 169.254.x.x address', () => {
  const nic = (address) => [{ family: 'IPv4', address, internal: false }];
  assert.strictEqual(pickLanIPv4({ 'Ethernet 5': nic('169.254.170.174'), 'Wi-Fi 2': nic('192.168.1.6') }), '192.168.1.6');
  assert.strictEqual(pickLanIPv4({ 'Wi-Fi 2': nic('192.168.1.6'), 'Ethernet 5': nic('169.254.170.174') }), '192.168.1.6');
  // a non-virtual-name-filtered fallback still works without link-local
  assert.strictEqual(pickLanIPv4({ 'Ethernet 5': nic('169.254.170.174'), 'vEthernet (WSL)': nic('172.23.48.1') }), '172.23.48.1');
  // only link-local addresses: loopback
  assert.strictEqual(pickLanIPv4({ 'Ethernet 5': nic('169.254.170.174') }), '127.0.0.1');
});
