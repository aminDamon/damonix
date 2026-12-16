// TLS guard in server/src/index.js: a public bind needs TLS (or an explicit plaintext opt-in).
const test = require('node:test');
const assert = require('node:assert');
const { loadTls } = require('../src/index');
const { loadConfig } = require('../src/config');

test('loadTls: loopback without TLS is fine (null = plain http)', () => {
  assert.strictEqual(loadTls(loadConfig({})), null);
  assert.strictEqual(loadTls(loadConfig({ DAMON_SERVER_HOST: '127.0.0.1' })), null);
});

test('loadTls: a non-loopback bind without TLS is refused unless plaintext is explicitly allowed', () => {
  assert.throws(() => loadTls(loadConfig({ DAMON_SERVER_HOST: '0.0.0.0' })), /without TLS/);
  assert.strictEqual(loadTls(loadConfig({ DAMON_SERVER_HOST: '0.0.0.0', DAMON_SERVER_ALLOW_PLAINTEXT: '1' })), null);
});

test('loadTls: key and cert must be set together', () => {
  assert.throws(() => loadTls(loadConfig({ DAMON_SERVER_TLS_KEY: '/x/key.pem' })), /both/i);
  assert.throws(() => loadTls(loadConfig({ DAMON_SERVER_TLS_CERT: '/x/cert.pem' })), /both/i);
});

test('config: login rate limit defaults exist', () => {
  const lr = loadConfig({}).loginRate;
  assert.ok(lr.ipMax > lr.userMax && lr.userMax > 0 && lr.windowMs > 0);
});
