'use strict';

// Housekeeping for the server DB. Expired sessions/migration tokens were only removed lazily (on reuse / on the next
// token issue), so the tables grew without bound. The WAL file also only shrinks on a TRUNCATE checkpoint.

// Deletes expired sessions and migration tokens. Returns the number of rows removed per table.
function purgeExpired(db, now = Date.now()) {
  const sessions = db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now).changes;
  const migrationTokens = db.prepare('DELETE FROM migration_tokens WHERE expires_at < ?').run(now).changes;
  return { sessions, migrationTokens };
}

// Folds the WAL into the main DB file and truncates it. Best effort: returns null if a reader blocks it.
function checkpointWal(db) {
  try { return db.pragma('wal_checkpoint(TRUNCATE)')[0] || null; } catch { return null; }
}

function runMaintenance(db, log, now = Date.now()) {
  const purged = purgeExpired(db, now);
  const wal = checkpointWal(db);
  if (log && (purged.sessions || purged.migrationTokens)) log.info({ purged }, 'maintenance: expired rows removed');
  return { purged, wal };
}

// Runs once now and then every `everyMs`. The timer is unref'd so it never keeps the process alive. Returns a stop().
function startMaintenance(db, { everyMs, log } = {}) {
  if (!everyMs || everyMs <= 0) return () => {};
  const tick = () => { try { runMaintenance(db, log); } catch (err) { if (log) log.error({ err }, 'maintenance failed'); } };
  tick();
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { purgeExpired, checkpointWal, runMaintenance, startMaintenance };
