/**
 * Detect-module for the direct-API-key provider. Unlike claude.js/codex.js there is no CLI binary to probe:
 * "installed" is always true (the app itself provides the runtime); "loggedIn" means "a usable key is stored".
 * The actual key store lives in main/api-key-secrets.js (wired up in index.js, same way email-connect.js is);
 * this module is handed a `hasKey`/`probe` pair by the caller so it stays decoupled from Electron/safeStorage.
 */
const id = 'anthropic';
const label = 'Anthropic API Key';
const loginArgs = null; // no CLI login - providers/index.js special-cases id==='anthropic' to open a key-entry modal instead

/** deps: { hasKey: () => boolean, probe: () => Promise<{ok, error?}> } */
async function detect(_bin, deps = {}) {
  const hasKey = deps.hasKey ? deps.hasKey() : false;
  if (!hasKey) return { id, label, installed: true, loggedIn: false, version: null, account: null, error: 'no API key saved' };
  if (!deps.probe) return { id, label, installed: true, loggedIn: true, version: null, account: null };
  const r = await deps.probe();
  return r.ok
    ? { id, label, installed: true, loggedIn: true, version: null, account: null }
    : { id, label, installed: true, loggedIn: false, version: null, account: null, error: r.error || 'key check failed' };
}

module.exports = { id, label, loginArgs, detect };
