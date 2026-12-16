/**
 * Detect-module for the direct Google AI Studio (Gemini) provider. Same no-CLI shape as anthropic.js.
 */
const id = 'google-genai';
const label = 'Google AI Studio (Gemini)';
const loginArgs = null;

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
