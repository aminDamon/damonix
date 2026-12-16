'use strict';
// Schema v5 (licensing): tables, integer milli-credits, ledger idempotency, upgrade of an old DB without data loss.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { openDb, migrate, MIGRATIONS } = require('../src/db');

const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const addUser = (db, id = 'u1') => db.prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?,?,?,?,1)').run(id, id, id, 'x');
const ledger = (db, user, ref, delta = 1000, bal = 1000) =>
  db.prepare("INSERT INTO credit_ledger (user_id, delta_milli, balance_after_milli, kind, ref, created_at) VALUES (?,?,?,'grant',?,1)").run(user, delta, bal, ref);

test('v5 creates licenses, credit_ledger and license_devices', () => {
  const db = openDb(':memory:');
  assert.ok(MIGRATIONS.length >= 5);
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  assert.ok(cols(db, 'licenses').includes('balance_milli'));
  assert.ok(cols(db, 'credit_ledger').includes('delta_milli'));
  assert.ok(cols(db, 'license_devices').includes('device_id'));
});

test('credit_ledger is idempotent per (user_id, ref) but refs may repeat across users', () => {
  const db = openDb(':memory:');
  addUser(db, 'u1'); addUser(db, 'u2');
  ledger(db, 'u1', 'pay-1');
  assert.throws(() => ledger(db, 'u1', 'pay-1'), /UNIQUE/);
  assert.doesNotThrow(() => ledger(db, 'u2', 'pay-1'));
  assert.doesNotThrow(() => ledger(db, 'u1', 'pay-2'));
});

test('milli-credit columns reject non-integer values', () => {
  const db = openDb(':memory:');
  addUser(db);
  assert.throws(() => ledger(db, 'u1', 'r1', 1.5, 1000), /CHECK/);
  assert.throws(() => ledger(db, 'u1', 'r2', 1000, 2.25), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO licenses (user_id, balance_milli, created_at, updated_at) VALUES ('u1', 0.5, 1, 1)").run(), /CHECK/);
  db.prepare("INSERT INTO licenses (user_id, balance_milli, created_at, updated_at) VALUES ('u1', 1500, 1, 1)").run();
  assert.equal(db.prepare('SELECT balance_milli FROM licenses').get().balance_milli, 1500);
});

test('license_devices is unique per (user_id, device_id) and everything cascades with the user', () => {
  const db = openDb(':memory:');
  addUser(db);
  const ins = () => db.prepare("INSERT INTO license_devices (user_id, device_id, first_seen, last_seen) VALUES ('u1','dev-1',1,1)").run();
  ins();
  assert.throws(ins, /UNIQUE/);
  db.prepare("INSERT INTO licenses (user_id, created_at, updated_at) VALUES ('u1',1,1)").run();
  ledger(db, 'u1', 'r1');
  db.prepare("DELETE FROM users WHERE id = 'u1'").run();
  for (const t of ['licenses', 'credit_ledger', 'license_devices']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0);
});

test('upgrades an existing v4 database to v5 without losing data, and is re-runnable', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.transaction(() => {
    for (let i = 0; i < 4; i++) { if (typeof MIGRATIONS[i] === 'function') MIGRATIONS[i](db); else db.exec(MIGRATIONS[i]); }
    db.pragma('user_version = 4');
  })();
  addUser(db);
  db.prepare("INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES ('p1','P','u1',1,1)").run();
  db.prepare("INSERT INTO cabinet (id, project_id, kind, title, created_by, created_at, updated_at) VALUES ('c1','p1','qa','keep','u1',1,2)").run();
  db.prepare("INSERT INTO sessions VALUES ('h','u1',1,9)").run();

  migrate(db);
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  assert.equal(db.prepare('SELECT username FROM users').get().username, 'u1');
  assert.equal(db.prepare('SELECT title FROM cabinet').get().title, 'keep');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM licenses').get().n, 0);
  assert.equal(db.pragma('foreign_key_check').length, 0);

  // re-running the v5 SQL on a DB that already has the tables must not fail or wipe rows
  ledger(db, 'u1', 'pay-1');
  assert.doesNotThrow(() => db.exec(MIGRATIONS[4]));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM credit_ledger').get().n, 1);
});
