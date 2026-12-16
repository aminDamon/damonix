#!/usr/bin/env node
'use strict';
// Manual check of the mobile gateway from outside the app logic.
//   node scripts/mobile-ws-check.js
//       Self-hosted: starts the real gateway module in this process with stub handlers (no Electron needed).
//   DAMON_MOBILE_TOKEN=<token> [DAMON_MOBILE_URL=ws://127.0.0.1:4290/ws] node scripts/mobile-ws-check.js
//       Against a running app (the token is stored in config.json under "mobileToken").
// Checks: no token is rejected (WS + HTTP), a valid token gets sessions:list, a non-allowlisted channel is refused,
// and agent:fileChange never reaches the phone while a sanitized agent:progress does.
const assert = require('assert');
const path = require('path');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const { createMobileGateway } = require('../src/main/mobile-gateway');

const wsOpen = (url) => new Promise((resolve, reject) => { const ws = new WebSocket(url); ws.once('open', () => resolve(ws)); ws.once('error', reject); });
const nextMsg = (ws, pred = () => true, ms = 3000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { ws.off('message', on); reject(new Error('timeout waiting for message')); }, ms);
  const on = (raw) => { const m = JSON.parse(raw.toString()); if (pred(m)) { clearTimeout(t); ws.off('message', on); resolve(m); } };
  ws.on('message', on);
});

async function main() {
  let gw = null;
  let url = process.env.DAMON_MOBILE_URL;
  let token = process.env.DAMON_MOBILE_TOKEN;
  const external = !!token;
  if (!external) {
    const handlers = new Map([['sessions:list', () => ({ sessions: [{ id: 's1', projectPath: 'C:/demo' }], activeSessionId: 's1' })]]);
    let t = null;
    gw = createMobileGateway({
      port: 0, host: '127.0.0.1', log: { warn: () => {} },
      tokenStore: { get: () => t, set: (v) => { t = v; } },
      getHandlers: () => handlers, hasSession: (id) => id === 's1', hasProject: (p) => p === 'C:/demo',
    });
    assert(await gw.start(), 'gateway failed to start');
    token = gw.token();
    url = `ws://127.0.0.1:${gw.port()}/ws`;
  }
  const httpBase = url.replace(/^ws/, 'http').replace(/\/ws$/, '');
  try {
    // 1) no token: rejected on WS and HTTP
    let ws = await wsOpen(url);
    ws.send(JSON.stringify({ type: 'auth' }));
    const denied = await nextMsg(ws, (m) => m.type === 'error');
    assert.strictEqual(denied.code, 'UNAUTHORIZED');
    ws.close();
    const r = await fetch(`${httpBase}/api/invoke/sessions:list`, { method: 'POST', body: '{}' });
    assert.strictEqual(r.status, 401);
    console.log('PASS  no token -> rejected (WS error UNAUTHORIZED, HTTP 401)');

    // 2) with token: sessions:list answers
    ws = await wsOpen(url);
    ws.send(JSON.stringify({ type: 'auth', token }));
    await nextMsg(ws, (m) => m.type === 'ready');
    ws.send(JSON.stringify({ type: 'invoke', id: 1, channel: 'sessions:list', args: [] }));
    const res = await nextMsg(ws, (m) => m.type === 'result' && m.id === 1);
    assert(res.result && Array.isArray(res.result.sessions), 'sessions:list returned no sessions array');
    console.log(`PASS  token -> sessions:list answered (${res.result.sessions.length} chats)`);
    const h = await fetch(`${httpBase}/api/invoke/sessions:list`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' });
    assert.strictEqual(h.status, 200);
    console.log('PASS  token -> HTTP POST /api/invoke/sessions:list 200');

    // 3) channel outside the allowlist
    ws.send(JSON.stringify({ type: 'invoke', id: 2, channel: 'fs:mutate', args: [] }));
    const no = await nextMsg(ws, (m) => m.type === 'result' && m.id === 2);
    assert.strictEqual(no.result.code, 'CHANNEL_NOT_ALLOWED');
    console.log('PASS  non-allowlisted channel refused');

    // 4) event filtering (self-hosted only: needs the in-process broadcast)
    if (gw) {
      gw.broadcast('agent:fileChange', { sessionId: 's1', path: 'src/a.js', diff: '+secret' });
      gw.broadcast('agent:progress', { sessionId: 's1', taskId: 't', type: 'tool', agent: 'coding', message: 'hi', data: { diff: '+x', path: 'a.js' } });
      const ev = await nextMsg(ws, (m) => m.type === 'event');
      assert.strictEqual(ev.channel, 'agent:progress', 'agent:fileChange must not be forwarded');
      assert(!('data' in ev.payload), 'progress data must be dropped for non-complete events');
      console.log('PASS  agent:fileChange dropped, agent:progress sanitized');
    }
    ws.close();
  } finally {
    if (gw) gw.stop();
  }
  console.log('ALL OK');
}

main().catch((err) => { console.error('FAIL ', err.message); process.exit(1); });
