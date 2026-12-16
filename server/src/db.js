'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// Schema v1. Timestamps are epoch milliseconds. JSON columns are TEXT.
// Roles: owner > editor > viewer. `version` on cabinet/test rows is for
// optimistic concurrency (client sends the version it last saw).
const SCHEMA_V1 = `
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE projects (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  owner_id   TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  joined_at  INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE invites (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code       TEXT NOT NULL UNIQUE,
  role       TEXT NOT NULL CHECK (role IN ('editor','viewer')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  max_uses   INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER
);
CREATE TABLE cabinet (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('checklist','note','article')),
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  items      TEXT NOT NULL DEFAULT '[]',
  version    INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_cabinet_project ON cabinet(project_id);
CREATE TABLE test_suites (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  version    INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_test_suites_project ON test_suites(project_id);
`;

// Schema v2 (Phase 2 migration from the local app). `legacy_id` is the id the row had in the local
// store, so re-importing is idempotent; NULL for rows created natively on the server (SQLite UNIQUE
// treats NULLs as distinct). `meta` keeps local-only fields (articleMeta, original author, ...).
const SCHEMA_V2 = `
ALTER TABLE projects ADD COLUMN legacy_id TEXT;
CREATE UNIQUE INDEX idx_projects_legacy ON projects(owner_id, legacy_id);
ALTER TABLE cabinet ADD COLUMN legacy_id TEXT;
ALTER TABLE cabinet ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX idx_cabinet_legacy ON cabinet(project_id, legacy_id);
ALTER TABLE test_suites ADD COLUMN legacy_id TEXT;
CREATE UNIQUE INDEX idx_test_suites_legacy ON test_suites(project_id, legacy_id);
CREATE TABLE migration_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

// Schema v3 (Phase 3: username-addressed invites + inbox). `invitee_user_id` is NULL for the old
// code-only invites; `declined_at` is set when the invitee declines. Written as a function so it is
// idempotent: a DB that already has the columns (partial/manual upgrade) is not broken by re-running it.
function SCHEMA_V3(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(invites)').all().map((c) => c.name));
  if (!cols.has('invitee_user_id')) db.exec('ALTER TABLE invites ADD COLUMN invitee_user_id TEXT REFERENCES users(id) ON DELETE CASCADE');
  if (!cols.has('declined_at')) db.exec('ALTER TABLE invites ADD COLUMN declined_at INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS idx_invites_invitee ON invites(invitee_user_id)');
}

// Schema v4 (Phase 4): the cabinet `kind` CHECK also allows 'qa' (user-only docs). SQLite cannot alter a CHECK,
// so the table is rebuilt. Nothing references `cabinet`; idempotent (skipped when the CHECK already has 'qa').
function SCHEMA_V4(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cabinet'").get();
  if (!row || row.sql.includes("'qa'")) return;
  db.exec(`
CREATE TABLE cabinet_new (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('checklist','qa','note','article')),
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  items      TEXT NOT NULL DEFAULT '[]',
  version    INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  legacy_id  TEXT,
  meta       TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO cabinet_new (id, project_id, kind, title, body, items, version, created_by, created_at, updated_at, deleted_at, legacy_id, meta)
  SELECT id, project_id, kind, title, body, items, version, created_by, created_at, updated_at, deleted_at, legacy_id, meta FROM cabinet;
DROP TABLE cabinet;
ALTER TABLE cabinet_new RENAME TO cabinet;
CREATE INDEX idx_cabinet_project ON cabinet(project_id);
CREATE UNIQUE INDEX idx_cabinet_legacy ON cabinet(project_id, legacy_id);
`);
}

// Schema v5 (licensing). All money-like values are INTEGER milli-credits (1 credit = 1000), never floats.
// `credit_ledger` is append-only; UNIQUE(user_id, ref) makes every grant/spend idempotent (the caller
// supplies a stable `ref`, e.g. a payment id or a request id, and a retry hits the constraint instead of
// double-charging). `balance_milli` on `licenses` is the running total kept in step with the ledger.
// Purely additive (new tables only, IF NOT EXISTS), so existing data is untouched and re-running is safe.
const SCHEMA_V5 = `
CREATE TABLE IF NOT EXISTS licenses (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  plan          TEXT NOT NULL DEFAULT 'free',
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','expired','revoked')),
  balance_milli INTEGER NOT NULL DEFAULT 0 CHECK (typeof(balance_milli) = 'integer'),
  max_devices   INTEGER NOT NULL DEFAULT 1 CHECK (max_devices >= 0),
  expires_at    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS credit_ledger (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta_milli         INTEGER NOT NULL CHECK (typeof(delta_milli) = 'integer'),
  balance_after_milli INTEGER NOT NULL CHECK (typeof(balance_after_milli) = 'integer'),
  kind                TEXT NOT NULL CHECK (kind IN ('grant','spend','refund','adjust')),
  ref                 TEXT NOT NULL,
  meta                TEXT NOT NULL DEFAULT '{}',
  created_at          INTEGER NOT NULL,
  UNIQUE (user_id, ref)
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON credit_ledger(user_id, id);
CREATE TABLE IF NOT EXISTS license_devices (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id  TEXT NOT NULL,
  label      TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE (user_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_license_devices_user ON license_devices(user_id);
`;

// Entries are SQL strings or functions taking the db handle (run inside the migration transaction).
const MIGRATIONS = [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5];

function migrate(db) {
  let v = db.pragma('user_version', { simple: true });
  for (; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      if (typeof MIGRATIONS[v] === 'function') MIGRATIONS[v](db);
      else db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

// The DB holds password hashes: make the file and its WAL/SHM siblings owner-only (0600). No-op on Windows.
function restrictDbFiles(file) {
  if (process.platform === 'win32') return;
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.chmodSync(file + suffix, 0o600); } catch { /* sibling may not exist yet */ }
  }
}

// Pass ':memory:' for tests.
function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  if (file !== ':memory:') restrictDbFiles(file);
  return db;
}

module.exports = { openDb, migrate, MIGRATIONS };
