// scripts/backup-db.js: consistent online backup, verification and retention.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { openDb } = require('../src/db');
const { backupDb, pruneBackups, parseArgs, NAME_RE } = require('../scripts/backup-db');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'damon-bk-'));

test('backupDb: backup of a live WAL database is restorable and contains the data', async () => {
  const root = tmp();
  const dbPath = path.join(root, 'live.db');
  const db = openDb(dbPath); // stays open (like the running server) with uncheckpointed WAL data
  db.prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?,?,?,?,?)').run('u1', 'alice', 'Alice', 'x', 1);
  const dir = path.join(root, 'bk');
  const { file } = await backupDb({ dbPath, dir, keep: 14 });
  assert.match(path.basename(file), NAME_RE);
  const restored = new Database(file, { readonly: true });
  assert.strictEqual(restored.prepare('SELECT username FROM users').get().username, 'alice');
  assert.strictEqual(restored.pragma('user_version', { simple: true }), db.pragma('user_version', { simple: true }));
  restored.close();
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('backupDb: retention keeps only the newest N', async () => {
  const root = tmp();
  const dbPath = path.join(root, 'live.db');
  openDb(dbPath).close();
  const dir = path.join(root, 'bk');
  for (let day = 1; day <= 5; day++) await backupDb({ dbPath, dir, keep: 3, now: new Date(Date.UTC(2026, 10, day, 3, 0, 0)) });
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), [
    'damon-server-20261103-030000.db', 'damon-server-20261104-030000.db', 'damon-server-20261105-030000.db',
  ]);
  fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'keep me');
  assert.deepStrictEqual(pruneBackups(dir, 1).length, 2);
  assert.ok(fs.existsSync(path.join(dir, 'unrelated.txt')), 'prune only touches backup-named files');
  fs.rmSync(root, { recursive: true, force: true });
});

test('backupDb: missing database is an error; defaults and flags parse', async () => {
  const root = tmp();
  await assert.rejects(backupDb({ dbPath: path.join(root, 'nope.db'), dir: root }), /not found/);
  assert.strictEqual(parseArgs([], {}).keep, 14);
  assert.strictEqual(parseArgs(['--keep', '5', '--dir', '/x'], {}).keep, 5);
  assert.strictEqual(parseArgs([], { DAMON_SERVER_BACKUP_DIR: '/b' }).dir, '/b');
  fs.rmSync(root, { recursive: true, force: true });
});
