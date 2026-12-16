'use strict';
const path = require('path');

// DAMON_SERVER_TRUST_PROXY: unset/''/'0'/'false' -> false; '2' -> 2 hops; '10.0.0.1,10.0.0.0/8' -> list.
// A blanket 'true' is refused: it would trust any client-supplied X-Forwarded-For.
function parseTrustProxy(raw) {
  const v = String(raw === undefined ? '' : raw).trim();
  if (!v || v === '0' || v.toLowerCase() === 'false') return false;
  if (v.toLowerCase() === 'true') throw new Error('DAMON_SERVER_TRUST_PROXY=true is not allowed; use a hop count or proxy IPs/CIDRs.');
  if (/^\d+$/.test(v)) return Number(v);
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

// Runtime config from env. Defaults are safe for local development:
// loopback only, DB under server/data (git-ignored), open registration.
function loadConfig(env = process.env) {
  return {
    host: env.DAMON_SERVER_HOST || '127.0.0.1',
    // TLS terminated inside Node (no reverse proxy): both files set -> https/wss. A non-loopback bind requires it.
    tlsKeyPath: env.DAMON_SERVER_TLS_KEY || '',
    tlsCertPath: env.DAMON_SERVER_TLS_CERT || '',
    allowPlaintext: env.DAMON_SERVER_ALLOW_PLAINTEXT === '1',
    port: Number(env.DAMON_SERVER_PORT) || 4180,
    dbPath: env.DAMON_SERVER_DB || path.join(__dirname, '..', 'data', 'damon-server.db'),
    // Self-hosted electron-updater feed root (update-routes.js): latest.yml + win/<version>/* uploaded by
    // `electron-builder --publish always` against DAMON_UPDATE_URL (electron-builder.yml).
    updatesDir: env.DAMON_SERVER_UPDATES_DIR || path.join(__dirname, '..', 'data', 'updates'),
    sessionTtlMs: (Number(env.DAMON_SERVER_SESSION_DAYS) || 30) * 24 * 3600 * 1000,
    inviteTtlMs: (Number(env.DAMON_SERVER_INVITE_DAYS) || 7) * 24 * 3600 * 1000,
    migrationTokenTtlMs: (Number(env.DAMON_SERVER_MIGRATION_TOKEN_MINUTES) || 60) * 60 * 1000,
    migrateRate: { windowMs: 60 * 1000, accountMax: 10, importMax: 30 },
    // License endpoints (license-routes.js): per-user limits per window, plus a per-IP limit on the admin grant.
    licenseRate: { windowMs: 60 * 1000, sessionMax: 20, usageMax: 120, statusMax: 60, adminMax: 10 },
    licenseUsageMaxMc: Number(env.DAMON_SERVER_LICENSE_USAGE_MAX_MC) || 100 * 1000, // cap for ONE /license/usage call (100 credits)
    // Rolling-window spend caps per user (server clock); beyond them /license/usage answers 429. Half the hourly cap flags the ledger row.
    licenseUsageHourlyMaxMc: Number(env.DAMON_SERVER_LICENSE_USAGE_HOURLY_MAX_MC) || 500 * 1000, // 500 credits / hour
    licenseUsageDailyMaxMc: Number(env.DAMON_SERVER_LICENSE_USAGE_DAILY_MAX_MC) || 3000 * 1000, // 3000 credits / 24 h
    // Secret for POST /admin/license/grant (header x-admin-secret). Empty = the route answers 404. Min 16 chars.
    adminSecret: String(env.DAMON_SERVER_ADMIN_SECRET || '').length >= 16 ? String(env.DAMON_SERVER_ADMIN_SECRET) : '',
    // Failed-login limits (POST /auth/login): per client IP and per username within windowMs.
    loginRate: { windowMs: 60 * 1000, ipMax: 20, userMax: 5 },
    inviteRate: { windowMs: 60 * 1000, createMax: 20 },
    wsAuthTimeoutMs: Number(env.DAMON_SERVER_WS_AUTH_MS) || 5000, // /ws: time allowed to send {type:"auth"}
    wsSweepMs: Number(env.DAMON_SERVER_WS_SWEEP_MS) || 30000, // /ws: expired-session sweep interval
    // DECISION (owner, 2026-11-21): open self-registration stays ON by default, permanently. It is an accepted
    // risk, not a fix: the production DB has 0 users, so closing it would lock everyone out. Mitigated by the
    // login/invite rate limits. Set DAMON_SERVER_OPEN_REGISTRATION=0 to close it (invite-only).
    openRegistration: env.DAMON_SERVER_OPEN_REGISTRATION !== '0',
    // Fastify trustProxy for req.ip. Default false: no reverse proxy sits in front (TLS ends in Node), so
    // X-Forwarded-For is ignored and cannot be used to dodge the per-IP rate limits. Set a hop count or a
    // comma-separated list of proxy IPs/CIDRs ONLY when a proxy you control is in front.
    trustProxy: parseTrustProxy(env.DAMON_SERVER_TRUST_PROXY),
    // Housekeeping (maintenance.js): purge expired sessions/migration tokens, checkpoint the WAL. 0 disables.
    maintenanceMs: env.DAMON_SERVER_MAINTENANCE_MINUTES === undefined
      ? 60 * 60 * 1000
      : Math.max(0, Number(env.DAMON_SERVER_MAINTENANCE_MINUTES) || 0) * 60 * 1000,
  };
}

module.exports = { loadConfig };
