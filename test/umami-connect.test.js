const test = require('node:test');
const assert = require('node:assert');
const { createUmamiService, isPublicIp } = require('../src/main/umami-connect');

const fakeSafe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('X' + s), decryptString: (b) => b.toString().slice(1) };

function make(over = {}) {
  let rec = over.rec || null;
  const calls = [];
  const svc = createUmamiService({
    getRecord: () => rec,
    setRecord: (r) => { rec = r; },
    safeStorage: fakeSafe,
    fetchImpl: over.fetchImpl || (async (url, o) => { calls.push({ url, o }); return { status: 200, body: { id: 'u1' } }; }),
  });
  return { svc, calls, getRec: () => rec, setRec: (r) => { rec = r; } };
}

test('connect with valid credentials saves and returns connected status', async () => {
  const m = make();
  const r = await m.svc.connect({ url: 'https://analytics.example.com', token: 'tok123', websiteId: 'web-1' });
  assert.ok(r.ok !== false);
  assert.equal(r.connected, true);
  assert.equal(r.url, 'https://analytics.example.com');
  assert.equal(r.websiteId, 'web-1');
  assert.equal(m.calls.length, 1);
  assert.match(m.calls[0].url, /\/api\/me$/);
  assert.equal(m.calls[0].o.headers.Authorization, 'Bearer tok123');
  // token never stored in plain text
  assert.ok(!JSON.stringify(m.getRec()).includes('tok123'));
});

test('connect with invalid token (401) returns error and does not save', async () => {
  const m = make({ fetchImpl: async () => ({ status: 401, body: {} }) });
  const r = await m.svc.connect({ url: 'https://analytics.example.com', token: 'bad', websiteId: 'web-1' });
  assert.equal(r.ok, false);
  assert.ok(/rejected/i.test(r.error));
  assert.equal(m.getRec(), null);
});

test('disconnect clears credentials', async () => {
  const m = make();
  await m.svc.connect({ url: 'https://analytics.example.com', token: 'tok123', websiteId: 'web-1' });
  assert.ok(m.getRec());
  const r = m.svc.disconnect();
  assert.equal(r.connected, false);
  assert.equal(m.getRec(), null);
});

test('status returns correct shape when connected and when not', async () => {
  const m = make();
  assert.deepEqual(m.svc.status(), { ok: true, connected: false, url: null, websiteId: null });
  await m.svc.connect({ url: 'https://analytics.example.com', token: 'tok123', websiteId: 'web-1' });
  const st = m.svc.status();
  assert.equal(st.connected, true);
  assert.equal(st.url, 'https://analytics.example.com');
  assert.equal(st.websiteId, 'web-1');
});

test('agentEnv exposes the token only once connected', async () => {
  const m = make();
  assert.deepEqual(m.svc.agentEnv(), {});
  await m.svc.connect({ url: 'https://analytics.example.com', token: 'tok123', websiteId: 'web-1' });
  const env = m.svc.agentEnv();
  assert.equal(env.DAMON_UMAMI_TOKEN, 'tok123');
  assert.equal(env.DAMON_UMAMI_URL, 'https://analytics.example.com');
  assert.equal(env.DAMON_UMAMI_WEBSITE_ID, 'web-1');
});

test('DNS rebinding: private/loopback hosts are rejected', () => {
  assert.equal(isPublicIp('127.0.0.1'), false);
  assert.equal(isPublicIp('10.0.0.5'), false);
  assert.equal(isPublicIp('192.168.1.1'), false);
  assert.equal(isPublicIp('172.16.0.1'), false);
  assert.equal(isPublicIp('169.254.1.1'), false);
  assert.equal(isPublicIp('::1'), false);
  assert.equal(isPublicIp('fe80::1'), false);
  assert.equal(isPublicIp('8.8.8.8'), true);
  assert.equal(isPublicIp('2606:4700:4700::1111'), true);
});

test('connect rejects a non-http(s) URL and a missing token/websiteId', async () => {
  const m = make();
  assert.equal((await m.svc.connect({ url: 'ftp://x.com', token: 't', websiteId: 'w' })).ok, false);
  assert.equal((await m.svc.connect({ url: 'https://x.com', token: '', websiteId: 'w' })).ok, false);
  assert.equal((await m.svc.connect({ url: 'https://x.com', token: 't', websiteId: '' })).ok, false);
  assert.equal(m.getRec(), null);
});
