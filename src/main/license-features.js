'use strict';
// Feature flags from the signed license token (main process only). Pure logic over the license client's getStatus() answer
// (whose `features` come from the token verified in license-verify.js); no Electron, no network, nothing the renderer sends.
//
//   FEATURES                      goal | gmail | blog  (same ids as server/src/plans.js)
//   hasFeature(status, name)      true only for a valid, unexpired, this-device token that lists the feature
//   lockedResult(name)            { ok:false, code:'FEATURE_LOCKED', feature, error }  (shape returned over IPC)
//   lockedError(name)             Error with .code = 'FEATURE_LOCKED' (for throw-style call sites)
//   createFeatureGate({ getStatus, enforced })
//     -> { enabled(name), check(name) -> null | lockedResult, assert(name) throws lockedError, enforced() }
//
// The gate is DORMANT (everything enabled) while the license system is off (DAMON_LICENSE !== '1'), exactly like the task gate.
// Call sites repeat the check on purpose (IPC handler + the service/launch code behind it) so one patched check is not enough.
const FEATURES = Object.freeze({ GOAL: 'goal', GMAIL: 'gmail', BLOG: 'blog' });
const KNOWN = new Set(Object.values(FEATURES));
const CODE = 'FEATURE_LOCKED';

function hasFeature(status, name) {
  const s = status || {};
  return !!(s.ok && KNOWN.has(name) && Array.isArray(s.features) && s.features.includes(name));
}

function lockedResult(name) {
  return { ok: false, code: CODE, feature: String(name), error: `The "${name}" feature is not included in your license plan.` };
}

function lockedError(name) {
  return Object.assign(new Error(lockedResult(name).error), { code: CODE, feature: String(name) });
}

function createFeatureGate({ getStatus, enforced = () => true }) {
  const on = () => { try { return !!enforced(); } catch { return true; } };
  // Fail closed: if the status cannot be read, the feature is locked.
  const enabled = (name) => {
    if (!on()) return true;
    try { return hasFeature(getStatus(), name); } catch { return false; }
  };
  const check = (name) => (enabled(name) ? null : lockedResult(name));
  const assert = (name) => { if (!enabled(name)) throw lockedError(name); };
  return { enabled, check, assert, enforced: on };
}

module.exports = { FEATURES, FEATURE_LOCKED: CODE, hasFeature, lockedResult, lockedError, createFeatureGate };
