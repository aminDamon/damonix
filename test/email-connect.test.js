const test = require('node:test');
const assert = require('node:assert');
const { createEmailService, validateMessage, buildRaw, extractText } = require('../src/main/email-connect');

const fakeSafe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('X' + s), decryptString: (b) => b.toString().slice(1) };
const dec = (raw) => Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function make(over = {}) {
  let rec = over.rec || null;
  const calls = [];
  const svc = createEmailService({
    getRecord: () => rec, setRecord: (r) => { rec = r; }, safeStorage: fakeSafe, openExternal: async () => {},
    confirm: over.confirm || (async () => true),
    fetchImpl: over.fetchImpl || (async (url, o) => { calls.push({ url, o }); return { ok: true, status: 200, json: async () => ({ id: 'd1', messages: [] }) }; }),
  });
  const connected = () => ({ clientId: 'x.apps.googleusercontent.com', email: 'me@x.com', readEnabled: true, enc: fakeSafe.encryptString(JSON.stringify({ refresh_token: 'r', access_token: 'a', expiry: Date.now() + 3600e3 })).toString('base64') });
  return { svc, calls, getRec: () => rec, connected, setRec: (r) => { rec = r; } };
}

test('validateMessage rejects bad addresses and header injection is neutralised', () => {
  assert.equal(validateMessage({ to: 'bad', subject: 's', body: 'b' }).ok, false);
  assert.equal(validateMessage({ to: ['a@b.com'], subject: 's', body: '' }).ok, false);
  const v = validateMessage({ to: ['a@b.com'], subject: 'hi\r\nBcc: evil@x.com', body: 'b' });
  assert.ok(v.ok);
  assert.ok(!/[\r\n]/.test(v.value.subject));
  assert.equal(validateMessage({ to: ['a@b.com\r\nBcc: e@x.com'], subject: 's', body: 'b' }).ok, false);
});

test('buildRaw encodes UTF-8 subject/body', () => {
  const raw = dec(buildRaw({ to: ['a@b.com'], cc: [], subject: 'سلام', body: 'متن' }, 'me@x.com'));
  assert.match(raw, /^From: me@x.com\r\nTo: a@b.com\r\nSubject: =\?UTF-8\?B\?/);
  assert.ok(raw.includes(Buffer.from('متن').toString('base64')));
});

test('extractText prefers text/plain, strips html otherwise', () => {
  const b = (s) => ({ data: Buffer.from(s).toString('base64') });
  assert.equal(extractText({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: b('<p>H</p>') }, { mimeType: 'text/plain', body: b('plain') }] }), 'plain');
  assert.equal(extractText({ mimeType: 'text/html', body: b('<style>x</style><p>Hi&nbsp;there</p>') }), 'Hi there');
});

test('read/list blocked when not connected or read disabled', async () => {
  const m = make();
  await assert.rejects(() => m.svc.list(), { code: 'NOT_CONNECTED' });
  m.setRec({ ...m.connected(), readEnabled: false });
  await assert.rejects(() => m.svc.list(), { code: 'READ_DISABLED' });
});

test('draft/send do nothing without approval', async () => {
  const m = make({ confirm: async () => false });
  m.setRec(m.connected());
  const r = await m.svc.send({ to: ['a@b.com'], subject: 's', body: 'b' });
  assert.equal(r.code, 'DECLINED');
  assert.equal(m.calls.length, 0);
});

test('approved send calls Gmail once; token never stored in plain text', async () => {
  const m = make();
  m.setRec(m.connected());
  const r = await m.svc.send({ to: ['a@b.com'], subject: 's', body: 'b' });
  assert.ok(r.ok);
  assert.equal(m.calls.length, 1);
  assert.match(m.calls[0].url, /messages\/send$/);
  assert.ok(!JSON.stringify(m.getRec()).includes('refresh_token'));
});

test('concurrent expired-token callers share one refresh', async () => {
  let refreshes = 0;
  const m = make({
    fetchImpl: async (url) => {
      if (/oauth2\.googleapis\.com\/token/.test(url)) { refreshes++; await new Promise((r) => setTimeout(r, 20)); return { ok: true, status: 200, json: async () => ({ access_token: 'new', expires_in: 3600 }) }; }
      return { ok: true, status: 200, json: async () => ({ messages: [] }) };
    },
  });
  const expired = { refresh_token: 'r', access_token: 'old', expiry: Date.now() - 1000 };
  m.setRec({ ...m.connected(), enc: fakeSafe.encryptString(JSON.stringify(expired)).toString('base64') });
  await Promise.all([m.svc.list(), m.svc.list(), m.svc.list()]);
  assert.equal(refreshes, 1);
});

test('bridge requires bearer token and only marketing env carries it', async () => {
  const m = make();
  const br = await m.svc.startBridge();
  const url = `http://127.0.0.1:${br.port}/email/status`;
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer wrong' } })).status, 401);
  const ok = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${m.svc.agentEnv().DAMON_EMAIL_TOKEN}` } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).connected, false);
  m.svc.stop();
});
