'use strict';
// Online, consistent backup of the server DB (SQLite backup API, safe while the server is running).
//   node scripts/backup-db.js [--db <file>] [--dir <backupDir>] [--keep <n>]
// Defaults: DAMON_SERVER_DB (or server/data/damon-server.db), /var/backups/damon-server, keep 14.
// Writes damon-server-YYYYMMDD-HHMMSS.db via a temp file, verifies it (integrity_check), then prunes old backups.
// Restore: stop the service, copy a backup over the DB file (delete the -wal/-shm siblings), fix owner, start.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const PREFIX = 'damon-server-';
const NAME_RE = /^damon-server-\d{8}-\d{6}\.db$/;

const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

// Keeps the newest `keep` backups (names sort chronologically), deletes the rest. Returns the deleted file names.
function pruneBackups(dir, keep) {
  const files = fs.readdirSync(dir).filter((f) => NAME_RE.test(f)).sort();
  const stale = files.slice(0, Math.max(0, files.length - Math.max(1, keep)));
  for (const f of stale) fs.rmSync(path.join(dir, f), { force: true });
  return stale;
}

async function backupDb({ dbPath, dir, keep = 14, now = new Date() }) {
  if (!fs.existsSync(dbPath)) throw new Error(`database not found: ${dbPath}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const final = path.join(dir, `${PREFIX}${stamp(now)}.db`);
  const tmp = `${final}.tmp`;
  const src = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    await src.backup(tmp);
  } finally {
    src.close();
  }
  try {
    // The copy inherits WAL mode; switch it to a single self-contained file so no -wal/-shm siblings are left behind.
    const chk = new Database(tmp);
    try {
      chk.pragma('journal_mode = DELETE');
      const res = chk.pragma('integrity_check', { simple: true });
      if (res !== 'ok') throw new Error(`backup failed integrity_check: ${res}`);
    } finally {
      chk.close();
    }
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, final);
  const pruned = pruneBackups(dir, keep);
  return { file: final, pruned };
}

function parseArgs(argv, env = process.env) {
  const out = {
    dbPath: env.DAMON_SERVER_DB || path.join(__dirname, '..', 'data', 'damon-server.db'),
    dir: env.DAMON_SERVER_BACKUP_DIR || '/var/backups/damon-server',
    keep: Number(env.DAMON_SERVER_BACKUP_KEEP) || 14,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--db') out.dbPath = argv[++i];
    else if (argv[i] === '--dir') out.dir = argv[++i];
    else if (argv[i] === '--keep') out.keep = Number(argv[++i]) || out.keep;
  }
  return out;
}

if (require.main === module) {
  backupDb(parseArgs(process.argv.slice(2)))
    .then((r) => { console.log(`backup ok: ${r.file} (pruned ${r.pruned.length})`); })
    .catch((err) => { console.error(`backup FAILED: ${err.message}`); process.exit(1); });
}

module.exports = { backupDb, pruneBackups, parseArgs, stamp, NAME_RE };
