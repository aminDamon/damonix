'use strict';
/**
 * License client (main process). Talks to the Damon server's license endpoints (server/src/license-routes.js) through the
 * app's PINNED transport (the `request` dep is serverLink.client.request, built on pinnedFetch), keeps a short-lived
 * Ed25519 token fresh, and reports credit spend.
 *
 * - Token: POST /license/session the first time (registers this device), POST /license/refresh after that. Refresh runs about
 *   every 45 minutes with +-10% jitter (the token lives 1 hour). The token is verified locally against the embedded
 *   public keys (license-verify.js) and must be bound to this machine's device id.
 * - Server down / offline: the last valid token keeps working until its own `exp`; failures retry with backoff (30 s .. 5 min).
 *   After `exp` canStartTask() says no, so new tasks stop (a running task is never killed here).
 * - Definite server answers (403 license inactive / device revoked, 409 device limit) drop the token: that is a denial, not "offline".
 * - Usage: recordUsage() always goes through a persistent outbox (license-store.js) and is flushed when the server is reachable;
 *   server-side idempotency on `ref` makes retries safe. 402 / 409 / 400 answers can never succeed, so those entries are dropped and counted.
 * - Clock rollback: "now" is max(local clock, last server time, highest local time ever seen), so winding the clock back
 *   offline does not extend an expired token.
 */
const { verifyLicenseToken, loadKeys } = require('./license-verify');

const REFRESH_MS = 45 * 60 * 1000;
const JITTER = 0.1;
const RETRY_MIN_MS = 30 * 1000;
const RETRY_MAX_MS = 5 * 60 * 1000;
const MIN_LIFE_BEFORE_REFRESH_MS = 15 * 60 * 1000; // a stored token with less life left than this is refreshed at start
const SEEN_PERSIST_MS = 60 * 1000;
const CLOCK_TOLERANCE_MS = 10 * 60 * 1000; // local clock may trail the server's / last seen time by this much before tasks are refused
const FLUSH_DELAY_MS = 1500;
const MAX_USAGE_MC = 100 * 1000; // server's default per-call cap (100 credits); larger spends are split
const FAR_FUTURE = 4e12; // "now" used when only the signature / shape of a fresh server token is being checked

/**
 * deps: { store (license-store), request(method, path, body) -> json | throws {status, message}, keys (public key map),
 *   ensureSession?() -> Promise (makes sure a server login exists), dropSession?(), label?, now?, random?, setTimer?, clearTimer?,
 *   onChange?(status), log?(msg) }
 */
