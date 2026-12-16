'use strict';
// License HTTP endpoints (see docs/server.md "License endpoints"). Mounted from app.js via registerLicenseRoutes().
//   POST /license/session        validate the license + bind/refresh a device, returns an Ed25519 token (license-token.js)
//   POST /license/refresh        new token for an already-registered device (no device binding side effects)
//   GET  /license/status         plan, status, balance, devices, recent ledger
//   POST /license/usage          spend credits; idempotent per (user, ref), capped per request + per rolling hour / day, anomalies flagged
//   POST /admin/license/grant    grant plan/credits; guarded by DAMON_SERVER_ADMIN_SECRET (not a session)
// All user routes sit behind the normal session auth plus a per-user rate limit; bodies are tiny (BODY_LIMIT).
// Money is integer milli-credits (1 credit = 1000 mc), see plans.js / credits.js. Balance never goes below zero here.
const crypto = require('node:crypto');
const { getPlan, DEFAULT_PLAN_ID, PLANS } = require('./plans');
const { LicenseTokenError } = require('./license-token');

const BODY_LIMIT = 2048;
const DEVICE_ID = { type: 'string', pattern: '^[A-Za-z0-9_.:-]{8,128}$' };
const REF = { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,100}$' };
const MAX_USAGE_MC_DEFAULT = 100 * 1000; // 100 credits per single usage call
const MAX_GRANT_MC = 1000000 * 1000; // 1,000,000 credits per single grant
const LEDGER_PAGE = 20;
// Spend caps over a rolling window (server clock), on top of the per-call cap. They bound what a stolen / scripted client can burn
// before the owner notices; the warn level (half the hourly cap) only logs + flags the ledger row, the caps reject with 429.
const USAGE_HOURLY_MAX_MC_DEFAULT = 500 * 1000; // 500 credits per rolling hour
const USAGE_DAILY_MAX_MC_DEFAULT = 3000 * 1000; // 3000 credits per rolling 24 h
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const STALE_DEVICE_MS = 2 * HOUR_MS; // a real client refreshes about every 45 min, so usage from a device unseen this long is odd

