'use strict';
/**
 * Encrypted on-disk state of the license client: one file holding the license token, the offline usage outbox,
 * the last server time and this machine's license device id. The whole JSON blob is sealed with Electron safeStorage
 * (DPAPI on Windows), so nothing about the license (credits, outbox, token) is readable or hand-editable on disk.
 * Without OS encryption nothing is ever written: the state lives in memory for this run only (and `persistent` is false).
 *
 * State shape: { v:1, deviceId, token, expiresAt(ms), license{plan,status,features,balanceMc,...}, lastServerTime(ms),
 *   lastSeenAt(ms, highest local clock ever observed: defeats rolling the clock back), outbox:[{ref,costMc,at}],
 *   droppedMc, lastError }
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;
const OUTBOX_MAX = 500; // oldest entries are dropped past this (a month of offline use is nowhere near it)

const newDeviceId = () => `dev_${crypto.randomBytes(16).toString('hex')}`; // matches the server's ^[A-Za-z0-9_.:-]{8,128}$

function blank() {
  return { v: VERSION, deviceId: newDeviceId(), token: null, expiresAt: 0, license: null, lastServerTime: 0, lastSeenAt: 0, outbox: [], droppedMc: 0, lastError: null };
}

const isInt = (n) => Number.isSafeInteger(n) && n >= 0;

/** Keep only well-formed fields from whatever was decrypted (the file is trusted but defensive anyway). */
function sanitize(raw) {
  const s = blank();
  if (!raw || typeof raw !== 'object') return s;
  if (typeof raw.deviceId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(raw.deviceId)) s.deviceId = raw.deviceId;
  if (typeof raw.token === 'string' && raw.token.length <= 4096) s.token = raw.token;
  if (isInt(raw.expiresAt)) s.expiresAt = raw.expiresAt;
  if (raw.license && typeof raw.license === 'object') s.license = raw.license;
  if (isInt(raw.lastServerTime)) s.lastServerTime = raw.lastServerTime;
  if (isInt(raw.lastSeenAt)) s.lastSeenAt = raw.lastSeenAt;
  if (isInt(raw.droppedMc)) s.droppedMc = raw.droppedMc;
  if (typeof raw.lastError === 'string') s.lastError = raw.lastError.slice(0, 300);
  if (Array.isArray(raw.outbox)) {
    s.outbox = raw.outbox
      .filter((o) => o && typeof o.ref === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(o.ref) && isInt(o.costMc) && o.costMc > 0)
      .map((o) => ({ ref: o.ref, costMc: o.costMc, at: isInt(o.at) ? o.at : 0 }))
      .slice(-OUTBOX_MAX);
  }
  return s;
}

/** deps: { file, safeStorage, fsImpl? }. */
function createLicenseStore({ file, safeStorage, fsImpl = fs }) {
  const canEncrypt = () => !!(safeStorage && safeStorage.isEncryptionAvailable());
  let state = null;

  function load() {
    if (state) return state;
    let raw = null;
    try {
      if (canEncrypt() && fsImpl.existsSync(file)) {
        const enc = fsImpl.readFileSync(file, 'utf8').trim();
        raw = JSON.parse(safeStorage.decryptString(Buffer.from(enc, 'base64')));
      }
    } catch { raw = null; } // unreadable (other OS user, corrupt): start fresh, never crash the app
    state = sanitize(raw);
    return state;
  }

  function flush() {
    if (!state || !canEncrypt()) return false;
    try {
      const enc = safeStorage.encryptString(JSON.stringify(state)).toString('base64');
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fsImpl.writeFileSync(tmp, enc, { mode: 0o600 });
      fsImpl.renameSync(tmp, file); // atomic: a crash mid-write never leaves a half file
      return true;
    } catch { return false; }
  }

  /** Merge a patch (outbox is replaced as a whole when given) and persist. Returns the new state (a copy). */
  function update(patch = {}) {
    const s = load();
    Object.assign(s, sanitize({ ...s, ...patch }));
    flush();
    return get();
  }

  const get = () => JSON.parse(JSON.stringify(load()));

  /** Add one outbox entry (no-op when the ref is already queued). Returns the queued entries. */
  function enqueue(entry) {
    const s = load();
    if (!s.outbox.some((o) => o.ref === entry.ref)) {
      s.outbox.push(entry);
      if (s.outbox.length > OUTBOX_MAX) { s.droppedMc += s.outbox.slice(0, s.outbox.length - OUTBOX_MAX).reduce((a, o) => a + o.costMc, 0); s.outbox = s.outbox.slice(-OUTBOX_MAX); }
      flush();
    }
    return s.outbox.map((o) => ({ ...o }));
  }

  function removeFromOutbox(ref) {
    const s = load();
    s.outbox = s.outbox.filter((o) => o.ref !== ref);
    flush();
  }

  /** Forget the token + license (denied / signed out) but keep the outbox, so offline spend is still reported. */
  function clearToken() { return update({ token: null, expiresAt: 0, license: null }); }

  return { load: get, update, enqueue, removeFromOutbox, clearToken, persistent: canEncrypt, OUTBOX_MAX };
}

module.exports = { createLicenseStore, newDeviceId, sanitize, OUTBOX_MAX };