function createLicenseClient(deps) {
  const { store, request, ensureSession, dropSession, onChange } = deps;
  const now = deps.now || Date.now;
  const random = deps.random || Math.random;
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const log = deps.log || (() => {});
  const label = String(deps.label || 'Damonix').slice(0, 80);
  const keys = deps.keys instanceof Map ? deps.keys : loadKeys(deps.keys);

  let timer = null;
  let flushTimer = null;
  let inflight = null;
  let flushing = null;
  let started = false;
  let failures = 0;
  let online = null; // null = unknown yet, true / false = outcome of the last server contact
  let lastRefreshAt = 0;

  // ---------- time ----------
  function effectiveNow() {
    const st = store.load();
    const local = now();
    if (local > st.lastSeenAt + SEEN_PERSIST_MS) store.update({ lastSeenAt: local });
    return Math.max(local, st.lastServerTime, st.lastSeenAt);
  }

  // ---------- status ----------
  const pendingMc = (st) => st.outbox.reduce((a, o) => a + o.costMc, 0);

  function evaluate() {
    const st = store.load();
    const t = effectiveNow();
    const base = { deviceId: st.deviceId, lastServerTime: st.lastServerTime, lastRefreshAt, online, lastError: st.lastError, outboxCount: st.outbox.length, pendingMc: pendingMc(st), droppedMc: st.droppedMc, persistent: store.persistent() };
    if (!st.token) return { ...base, state: 'none', ok: false, reason: st.lastError || 'License not activated yet.', expiresAt: 0 };
    const v = verifyLicenseToken(st.token, keys, { now: t, ignoreExpiry: true });
    if (!v.ok) {
      const unconfigured = v.reason === 'no_public_keys';
      return { ...base, state: unconfigured ? 'unconfigured' : 'invalid', ok: false, reason: unconfigured ? 'This build has no license public key.' : `Stored license is invalid (${v.reason}).`, expiresAt: 0 };
    }
    const p = v.payload;
    const lic = st.license || {};
    const credits = Math.max(0, (Number.isSafeInteger(lic.balanceMc) ? lic.balanceMc : p.creditsMc) - base.pendingMc);
    const info = { ...base, plan: p.plan, features: p.features, creditsMc: credits, credits: credits / 1000, expiresAt: p.exp * 1000, uid: p.uid };
    if (p.deviceId !== st.deviceId) return { ...info, state: 'invalid', ok: false, reason: 'License belongs to another device.' };
    if (t >= p.exp * 1000) return { ...info, state: 'expired', ok: false, reason: 'License token expired and the server could not be reached to renew it.' };
    return { ...info, state: online === false ? 'offline_grace' : 'valid', ok: true, reason: '' };
  }

  const getStatus = () => evaluate();
  const emit = () => { if (onChange) { try { onChange(evaluate()); } catch { /* listener bug must not break the client */ } } };

  /** Gate for starting a NEW task. Running tasks are never interrupted by this. */
  function canStartTask() {
    const s = evaluate();
    // Wound-back clock: local time is clearly behind the newest time we ever saw (server token time / our own persisted clock).
    const st = store.load();
    const clockRolledBack = now() < Math.max(st.lastServerTime, st.lastSeenAt) - CLOCK_TOLERANCE_MS;
    return {
      ok: s.ok && !clockRolledBack, state: s.state, reason: clockRolledBack ? 'System clock was set back.' : s.reason,
      offline: s.state === 'offline_grace', expiresAt: s.expiresAt, clockRolledBack, creditsMc: s.creditsMc || 0, credits: s.credits || 0,
    };
  }

  // ---------- server calls ----------
  // ensureSession (server-link's ensureAccount) is guard-wrapped and never throws, even on failure; a failed
  // re-provision just leaves the session as-is, so the retried request() below fails again via the normal
  // error path. Fine today — revisit this retry if ensureSession's contract ever changes to throw.
  async function call(method, path, body) {
    try { return await request(method, path, body); } catch (err) {
      if (!(err && err.status === 401)) throw err;
      if (dropSession) dropSession(); // expired / revoked session token: log in again once, then retry
      if (ensureSession) await ensureSession();
      return request(method, path, body);
    }
  }

  function accept(r) {
    if (!r || typeof r.token !== 'string') throw Object.assign(new Error('server sent no license token'), { transient: true });
    const st = store.load();
    // Shape + signature only (the server's clock decides validity; our clock may be a little behind).
    const v = verifyLicenseToken(r.token, keys, { now: FAR_FUTURE, ignoreExpiry: true });
    if (!v.ok) throw Object.assign(new Error(`server license token rejected (${v.reason})`), { transient: true });
    const p = v.payload;
    if (p.deviceId !== st.deviceId) throw Object.assign(new Error('server license token is for another device'), { transient: true });
    const lic = r.license && typeof r.license === 'object' ? r.license : {};
    store.update({
      token: r.token,
      expiresAt: p.exp * 1000,
      license: { plan: p.plan, features: p.features, balanceMc: p.creditsMc, status: 'active', expiresAt: Number.isSafeInteger(lic.expiresAt) ? lic.expiresAt : null },
      lastServerTime: Math.max(st.lastServerTime, p.iat * 1000),
      lastSeenAt: p.iat * 1000, // authoritative reset (a wrong future clock must not lock the license forever)
      lastError: null,
    });
  }

  async function doRefresh() {
    const st = store.load();
    try {
      if (ensureSession) await ensureSession();
      let r;
      if (st.token) {
        try { r = await call('POST', '/license/refresh', { deviceId: st.deviceId }); } catch (err) {
          if (err && err.status === 403 && /not registered/i.test(err.message || '')) r = await call('POST', '/license/session', { deviceId: st.deviceId, label });
          else throw err;
        }
      } else {
        r = await call('POST', '/license/session', { deviceId: st.deviceId, label });
      }
      accept(r);
      failures = 0; online = true; lastRefreshAt = now();
      schedule(REFRESH_MS * (1 + (random() * 2 - 1) * JITTER));
      emit();
      await flushOutbox(); // server reachable now: report what was spent offline
      emit();
      return { ok: true };
    } catch (err) {
      return handleError(err);
    }
  }

  function handleError(err) {
    const msg = String((err && err.message) || 'license refresh failed').slice(0, 300);
    const status = err && err.status;
    if (status === 403 || status === 409) {
      // Definite answer (inactive license, revoked device, device limit): not an outage, so the token must not keep working.
      store.clearToken(); store.update({ lastError: msg });
      failures = 0; online = true;
      schedule(REFRESH_MS); // the owner may grant a plan / free a device later
      log(`license denied: ${msg}`);
      emit();
      return { ok: false, denied: true, error: msg };
    }
    failures += 1; online = false;
    store.update({ lastError: msg });
    schedule(Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (failures - 1)));
    log(`license refresh failed (${failures}): ${msg}`);
    emit();
    return { ok: false, error: msg };
  }

  /** Refresh now (shares one in-flight request). */
  function refresh() {
    if (!inflight) inflight = doRefresh().finally(() => { inflight = null; });
    return inflight;
  }

  function schedule(ms) {
    if (!started) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; refresh().catch(() => {}); }, Math.max(1000, Math.round(ms)));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  // ---------- usage outbox ----------
  /** Send every queued entry. Stops at the first failure that may be temporary (offline, 5xx, 429, 403, 401). */
  function flushOutbox() {
    if (flushing) return flushing;
    flushing = (async () => {
      let sent = 0;
      for (const o of store.load().outbox) {
        const st = store.load();
        try {
          const r = await call('POST', '/license/usage', { deviceId: st.deviceId, ref: o.ref, costMc: o.costMc });
          store.removeFromOutbox(o.ref);
          sent += 1;
          const cur = store.load();
          if (cur.license && Number.isSafeInteger(r && r.balanceMc)) store.update({ license: { ...cur.license, balanceMc: r.balanceMc } });
        } catch (err) {
          const code = err && err.status;
          if (code === 402 || code === 409 || code === 400) {
            // The server will never accept this entry (no credits / ref clash / invalid): drop it so it cannot block the queue.
            store.removeFromOutbox(o.ref);
            store.update({ droppedMc: store.load().droppedMc + o.costMc, lastError: `usage ${o.ref} rejected by server (${code})` });
            continue;
          }
          if (!code || code >= 500) online = false; // 403 / 401 / 429 are answers from a reachable server
          break;
        }
      }
      return { sent, left: store.load().outbox.length };
    })().finally(() => { flushing = null; });
    return flushing;
  }

  /**
   * Record credit spend (integer milli-credits, 1 credit = 1000). `ref` must be unique per spend (e.g. `task:<id>`): the server
   * is idempotent on it. Always queued first (survives a crash / offline), then sent shortly after when the server is reachable.
   */
  function recordUsage({ ref, costMc } = {}) {
    const cost = Math.floor(Number(costMc));
    if (typeof ref !== 'string' || !/^[A-Za-z0-9_.:-]{1,90}$/.test(ref)) return { ok: false, error: 'invalid ref' };
    if (!Number.isFinite(cost) || cost < 1) return { ok: false, error: 'invalid cost' };
    const parts = Math.ceil(cost / MAX_USAGE_MC);
    // store.enqueue silently dedups on an exact ref match, so a split part's synthetic ref must never collide
    // with one a caller already queued directly (e.g. 'task:2' then 'task:2:1'). The allowed ref charset is
    // fixed (matches the server's), so collisions can't be ruled out by construction alone — check instead.
    const outbox = store.load().outbox;
    const taken = new Set(outbox.map((o) => o.ref));
    for (let i = 0; i < parts; i++) {
      const c = i === parts - 1 ? cost - MAX_USAGE_MC * (parts - 1) : MAX_USAGE_MC;
      let partRef = ref;
      if (parts > 1) {
        partRef = `${ref}:${i + 1}`;
        for (let suffix = 1; taken.has(partRef); suffix++) partRef = `${ref}:${i + 1}:${suffix}`;
      }
      taken.add(partRef);
      store.enqueue({ ref: partRef, costMc: c, at: now() });
    }
    if (online !== false && started && !flushTimer) {
      flushTimer = setTimer(() => { flushTimer = null; flushOutbox().then(emit).catch(() => {}); }, FLUSH_DELAY_MS);
      if (flushTimer && typeof flushTimer.unref === 'function') flushTimer.unref();
    }
    emit();
    return { ok: true, queued: parts };
  }

  // ---------- lifecycle ----------
  /** Begin refreshing. A missing / nearly-expired stored token is refreshed right away, otherwise at the normal cadence. */
  function start() {
    if (started) return;
    started = true;
    const st = store.load();
    const left = st.expiresAt - effectiveNow();
    if (!st.token || left < MIN_LIFE_BEFORE_REFRESH_MS) refresh().catch(() => {});
    else schedule(Math.min(REFRESH_MS, left - MIN_LIFE_BEFORE_REFRESH_MS + RETRY_MIN_MS) * (1 + (random() * 2 - 1) * JITTER));
    emit();
  }

  function stop() {
    started = false;
    if (timer) clearTimer(timer);
    if (flushTimer) clearTimer(flushTimer);
    timer = null; flushTimer = null;
  }

  return { start, stop, refresh, getStatus, canStartTask, recordUsage, flushOutbox };
}

module.exports = { createLicenseClient, REFRESH_MS, RETRY_MIN_MS, RETRY_MAX_MS, MAX_USAGE_MC };
