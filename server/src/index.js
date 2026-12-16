'use strict';
const fs = require('fs');
const { loadConfig } = require('./config');
const { openDb } = require('./db');
const { buildApp } = require('./app');
const { startMaintenance } = require('./maintenance');

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

// TLS material for https/wss, or null for plain http. A non-loopback bind without TLS is refused
// (passwords and session tokens would travel in clear) unless DAMON_SERVER_ALLOW_PLAINTEXT=1.
function loadTls(config) {
  if (config.tlsKeyPath || config.tlsCertPath) {
    if (!config.tlsKeyPath || !config.tlsCertPath) throw new Error('Set both DAMON_SERVER_TLS_KEY and DAMON_SERVER_TLS_CERT (or neither).');
    return { key: fs.readFileSync(config.tlsKeyPath), cert: fs.readFileSync(config.tlsCertPath) };
  }
  if (!LOOPBACK.has(config.host) && !config.allowPlaintext) {
    throw new Error(`Refusing to listen on ${config.host} without TLS. Set DAMON_SERVER_TLS_KEY/DAMON_SERVER_TLS_CERT, or DAMON_SERVER_ALLOW_PLAINTEXT=1 behind a TLS proxy.`);
  }
  return null;
}

async function main() {
  const config = loadConfig();
  const tls = loadTls(config);
  const db = openDb(config.dbPath);
  const app = buildApp({ db, config, logger: true, https: tls });
  // app.close() also closes every WebSocket (onClose hook -> hub.closeAll()). The hub is in-memory and
  // single-process: run exactly one server process (see hub.js).
  const stopMaintenance = startMaintenance(db, { everyMs: config.maintenanceMs, log: app.log });
  const close = async () => { stopMaintenance(); await app.close(); db.close(); process.exit(0); };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
  await app.listen({ host: config.host, port: config.port });
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { main, loadTls };