function registerLicenseRoutes(app, { db, config, auth, fail, limited, now, tokens }) {
  const lr = { windowMs: 60000, sessionMax: 20, usageMax: 120, statusMax: 60, adminMax: 10, ...(config.licenseRate || {}) };
  const usageCap = Number(config.licenseUsageMaxMc) > 0 ? Math.floor(config.licenseUsageMaxMc) : MAX_USAGE_MC_DEFAULT;
  const posInt = (v, dflt) => (Number(v) > 0 ? Math.floor(Number(v)) : dflt);
  const hourlyCap = posInt(config.licenseUsageHourlyMaxMc, USAGE_HOURLY_MAX_MC_DEFAULT);
  const dailyCap = Math.max(hourlyCap, posInt(config.licenseUsageDailyMaxMc, USAGE_DAILY_MAX_MC_DEFAULT));
  const warnMc = Math.floor(hourlyCap / 2);
  const adminSecret = String(config.adminSecret || '');
  const msg = 'too many license requests, slow down';

  // Chat 6 may add licenses.token_version; until then every token carries version 0.
  const tokenVersionOf = (lic) => (Number.isSafeInteger(lic.token_version) && lic.token_version >= 0 ? lic.token_version : 0);

  const rate = (prefix, max) => async (req) => limited(`${prefix}:${req.user.id}`, max, { windowMs: lr.windowMs, message: msg });
  const userRoute = (prefix, max) => ({ preHandler: [auth.preHandler, rate(prefix, max)] });

  function ensureLicense(userId) {
    const t = now();
    db.prepare('INSERT OR IGNORE INTO licenses (user_id, plan, status, balance_milli, max_devices, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(userId, DEFAULT_PLAN_ID, 'active', 0, 1, t, t);
    return db.prepare('SELECT * FROM licenses WHERE user_id = ?').get(userId);
  }

  // Time-based expiry wins over the stored status (nothing rewrites the row; it is derived on every read).
  const effectiveStatus = (lic) => (lic.status === 'active' && lic.expires_at != null && lic.expires_at <= now() ? 'expired' : lic.status);
  const planOf = (lic) => getPlan(lic.plan) || getPlan(DEFAULT_PLAN_ID);

  function licenseOut(lic) {
    const plan = planOf(lic);
    return {
      plan: plan.id,
      status: effectiveStatus(lic),
      features: [...plan.features],
      balanceMc: lic.balance_milli,
      credits: lic.balance_milli / 1000,
      maxDevices: lic.max_devices,
      expiresAt: lic.expires_at,
    };
  }

  function needActive(lic) {
    const st = effectiveStatus(lic);
    if (st !== 'active') fail(403, `license is ${st}`);
  }

  function activeDeviceCount(userId) {
    return db.prepare('SELECT COUNT(*) AS n FROM license_devices WHERE user_id = ? AND revoked_at IS NULL').get(userId).n;
  }

  // Devices are ranked by registration order: only the first `max_devices` active ones are allowed. This also bites when the owner
  // LOWERS max_devices later (the newest devices stop working) and covers refresh / usage, not just first registration.
  function withinDeviceLimit(userId, deviceRowId, maxDevices) {
    const older = db.prepare('SELECT COUNT(*) AS n FROM license_devices WHERE user_id = ? AND revoked_at IS NULL AND id < ?').get(userId, deviceRowId).n;
    return older < maxDevices;
  }

  const spentSince = (userId, since) => db.prepare("SELECT COALESCE(SUM(-delta_milli), 0) AS n FROM credit_ledger WHERE user_id = ? AND kind = 'spend' AND created_at >= ?").get(userId, since).n;

  // Signs a token for an (already validated) license + device. 503 when the server has no signing key configured.
  function issue(userId, lic, deviceId) {
    if (!tokens || !tokens.canSign) fail(503, 'license signing is not configured');
    const plan = planOf(lic);
    try {
      const out = tokens.sign({
        uid: userId, plan: plan.id, features: [...plan.features], creditsMc: lic.balance_milli,
        deviceId, tokenVersion: tokenVersionOf(lic),
      }, { now: now() });
      return { token: out.token, expiresAt: out.expiresAt };
    } catch (e) {
      if (e instanceof LicenseTokenError) { app.log.error({ code: e.code }, 'license token signing failed'); fail(503, 'license signing is unavailable'); }
      throw e;
    }
  }

  const deviceBody = (extra = {}) => ({
    body: { type: 'object', required: ['deviceId'], additionalProperties: false, properties: { deviceId: DEVICE_ID, ...extra } },
  });

  // ---------- POST /license/session ----------
  app.post('/license/session', {
    ...userRoute('lic-session', lr.sessionMax), bodyLimit: BODY_LIMIT,
    schema: deviceBody({ label: { type: 'string', maxLength: 80 } }),
  }, async (req) => {
    const { deviceId, label = '' } = req.body;
    const t = now();
    const result = db.transaction(() => {
      const lic = ensureLicense(req.user.id);
      needActive(lic);
      const dev = db.prepare('SELECT * FROM license_devices WHERE user_id = ? AND device_id = ?').get(req.user.id, deviceId);
      if (dev && dev.revoked_at != null) fail(403, 'device has been revoked');
      if (!dev) {
        if (activeDeviceCount(req.user.id) >= lic.max_devices) fail(409, 'device limit reached');
        db.prepare('INSERT INTO license_devices (user_id, device_id, label, first_seen, last_seen) VALUES (?,?,?,?,?)')
          .run(req.user.id, deviceId, label, t, t);
      } else {
        if (!withinDeviceLimit(req.user.id, dev.id, lic.max_devices)) fail(403, 'device limit exceeded');
        db.prepare('UPDATE license_devices SET last_seen = ?, label = CASE WHEN ? <> \'\' THEN ? ELSE label END WHERE id = ?')
          .run(t, label, label, dev.id);
      }
      return lic;
    })();
    return { ok: true, license: licenseOut(result), ...issue(req.user.id, result, deviceId) };
  });

  // ---------- POST /license/refresh ----------
  app.post('/license/refresh', {
    ...userRoute('lic-session', lr.sessionMax), bodyLimit: BODY_LIMIT, schema: deviceBody(),
  }, async (req) => {
    const { deviceId } = req.body;
    const lic = ensureLicense(req.user.id);
    needActive(lic);
    const dev = db.prepare('SELECT * FROM license_devices WHERE user_id = ? AND device_id = ?').get(req.user.id, deviceId);
    if (!dev) fail(403, 'device is not registered, call /license/session first');
    if (dev.revoked_at != null) fail(403, 'device has been revoked');
    if (!withinDeviceLimit(req.user.id, dev.id, lic.max_devices)) fail(403, 'device limit exceeded');
    db.prepare('UPDATE license_devices SET last_seen = ? WHERE id = ?').run(now(), dev.id);
    return { ok: true, license: licenseOut(lic), ...issue(req.user.id, lic, deviceId) };
  });

  // ---------- GET /license/status ----------
  app.get('/license/status', userRoute('lic-status', lr.statusMax), async (req) => {
    const lic = ensureLicense(req.user.id);
    const devices = db.prepare('SELECT device_id, label, first_seen, last_seen, revoked_at FROM license_devices WHERE user_id = ? ORDER BY id').all(req.user.id)
      .map((d) => ({ deviceId: d.device_id, label: d.label, firstSeen: d.first_seen, lastSeen: d.last_seen, revoked: d.revoked_at != null }));
    const ledger = db.prepare('SELECT delta_milli, balance_after_milli, kind, ref, created_at FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(req.user.id, LEDGER_PAGE)
      .map((r) => ({ deltaMc: r.delta_milli, balanceAfterMc: r.balance_after_milli, kind: r.kind, ref: r.ref, createdAt: r.created_at }));
    return { ok: true, license: licenseOut(lic), devices, ledger };
  });

  // ---------- POST /license/usage ----------
  // Idempotent on (user, ref): the same ref with the same amount replays the stored result (200, duplicate:true);
  // the same ref with a different amount or kind is a 409. 402 when the balance cannot cover the cost.
  app.post('/license/usage', {
    ...userRoute('lic-usage', lr.usageMax), bodyLimit: BODY_LIMIT,
    schema: { body: { type: 'object', required: ['deviceId', 'ref', 'costMc'], additionalProperties: false, properties: {
      deviceId: DEVICE_ID, ref: REF, costMc: { type: 'integer', minimum: 1, maximum: usageCap },
    } } },
  }, async (req) => {
    const { deviceId, ref, costMc } = req.body;
    return db.transaction(() => {
      const lic = ensureLicense(req.user.id);
      needActive(lic);
      const dev = db.prepare('SELECT id, revoked_at, last_seen FROM license_devices WHERE user_id = ? AND device_id = ?').get(req.user.id, deviceId);
      if (!dev) fail(403, 'device is not registered, call /license/session first');
      if (dev.revoked_at != null) fail(403, 'device has been revoked');
      if (!withinDeviceLimit(req.user.id, dev.id, lic.max_devices)) fail(403, 'device limit exceeded');

      const prior = db.prepare('SELECT delta_milli, balance_after_milli, kind FROM credit_ledger WHERE user_id = ? AND ref = ?').get(req.user.id, ref);
      if (prior) {
        if (prior.kind !== 'spend' || prior.delta_milli !== -costMc) fail(409, 'ref already used for a different entry');
        return { ok: true, duplicate: true, chargedMc: costMc, balanceMc: prior.balance_after_milli };
      }
      if (lic.balance_milli < costMc) fail(402, 'insufficient credits');
      const t = now();
      // Rolling-window caps + anomaly flags. Replays (above) never count: they add no spend.
      const hourBefore = spentSince(req.user.id, t - HOUR_MS);
      if (hourBefore + costMc > hourlyCap) fail(429, 'hourly usage cap reached');
      if (spentSince(req.user.id, t - DAY_MS) + costMc > dailyCap) fail(429, 'daily usage cap reached');
      const flags = [];
      if (hourBefore < warnMc && hourBefore + costMc >= warnMc) flags.push('hourly_spend_high');
      if (t - dev.last_seen > STALE_DEVICE_MS) flags.push('stale_device');
      if (flags.length) app.log.warn({ userId: req.user.id, deviceId, ref, costMc, flags }, 'license usage anomaly');
      const after = lic.balance_milli - costMc;
      db.prepare('UPDATE licenses SET balance_milli = ?, updated_at = ? WHERE user_id = ?').run(after, t, req.user.id);
      db.prepare("INSERT INTO credit_ledger (user_id, delta_milli, balance_after_milli, kind, ref, meta, created_at) VALUES (?,?,?,'spend',?,?,?)")
        .run(req.user.id, -costMc, after, ref, JSON.stringify(flags.length ? { deviceId, flags } : { deviceId }), t);
      return { ok: true, duplicate: false, chargedMc: costMc, balanceMc: after };
    })();
  });

  // ---------- POST /admin/license/grant ----------
  // Stopgap until a payment gateway is connected. Auth is the env secret (header x-admin-secret), not a session.
  // Not configured -> 404 (route looks absent); missing header -> 401; wrong secret -> 403. IP rate limited first.
  const secretMatches = (given) => {
    const a = crypto.createHash('sha256').update(String(given)).digest();
    const b = crypto.createHash('sha256').update(adminSecret).digest();
    return crypto.timingSafeEqual(a, b);
  };

  app.post('/admin/license/grant', {
    bodyLimit: BODY_LIMIT,
    preHandler: async (req) => {
      if (!adminSecret) fail(404, 'not found');
      limited(`lic-admin:${req.ip}`, lr.adminMax, { windowMs: lr.windowMs, message: msg });
      const given = req.headers['x-admin-secret'];
      if (typeof given !== 'string' || !given) fail(401, 'admin secret required');
      if (!secretMatches(given)) fail(403, 'invalid admin secret');
    },
    schema: { body: { type: 'object', required: ['username'], additionalProperties: false, properties: {
      username: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,40}$' },
      plan: { enum: Object.keys(PLANS) },
      creditsMc: { type: 'integer', minimum: 1, maximum: MAX_GRANT_MC },
      ref: REF, // required together with creditsMc (idempotency key, e.g. a payment id)
      expiresAt: { type: ['integer', 'null'], minimum: 0 },
      maxDevices: { type: 'integer', minimum: 1, maximum: 20 },
    } } },
  }, async (req) => {
    const { username, plan, creditsMc, ref, expiresAt, maxDevices } = req.body;
    if (creditsMc !== undefined && !ref) fail(400, 'ref is required when granting credits');
    const user = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (!user) fail(404, 'user not found');
    return db.transaction(() => {
      let lic = ensureLicense(user.id);
      let duplicate = false;
      if (creditsMc !== undefined) {
        const prior = db.prepare('SELECT delta_milli, kind FROM credit_ledger WHERE user_id = ? AND ref = ?').get(user.id, ref);
        if (prior) {
          if (prior.kind !== 'grant' || prior.delta_milli !== creditsMc) fail(409, 'ref already used for a different entry');
          duplicate = true;
        }
      }
      const t = now();
      // Plan / expiry / device changes are idempotent set-operations, so a replayed request is harmless.
      if (plan !== undefined || expiresAt !== undefined || maxDevices !== undefined) {
        db.prepare("UPDATE licenses SET plan = ?, expires_at = ?, max_devices = ?, updated_at = ? WHERE user_id = ?")
          .run(plan !== undefined ? plan : lic.plan, expiresAt !== undefined ? expiresAt : lic.expires_at,
            maxDevices !== undefined ? maxDevices : lic.max_devices, t, user.id);
      }
      if (creditsMc !== undefined && !duplicate) {
        const after = db.prepare('SELECT balance_milli FROM licenses WHERE user_id = ?').get(user.id).balance_milli + creditsMc;
        db.prepare('UPDATE licenses SET balance_milli = ?, updated_at = ? WHERE user_id = ?').run(after, t, user.id);
        db.prepare("INSERT INTO credit_ledger (user_id, delta_milli, balance_after_milli, kind, ref, meta, created_at) VALUES (?,?,?,'grant',?,?,?)")
          .run(user.id, creditsMc, after, ref, JSON.stringify({ source: 'admin' }), t);
      }
      lic = db.prepare('SELECT * FROM licenses WHERE user_id = ?').get(user.id);
      return { ok: true, duplicate, license: licenseOut(lic) };
    })();
  });
}

module.exports = { registerLicenseRoutes, BODY_LIMIT, MAX_USAGE_MC_DEFAULT, USAGE_HOURLY_MAX_MC_DEFAULT, USAGE_DAILY_MAX_MC_DEFAULT };
