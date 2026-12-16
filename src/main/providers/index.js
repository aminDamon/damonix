const claude = require('./claude');
const codex = require('./codex');
const anthropic = require('./anthropic');
const openaiCompatible = require('./openai-compatible');
const googleGenai = require('./google-genai');
const { openTerminal } = require('./detect');

const PROVIDERS = { claude, codex, anthropic, 'openai-compatible': openaiCompatible, 'google-genai': googleGenai };
const IDS = Object.keys(PROVIDERS);
// Providers with no CLI at all - a key-entry modal instead of a terminal login, and no `installed` concept
// distinct from "has a key" (see each one's detect module and providers/api-key-tools.js's runtimes).
const API_KEY_PROVIDER_IDS = ['anthropic', 'openai-compatible', 'google-genai'];
const ready = (p) => !!(p && p.installed && p.loggedIn);

const CACHE_TTL_MS = 20000;
let cache = null; // { key, at, value }

// Detection spawns two CLIs (claude/codex) plus a key-store check for each API-key provider (no CLI to
// spawn - see each one's detect module); cached for 20 s unless opts.force (Re-check, after login/key save).
// opts.apiKeyDeps: { [providerId]: { hasKey, probe } }, passed straight through to that provider's detect().
async function detectAll(opts = {}) {
  const claudeBin = opts.claudeBin || 'claude', codexBin = opts.codexBin || 'codex';
  const key = claudeBin + ' ' + codexBin;
  if (!opts.force && cache && cache.key === key && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  const apiKeyDeps = opts.apiKeyDeps || {};
  const [c, x, ...apiKeyResults] = await Promise.all([
    claude.detect(claudeBin),
    codex.detect(codexBin),
    ...API_KEY_PROVIDER_IDS.map((id) => PROVIDERS[id].detect(null, apiKeyDeps[id] || {})),
  ]);
  const value = { claude: c, codex: x };
  API_KEY_PROVIDER_IDS.forEach((id, i) => { value[id] = apiKeyResults[i]; });
  cache = { key, at: Date.now(), value };
  return cache.value;
}

function clearCache() { cache = null; }

// Auto-connect: a manual choice (choice !== 'auto') always sticks. In auto mode:
// a ready provider wins (claude first, then codex, then API-key providers in listed order); none ready -> the installed one (claude first), else null.
function resolveActive(results, choice = 'auto') {
  if (IDS.includes(choice)) return choice;
  if (ready(results.claude)) return 'claude';
  if (ready(results.codex)) return 'codex';
  for (const id of API_KEY_PROVIDER_IDS) if (ready(results[id])) return id;
  if (results.claude?.installed) return 'claude';
  if (results.codex?.installed) return 'codex';
  return null;
}

// State sent to the renderer: { choice, active, activeReady, needsChoice, providers, checkedAt }
// needsChoice: auto mode, both CLI providers ready and the user was never asked (the UI asks once; Claude runs meanwhile).
function buildState(results, choice, asked = false) {
  const c = IDS.includes(choice) ? choice : 'auto';
  const active = resolveActive(results, c);
  return { choice: c, active, activeReady: ready(results[active]), needsChoice: c === 'auto' && !asked && ready(results.claude) && ready(results.codex), providers: results, checkedAt: Date.now() };
}

function login(id, opts = {}) {
  const p = PROVIDERS[id];
  if (!p) return { ok: false, error: `Unknown provider: ${id}` };
  if (API_KEY_PROVIDER_IDS.includes(id)) return { ok: true, openModal: true }; // no CLI login: the renderer opens the key-entry modal
  const bin = id === 'claude' ? (opts.claudeBin || 'claude') : (opts.codexBin || 'codex');
  try { openTerminal(bin, p.loginArgs); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
}

module.exports = { PROVIDERS, IDS, API_KEY_PROVIDER_IDS, detectAll, clearCache, resolveActive, buildState, login, ready };
