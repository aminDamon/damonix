// Audit hardening: log redaction, security headers, trustProxy, expired-row purge, WAL checkpoint, DB file mode.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Writable } = require('stream');
const { buildApp, LOGGER_OPTIONS } = require('../src/app');
const { openDb } = require('../src/db');
const { loadConfig } = require('../src/config');
const { purgeExpired, runMaintenance, startMaintenance } = require('../src/maintenance');

const mk = (env = {}, opts = {}) => {
  const db = openDb(':memory:');
  const app = buildApp({ db, config: loadConfig(env), ...opts });
  return { db, app };
};

test('logger redacts authorization and password fields', async () => {
  let out = '';
  const stream = new Writable({ write(chunk, _e, cb) { out += chunk; cb(); } });
  const { app } = mk({}, { logger: { ...LOGGER_OPTIONS, level: 'info', stream } });
  const reg = await app.inject({ method: 'POST', url: '/auth/register', payload: { username: 'logger1', password: 'hunter2hunter2' } });
  const token = reg.json().token;
  app.log.info({ req: { headers: { authorization: `Bearer ${token}` } }, body: { password: 'hunter2hunter2' }, password: 'hunter2hunter2' }, 'probe');
  // A real authenticated request plus a 5xx-style error log carrying the header.
  await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${token}` } });
  app.log.error({ req: { headers: { authorization: `Bearer ${token}` } }, err: new Error('boom') }, 'failed');
  await app.close();
  assert.ok(out.includes('probe'), 'logger wrote output');
  assert.ok(!out.includes(token), 'session token must not appear in logs');
  assert.ok(!out.includes('hunter2hunter2'), 'password must not appear in logs');
  assert.ok(out.includes('[redacted]'));
});

test('responses carry security headers; HSTS only when serving TLS', async () => {
  const { app } = mk();
  const r = await app.inject({ method: 'GET', url: '/health' });
  assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
  assert.strictEqual(r.headers['x-frame-options'], 'DENY');
  assert.strictEqual(r.headers['cache-control'], 'no-store');
  assert.ok(r.headers['content-security-policy']);
  assert.strictEqual(r.headers['strict-transport-security'], undefined);
  await app.close();
});

test('config: trustProxy defaults to false and refuses a blanket true', () => {
  assert.strictEqual(loadConfig({}).trustProxy, false);
  assert.strictEqual(loadConfig({ DAMON_SERVER_TRUST_PROXY: '0' }).trustProxy, false);
  assert.strictEqual(loadConfig({ DAMON_SERVER_TRUST_PROXY: '1' }).trustProxy, 1);
  assert.deepStrictEqual(loadConfig({ DAMON_SERVER_TRUST_PROXY: '10.0.0.1, 10.1.0.0/16' }).trustProxy, ['10.0.0.1', '10.1.0.0/16']);
  assert.throws(() => loadConfig({ DAMON_SERVER_TRUST_PROXY: 'true' }), /not allowed/);
});

test('without trustProxy a spoofed X-Forwarded-For cannot dodge the per-IP login limit', async () => {
  const { app } = mk();
  const lr = loadConfig({}).loginRate;
  let last;
  for (let i = 0; i <= lr.ipMax; i++) {
    last = await app.inject({
      method: 'POST', url: '/auth/login', remoteAddress: '203.0.113.9',
      headers: { 'x-forwarded-for': `198.51.100.${i}` },
      payload: { username: `nobody${i}`, password: 'wrong-password' },
    });
  }
  assert.strictEqual(last.statusCode, 429);
  await app.close();
});

test('purgeExpired removes only expired sessions and migration tokens', () => {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?,?,?,?,?)').run('u1', 'u1', 'u1', 'x', t);
  const ins = db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)');
  ins.run('old', 'u1', t - 5000, t - 1000);
  ins.run('live', 'u1', t, t + 100000);
  const mt = db.prepare('INSERT INTO migration_tokens (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)');
  mt.run('mold', 'u1', t - 5000, t - 1000);
  mt.run('mlive', 'u1', t, t + 100000);
  assert.deepStrictEqual(purgeExpired(db, t), { sessions: 1, migrationTokens: 1 });
  assert.deepStrictEqual(db.prepare('SELECT token_hash FROM sessions').all().map((r) => r.token_hash), ['live']);
  assert.deepStrictEqual(db.prepare('SELECT token_hash FROM migration_tokens').all().map((r) => r.token_hash), ['mlive']);
  assert.strictEqual(runMaintenance(db, null, t + 200000).purged.sessions, 1);
  assert.strictEqual(db.prepare('SELECT count(*) c FROM sessions').get().c, 0);
});

test('startMaintenance: disabled when everyMs is 0, otherwise runs immediately and can be stopped', () => {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?,?,?,?,?)').run('u1', 'u1', 'u1', 'x', t);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)').run('old', 'u1', t - 5000, t - 1000);
  startMaintenance(db, { everyMs: 0 })();
  assert.strictEqual(db.prepare('SELECT count(*) c FROM sessions').get().c, 1);
  const stop = startMaintenance(db, { everyMs: 3600000 });
  assert.strictEqual(db.prepare('SELECT count(*) c FROM sessions').get().c, 0);
  stop();
});

test('openDb makes the DB files owner-only (POSIX)', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-db-'));
  const file = path.join(dir, 'x.db');
  const db = openDb(file);
  db.close();
  assert.strictEqual(fs.statSync(file).mode & 0o077, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
