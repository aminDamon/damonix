/**
 * Detect-module for the OpenAI-Chat-Completions-compatible provider (OpenRouter/OpenAI/DeepSeek/Groq/
 * Together/custom - see openai-presets.js). Same no-CLI shape as anthropic.js: "installed" is always
 * true, "loggedIn" means "a usable key is stored for whichever preset is currently selected".
 */
const id = 'openai-compatible';
const label = 'OpenAI-compatible (OpenRouter, OpenAI, DeepSeek...)';
const loginArgs = null; // no CLI login - providers/index.js opens the key-entry modal instead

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
