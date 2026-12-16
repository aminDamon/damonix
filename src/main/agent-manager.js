const { spawn, exec } = require('child_process');
const { EventEmitter } = require('events');
const { randomUUID } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MODEL_CATALOG, EFFORT_LEVELS } = require('../shared/constants');
const { AgentRegistry } = require('./agent-registry');
const { SYSTEM_PROMPTS, cabinetGrantPrompt } = require('./prompts');
const { FOUNDER_DIRECTOR_PROMPT, directorPrompt } = require('./founder-prompts');
const { codexTiers } = require('./providers/autopilot-policy');
const { founderDefaults } = require('./founder-store');
const { getProfile } = require('./agent-profiles');
const { extractFileChange, extractToolResults, FileChangeTracker } = require('./file-change');
const { createShellWatch, canChangeFiles, SHELL_TOOLS } = require('./shell-file-watch');
const { extractCommand, CommandTracker } = require('./command-run');
const claudeRuntime = require('./providers/claude-runtime');
const codexRuntime = require('./providers/codex-runtime');
const { captureCodexFileDiff } = require('./providers/codex-file-diff');
const { readCodexContext } = require('./providers/codex-context');
const { parseChangedPaths } = require('./review-diff');
const { extractChanges } = require('./orchestrator');
const { toolUse, toolResult } = require('./providers/trace-shapes');
const { chatImagePaths } = require('./image-attach');
const anthropicRuntime = require('./providers/anthropic-runtime');
const openaiCompatibleRuntime = require('./providers/openai-compatible-runtime');
const googleGenaiRuntime = require('./providers/google-genai-runtime');

// Runtimes with no CLI at all: each makes its own HTTP calls and executes tools in-process (see
// providers/api-key-tools.js). Keyed by provider id so adding a 4th one is a registry entry, not new
// branches scattered through this file. `buildClient`/`buildTurnArgs` below are how _spawn talks to each.
const FILE_EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit']; // a founder employee with one of these gets the shell-write guard
const API_KEY_RUNTIMES = { anthropic: anthropicRuntime, 'openai-compatible': openaiCompatibleRuntime, 'google-genai': googleGenaiRuntime };

const CONTEXT_WINDOW_TOKENS = 200000;
const IDLE_AGENT_MS = 10 * 60 * 1000; // reapIdle: an agent process unused this long is stopped
const MAX_IDLE_AGENTS = 8; // reapIdle: and above this many idle ones, the longest-unused go first
/** For the process-guard hook (process-guard-hook.js): the app's PID, and in dev its own Vite port, must never be killed. */
const protectEnv = () => ({ DAMONIX_APP_PID: String(process.pid), DAMONIX_PROTECT_PORTS: process.env.NODE_ENV === 'development' ? (process.env.DAMONIX_DEV_PORT || '5173') : '' });
const MCP_WAIT_MAX_MS = 90000; // upper bound for waiting on MCP servers (polled via the free mcp_status request)
// Playwright MCP starts through npx: a cold start (first run downloads the package) is far slower than the CLI's
// default 30s MCP startup timeout, after which the server is "failed" for the whole process. Agents with Playwright
// get this startup timeout instead (env MCP_TIMEOUT, a default: a value the user set wins) and _waitForMcp waits as long.
const PLAYWRIGHT_MCP_TIMEOUT_MS = 120000;
const KNOWN_MCP_FILE = path.join(os.homedir(), '.damonix-mcp.json');
/** Server names in a generated installed-MCP config file ([] on any error). */
const grantedNames = (file) => { try { return file ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers || {}) : []; } catch { return []; } };
const LEGACY_KNOWN_MCP_FILE = path.join(os.homedir(), '.damon-agent-mcp.json'); // pre-rename name; read as fallback only
const INSTALL_HELP =
  'Claude Code CLI was not found. Install it with:\n  npm install -g @anthropic-ai/claude-code\nthen run `claude` once to log in, and restart Damonix.';
const CODEX_INSTALL_HELP =
  'Codex CLI was not found. Install it with:\n  npm install -g @openai/codex\nthen run `codex login`, and restart Damonix.';

function checkCli(bin) {
  return new Promise((resolve) => {
    exec(`${bin} --version`, { timeout: 20000, windowsHide: true }, (err, stdout) =>
      resolve(err ? { ok: false } : { ok: true, version: String(stdout).trim() })
    );
  });
}

/**
 * MCP config files the CLI does not pick up on its own. (~/.claude.json user/project servers and
 * <cwd>/.mcp.json are auto-loaded by the CLI; claude_desktop_config.json is not.)
 */
function desktopConfigCandidates() {
  const home = os.homedir();
  return [
    process.env.APPDATA && path.join(process.env.APPDATA, 'Claude', 'claude_desktop_config.json'),
    path.join(home, '.claude', 'claude_desktop_config.json'),
    path.join(home, '.config', 'claude', 'claude_desktop_config.json'),
  ].filter(Boolean);
}

function findMcpConfigs(cwd) {
  return desktopConfigCandidates().filter((f) => {
    try { return Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers || {}).length > 0; } catch { return false; }
  });
}

/**
 * Playwright MCP for the testing agent. It is injected under its own key so it can never collide with a server of the
 * same name in the user's config. The server definition is the user's own "playwright" entry of
 * claude_desktop_config.json when there is one (their browser/flags win), otherwise headless `npx @playwright/mcp@latest`
 * over stdio (through `cmd /c` on Windows, where npx is a .cmd shim).
 */
const PLAYWRIGHT_MCP_KEY = 'damon_playwright';
// Claude Code's built-in Claude artifacts server (claude.ai pages / designs). In -p mode the CLI adds it only with
// CLAUDE_CODE_ARTIFACT=1, without --strict-mcp-config and with "Artifact" in a --tools allowlist (claude-runtime buildArgs).
const ARTIFACTS_MCP_KEY = 'claude-artifacts';
function playwrightServer(files = desktopConfigCandidates(), platform = process.platform) {
  for (const f of files) {
    try {
      const sv = (JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers || {}).playwright;
      if (sv && typeof sv === 'object' && (typeof sv.command === 'string' || typeof sv.url === 'string')) return sv;
    } catch { /* unreadable config: try the next one */ }
  }
  const npx = ['-y', '@playwright/mcp@latest', '--headless'];
  return platform === 'win32' ? { command: 'cmd', args: ['/c', 'npx', ...npx] } : { command: 'npx', args: npx };
}

/**
 * This turn's own cost from a runtime's reported cost. Claude CLI's total_cost_usd is cumulative for the whole PROCESS,
 * so the baseline sits on the process `state` (a respawn = new state = baseline 0; a lower value also means "restarted").
 * Every other runtime (API keys, Codex) already reports the turn's own cost.
 */
function turnCostOf(state, runtimeId, costUsd) {
  const now = Number(costUsd) || 0;
  if (runtimeId !== 'claude') return now;
  const last = state.lastCostCum || 0;
  state.lastCostCum = now;
  return now >= last ? now - last : now;
}

const COMPRESS_MIN_CHARS = 16000; // ~4k tokens: below this a compression costs more than it saves
const COMPRESS_MIN_SUMMARY = 200;
const COMPRESS_MAX_SUMMARY = 14000; // ~3.5k tokens
const COMPRESS_TIMEOUT_MS = 240000;
const COMPRESS_PROMPT = `[CONTEXT COMPRESSION - system request, not from the user]
Write a handoff summary of everything in this conversation so that a fresh copy of you can continue the work seamlessly.
Do NOT use any tools and do NOT continue or start any task; reply with the summary only, max ~1500 words, in the language the user used. Use exactly these sections:
## Goal - the user's overall objective and the current request
## State - what is done, what is in progress, what remains (be specific)
## Decisions - choices made and why, user preferences/constraints, answers the user gave
## Files - paths you changed or that matter, with one line each on what/why (exact paths, identifiers, commands, error messages that are still relevant)
## Open issues - bugs, blockers, unanswered questions, things to verify
Keep exact names/paths/values; drop narration, dead ends, resolved errors and raw tool output.`;
// Automatic compression (see _maybeAutoCompress). The threshold is the agent's REAL context size in tokens
// (system prompt + tool schemas + conversation, as reported by the API), not the chars/4 estimate.
const AUTO_COMPRESS_DEFAULT_TOKENS = 120000; // 60% of the window: every later call re-reads all of it
const AUTO_COMPRESS_MIN_TOKENS = 20000; // lower thresholds would sit under a fresh agent's baseline and loop
const AUTO_COMPRESS_MIN_GROWTH = 20000; // hysteresis: growth required over the post-compression baseline / a failed attempt
const NEW_TASK_COMPRESS_TOKENS = 40000; // maybeResetForNewTask: summarise an earlier task's context above this size
const AUTO_COMPRESS_STATUS ='فشرده‌سازی خودکار کانتکست…';

/** Parse a token threshold: undefined for "not set / invalid", 0 for "off", otherwise clamped to the sane minimum. */
function parseThreshold(v) {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return undefined;
  if (n === 0) return 0;
  return Math.max(AUTO_COMPRESS_MIN_TOKENS, Math.round(n));
}

/** Context size of one API call from a stream-json "assistant" line (main thread only), or 0. */
function contextTokensOf(obj) {
  if (!obj || obj.type !== 'assistant' || obj.parent_tool_use_id) return 0; // sub-agent calls have their own context
  const u = obj.message && obj.message.usage;
  if (!u) return 0;
  return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
}

/** Store key (next to the resume ids) of a compression summary not yet delivered to a new process. */
const seedKey = (name) => `${name}::seed`;

// Project context note (contextNote: company block, cabinet/rules index, ...): sent whole to a process once, later only
// the lines that changed. It is ~20k chars in Founder mode and used to be re-sent on EVERY prompt (+~12k tokens each).
const NOTE_FULL_EVERY = 8; // re-send the whole note after this many deltas, so the model never stacks too many of them
const NOTE_UNCHANGED = '[Project context: unchanged since your previous message; it still applies.]';

/**
 * The lines of `next` that differ from `prev`, grouped under their section header (the nearest earlier line that is not
 * indented and not a "- " list item), or null when a delta would not be clearly smaller than the whole note.
 */
function noteDelta(prev, next) {
  const keyed = (text) => {
    const lines = String(text).split('\n');
    let header = '';
    return lines.map((line) => {
      if (line.trim() && !/^\s|^-/.test(line)) header = line;
      return { header, line, key: `${header}\u0000${line}` };
    }).filter((x) => x.line.trim());
  };
  const a = keyed(prev);
  const b = keyed(next);
  const inA = new Set(a.map((x) => x.key));
  const inB = new Set(b.map((x) => x.key));
  const groups = new Map();
  const add = (x, sign) => {
    if (!groups.has(x.header)) groups.set(x.header, []);
    groups.get(x.header).push(`${sign} ${x.line}`);
  };
  a.forEach((x) => { if (!inB.has(x.key)) add(x, '- no longer true:'); });
  b.forEach((x) => { if (!inA.has(x.key)) add(x, '+ now:'); });
  if (!groups.size) return '';
  const body = [...groups].map(([h, rows]) => `${h ? `In "${h.slice(0, 120)}":\n` : ''}${rows.join('\n')}`).join('\n');
  const text = `Project context update: everything in the project context of your earlier messages still applies, except these lines:\n${body}`;
  return text.length < String(next).length * 0.5 ? text : null;
}

const seedBlock = (summary) =>
  `[Compressed context of your earlier work in this session - the previous conversation was replaced by this summary. Treat it as your memory; re-read files when exact details matter.]\n${summary}\n[End of compressed context]\n\n`;

const STATUS_THROTTLE_MS = 1500;
const short = (t, n = 48) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const base = (p) => String(p || '').split(/[\\/]/).pop();

/** Turn a stream-json "assistant" line into a short, human status (or null). */
function describeActivity(obj) {
  const blocks = obj?.message?.content;
  if (obj.type !== 'assistant' || !Array.isArray(blocks)) return null;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.type === 'tool_use') {
      const inp = b.input || {};
      switch (b.name) {
        case 'Read': return `Reading ${base(inp.file_path)}`;
        case 'Write': return `Writing ${base(inp.file_path)}`;
        case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Editing ${base(inp.file_path || inp.notebook_path)}`;
        case 'Grep': return `Searching “${short(inp.pattern, 24)}”`;
        case 'Glob': return 'Finding files';
        case 'Bash': return `Running: ${short(inp.command, 28)}`;
        case 'WebSearch': case 'WebFetch': return 'Searching the web';
        case 'Task': case 'Agent': return 'Delegating to a sub-agent';
        default: return `Using ${b.name}`;
      }
    }
    if (b.type === 'thinking') return 'Thinking…';
    if (b.type === 'text' && b.text && b.text.trim()) return short(b.text.trim().split(/\r?\n/)[0]);
  }
  return null;
}

/** Blog agent: stream-json "assistant" line -> phase steps [{ kind: 'searching'|'reading'|'drafting', text }]. */
function describeBlogSteps(obj) {
  const blocks = obj?.message?.content;
  const out = [];
  if (obj?.type !== 'assistant' || !Array.isArray(blocks)) return out;
  for (const b of blocks) {
    if (b.type === 'text' && b.text) {
      for (const line of String(b.text).split(/\r?\n/)) {
        const m = /^\s*\[(searching|reading|drafting)\]\s*(.*)$/i.exec(line);
        if (m) out.push({ kind: m[1].toLowerCase(), text: short(m[2], 120) });
      }
    } else if (b.type === 'tool_use') {
      const inp = b.input || {};
      if (b.name === 'WebSearch') out.push({ kind: 'searching', text: short(inp.query, 120) });
      else if (b.name === 'WebFetch') out.push({ kind: 'reading', text: short(inp.url, 120) });
      else if (b.name === 'Bash') {
        const u = /https?:\/\/[^\s"']+/.exec(String(inp.command || ''));
        if (u && /scrap/i.test(inp.command)) out.push({ kind: 'reading', text: short(u[0], 120) });
      }
    }
  }
  return out;
}

/** "Claude Opus 5.5" / "opus-5.5" / "anthropic/claude-opus-5-5" -> ['opus', '5', '5'] (vendor words dropped). */
function modelNameParts(name) {
  const parts = String(name).toLowerCase().match(/[a-z]+|\d+/g) || [];
  while (parts[0] === 'anthropic' || parts[0] === 'claude') parts.shift();
  return parts;
}

/**
 * Resolve a model name as a user writes it. The same name written differently ("opus 5.5") wins; on Anthropic
 * providers a bare family name ("opus") then means its newest version, like the CLI's own aliases.
 * Otherwise `matches` is returned unchanged (more or less than one match = unresolved).
 */
function matchModelName(models, requested, provider, matches) {
  const wanted = modelNameParts(requested).join(' ');
  if (!wanted) return matches;
  const same = models.filter(({ id }) => modelNameParts(id).join(' ') === wanted);
  if (same.length) return same;
  if ((provider !== 'claude' && provider !== 'anthropic') || !['haiku', 'sonnet', 'opus', 'fable'].includes(wanted)) return matches;
  const family = models.map((model) => ({ model, parts: modelNameParts(model.id) })).filter(({ parts }) => parts[0] === wanted);
  if (!family.length) return matches;
  family.sort((a, b) => b.parts.slice(1).join('.').localeCompare(a.parts.slice(1).join('.'), 'en', { numeric: true }));
  return [family[0].model];
}

function cancelError(agent) {
  return Object.assign(new Error(`${agent} was cancelled by the user`), { code: 'AGENT_CANCELLED', agent });
}

function killTree(proc) {
  if (!proc || proc.killed || proc.exitCode != null || proc.signalCode != null) return;
  if (process.platform === 'win32' && proc.pid) {
    // shell:true on Windows means proc is cmd.exe; kill the whole tree.
    exec(`taskkill /pid ${proc.pid} /T /F`, { windowsHide: true }, () => {});
  } else {
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill(); }
  }
}

/**
 * One persistent Claude Code process per (session, agent), speaking stream-json
 * over stdin/stdout. A turn is complete when a {"type":"result"} line arrives.
 */
class AgentManager extends EventEmitter {
  /** getProvider: () => 'claude' | 'codex' | 'anthropic' | 'openai-compatible' | 'google-genai', read each time an agent process is spawned (default: claude). */
  constructor({ claudeBin = 'claude', codexBin = 'codex', getProvider, getApiKeyConfig, getEnabledModels, autoCompressTokens, getResumeId, persistResumeId, forgetResumeId } = {}) {
    super();
    this.registry = new AgentRegistry(); // dynamic agent registry: built-ins + per-chat custom agents
    this.deliversContextNote = true; // orchestrator: pass the project context note as sendToAgent opts.note (see _withNote)
    // Auto-compress threshold in tokens (0 = off). Env DAMON_AUTO_COMPRESS_TOKENS[_<AGENT>] overrides it.
    const t = parseThreshold(autoCompressTokens);
    this.autoCompressTokens = t === undefined ? AUTO_COMPRESS_DEFAULT_TOKENS : t;
    this.autoCompressTokensExplicit = t !== undefined; // true when the caller (settings) set a global value, not just the built-in default
    this.claudeBin = claudeBin || 'claude';
    this.codexBin = codexBin || 'codex';
    this.getProvider = typeof getProvider === 'function' ? getProvider : () => 'claude';
    // (providerId) => { key, baseURL?, preset? } | null, read fresh per spawn (never cached on `this`). See api-key-secrets.js.
    this.getApiKeyConfig = typeof getApiKeyConfig === 'function' ? getApiKeyConfig : () => null;
    // (providerId) => string[] of model ids the user enabled in the Provider settings tab (empty = none yet).
    // See enabled-models-store.js. Used as effectiveModel's fallback on API-key providers instead of the
    // hardcoded Claude model id in agent-profiles.js, which is meaningless to e.g. OpenRouter.
    this.getEnabledModels = typeof getEnabledModels === 'function' ? getEnabledModels : () => [];
    this._apiClients = new Map(); // "providerId::key::baseURL" -> SDK client (or null for google-genai, which needs no client object), so turns reuse one client
    // Reattaching a Claude Code CLI conversation after this app restarts (main slot only): the CLI's own
    // session id for (sessionId, agent), read/written/dropped by the caller (see index.js, `agentResumeIds`).
    this.getResumeId = typeof getResumeId === 'function' ? getResumeId : null;
    this.persistResumeId = typeof persistResumeId === 'function' ? persistResumeId : null;
    this.forgetResumeId = typeof forgetResumeId === 'function' ? forgetResumeId : null;
    this.knownGood = new Set(); // MCP servers seen connected at least once (persisted): only these gate a turn
    for (const f of [KNOWN_MCP_FILE, LEGACY_KNOWN_MCP_FILE]) {
      try { JSON.parse(fs.readFileSync(f, 'utf8')).forEach((n) => this.knownGood.add(n)); break; } catch { /* missing: try the legacy file, else first run */ }
    }
    this.sessions = new Map(); // sessionId -> { projectPath, agents: { name: state } }
    this.modelChoices = new Map(); // `${sessionId}::${agent}` -> { provider, id|null }; id null = user skipped (profile default)
    this.effortChoices = new Map(); // `${sessionId}::${agent}` -> { provider, id|null }; id null = user skipped (profile default); same convention as modelChoices
    this.powerLevels = new Map(); // sessionId -> the power level the current picks were made under
    this.browserChoices = new Set(); // `${sessionId}::${agent}`: on-demand Chrome agents whose chat needed the browser
    this.figmaChoices = new Set(); // `${sessionId}::${agent}`: on-demand Figma agents whose chat needed Figma
    this.artifactsChoices = new Set(); // `${sessionId}::${agent}`: Founder employees aminDamon gave Claude artifacts / design access
    this.specSwapCount = 0; // model/effort differences met by a running agent since app start (see _noteSpecSwap)
  }

  /** The user's model choice for an agent in this chat, valid for the ACTIVE provider only. undefined = not asked yet, null = skipped. */
  getModelChoice(sessionId, agent) {
    const c = this.modelChoices.get(`${sessionId}::${agent}`);
    if (!c || c.provider !== this.getProvider()) return undefined;
    return c.id;
  }

  /**
   * Remember the choice (modelId null = skipped). Applies when the agent process is next spawned; running
   * processes are not touched. The hardcoded MODEL_CATALOG is only a suggestion list for API-key providers
   * (openai-compatible/google-genai/anthropic span far more models than it lists - e.g. OpenRouter's whole
   * catalog, enabled per-model in the Provider settings tab), so any non-empty id is accepted for those; only
   * claude/codex (fixed CLI model sets) are still checked against the catalog.
   */
  setModelChoice(sessionId, agent, modelId) {
    const provider = this.getProvider();
    const isApiKeyProvider = provider !== 'claude' && provider !== 'codex';
    const catalog = provider === 'codex' ? this.codexModelCatalog || MODEL_CATALOG.codex : MODEL_CATALOG[provider];
    if (modelId != null && !isApiKeyProvider && !(catalog || []).some((m) => m.id === modelId)) return false;
    if (modelId != null && isApiKeyProvider && !String(modelId).trim()) return false;
    this.modelChoices.set(`${sessionId}::${agent}`, { provider, id: modelId == null ? null : modelId });
    this.emit('modelChoice', { sessionId, agent, model: modelId == null ? null : modelId });
    return true;
  }

  async listCodexModels() {
    if (!this.codexModelRequest || Date.now() - this.codexModelCheckedAt > 20000) {
      this.codexModelCheckedAt = Date.now();
      this.codexModelRequest = codexRuntime.listModels(this.codexBin).catch(() => []);
    }
    const discovered = await this.codexModelRequest;
    this.codexModelCatalog = [...discovered, ...MODEL_CATALOG.codex.filter(({ id }) => !discovered.some((model) => model.id === id))];
    return this.codexModelCatalog;
  }

  async resolveRequestedModel(name, { allowCodexFallback = false } = {}) {
    const provider = this.getProvider();
    const models = provider === 'codex' ? await this.listCodexModels()
      : provider === 'claude' ? MODEL_CATALOG.claude
      : this.getEnabledModels(provider).map((id) => ({ id, label: id }));
    const requested = name.trim().toLowerCase();
    const exactId = models.find(({ id }) => id.toLowerCase() === requested);
    const astra = MODEL_CATALOG.codex.find(({ id }) => id === 'gpt-6.2-astra');
    const requestsAstra = requested === 'astra' || requested === astra.id || requested === astra.label.toLowerCase();
    const exactModel = exactId || (provider === 'codex' && requestsAstra ? astra : null);
    let matches = exactModel ? [exactModel] : models.filter(({ id, label }) =>
      label?.toLowerCase() === requested || id.toLowerCase().split(/[^a-z0-9]+/).includes(requested));
    if (!exactModel) matches = matchModelName(models, requested, provider, matches);
    if (this.getProvider() !== provider) return null;
    if (matches.length !== 1 && allowCodexFallback && requestsAstra) {
      return { model: astra.id, provider: 'codex' };
    }
    if (matches.length !== 1) return null;
    const model = matches[0].id;
    return provider === 'codex' ? codexRuntime.modelFor({ modelOverride: model }) : model;
  }

  observedCodexModel(sessionId, agent) {
    const session = this.sessions.get(sessionId);
    const active = session && this._slots(session).find((slot) => slot.busy.has(agent) && slot.agents[agent]?.observedModel);
    const main = session?.main.agents[agent];
    return active?.agents[agent].observedModel || main?.observedModel ||
      (!main && readCodexContext(this.getResumeId?.(sessionId, `${agent}::codex`)).model) || null;
  }

  /** Model an agent in this chat runs / will run with (null = the CLI's own default, Codex only). */
  effectiveModel(sessionId, agent) {
    const provider = this.getProvider();
    const choice = this._chosenModel(sessionId, agent);
    if (provider === 'codex') {
      return codexRuntime.modelFor({ modelOverride: choice }, agent);
    }
    if (choice) return choice;
    // Direct API-key providers (anthropic/openai-compatible/google-genai) span far more models than
    // agent-profiles.js's hardcoded `model` (a Claude model id, meaningless to e.g. OpenRouter - it was being
    // sent through literally as the model id, which is the bug this guards against). With no explicit per-chat
    // choice, fall back to the first model the user enabled in the Provider settings tab for this provider;
    // only when nothing is enabled yet does the profile's Claude id remain as a last resort (keeps behavior
    // identical to before the model catalog existed, for a provider the user hasn't configured any models for).
    if (provider !== 'claude') {
      const enabled = this.getEnabledModels(provider);
      if (enabled && enabled.length) return enabled[0];
    }
    return this._profileFor(sessionId, agent).model || null;
  }

  /**
   * Execution profile of an agent in a chat. A dynamic agent registered for THIS chat (this.registry, goal mode) gets
   * its own role/tools/model/effort from the registry definition on top of the default profile (least privilege:
   * tools = exactly the registered list, [] = none); everything else uses the static agent-profiles.js entry.
   * Its prompt is NOT put into profile.systemPrompt (that would replace Claude Code's default system prompt and drop
   * tool instructions); it is prepended to the first message instead (see _promptFor / _turn).
   */
  /**
   * Model asked for an agent in this chat. A goal agent's registered model is fixed; a founder employee's registered model is
   * only its default: aminDamon's per-route pick (stored as the chat's model choice) wins over it.
   */
  _chosenModel(sessionId, agent, provider = this.getProvider()) {
    const def = this.registry.dynamicDef(sessionId, agent);
    // An employee hired without a model would run the CLI's default (often the most expensive one): on Claude it gets
    // its role default instead (founder-store ROLE_DEFAULTS).
    if (def?.founder) {
      const picked = this.getModelChoice(sessionId, agent);
      if (picked) return picked;
      if (provider === 'codex') {
        const catalog = this.codexModelCatalog || MODEL_CATALOG.codex;
        const tiers = codexTiers(catalog);
        if (catalog.some(({ id }) => id === def.model) && !tiers.heavy.includes(def.model)) return def.model;
        return founderDefaults(def, provider, catalog).model;
      }
      if (provider === 'claude' && (!def.model || /^gpt-/i.test(def.model))) return founderDefaults(def).model;
      return def.model || null;
    }
    return def?.model || this.getModelChoice(sessionId, agent);
  }

  _chosenEffort(sessionId, agent) {
    const def = this.registry.dynamicDef(sessionId, agent);
    if (def?.founder) {
      const fallback = founderDefaults(def).effort;
      const known = (EFFORT_LEVELS[this.getProvider()] || []).some((x) => x.id === fallback);
      return this.getEffortChoice(sessionId, agent) || def.effort || (known ? fallback : null);
    }
    return def?.effort || this.getEffortChoice(sessionId, agent);
  }

  _profileFor(sessionId, agent) {
    const def = this.registry.dynamicDef(sessionId, agent);
    // Founder mode: aminDamon runs the company himself and may look at the project (read-only) to answer and to learn it.
    if (!def && agent === 'aminDamon' && this.isFounderSession(sessionId)) return { ...getProfile(agent), tools: ['Read', 'Grep', 'Glob'], effort: 'low', founder: true };
    if (!def) return getProfile(agent);
    const profile = { ...getProfile(agent), tools: [...def.tools], model: def.model || null, effort: def.effort || null, mcp: 'none', chrome: false, project: def.project !== false };
    // Claude in Chrome (~12k tokens/turn): off until aminDamon routes with "browser": true (setBrowserChoice).
    if (def.founder) profile.chrome = 'on-demand';
    if (def.founder) profile.founderEmployee = true; // Codex restates the employee's file-edit discipline (codex-runtime toolLimitNote)
    // Claude artifacts (claude.ai pages: designs, prototypes, decks, docs): off until aminDamon routes with "design": true
    // (setArtifactsChoice). DAMON_ARTIFACTS=0 turns it off for every employee.
    if (def.founder && process.env.DAMON_ARTIFACTS !== '0') profile.artifacts = 'on-demand';
    // Founder employee that can edit files AND run a shell: the shell-write guard hook (claude-runtime hygieneSettingsFile)
    // makes it change files with Edit/Write and read them with Read, not with sed -i / heredocs / inline scripts / cat.
    if (def.founder && FILE_EDIT_TOOLS.some((t) => def.tools.includes(t)) && (def.tools.includes('Bash') || def.tools.includes('PowerShell'))) profile.shellGuard = true;
    return profile;
  }

  /** Static system prompt of a built-in agent, or the registered prompt of this chat's dynamic agent (role line + prompt). */
  _promptFor(sessionId, agent, provider = this.getProvider()) {
    const def = this.registry.dynamicDef(sessionId, agent);
    if (!def && agent === 'aminDamon' && this.isFounderSession(sessionId)) return provider === 'codex' ? directorPrompt(provider, this.codexModelCatalog) : FOUNDER_DIRECTOR_PROMPT;
    if (!def) return SYSTEM_PROMPTS[agent];
    return `You are "${def.id}", ${def.role}, a specialised agent in a multi-agent team.${def.prompt ? `\n\n${def.prompt}` : ''}${cabinetGrantPrompt(def.cabinet)}`;
  }

  /** Is this chat's project in Founder mode? `isFounderProject(projectPath)` is set by the main process (founder-store.js). */
  isFounderSession(sessionId) {
    const projectPath = this.sessions.get(sessionId)?.projectPath;
    try { return !!(projectPath && typeof this.isFounderProject === 'function' && this.isFounderProject(projectPath)); } catch { return false; }
  }

  /**
   * Called at the start of a task with the chat's power level. When it changed, the picks made for the other agents under
   * the old level are dropped (aminDamon's own model is the user's pick and stays).
   */
  applyPowerLevel(sessionId, level) {
    if ((this.powerLevels.get(sessionId) || 'medium') === level) return;
    this.powerLevels.set(sessionId, level);
    const prefix = `${sessionId}::`;
    for (const map of [this.modelChoices, this.effortChoices]) {
      for (const key of [...map.keys()]) if (key.startsWith(prefix) && key !== `${prefix}aminDamon`) map.delete(key);
    }
  }

  /** The user's effort choice for an agent in this chat, valid for the ACTIVE provider only. undefined = not asked yet, null = skipped. */
  getEffortChoice(sessionId, agent) {
    const c = this.effortChoices.get(`${sessionId}::${agent}`);
    if (!c || c.provider !== this.getProvider()) return undefined;
    return c.id;
  }

  /** Remember the choice (effortId null = skipped). Applies when the agent process is next spawned; running processes are not touched. */
  setEffortChoice(sessionId, agent, effortId) {
    const provider = this.getProvider();
    if (effortId != null && !(EFFORT_LEVELS[provider] || []).some((e) => e.id === effortId)) return false;
    this.effortChoices.set(`${sessionId}::${agent}`, { provider, id: effortId == null ? null : effortId });
    this.emit('modelChoice', { sessionId, agent, effort: effortId == null ? null : effortId }); // reuses the modelChoice event for broadcasting
    return true;
  }

  /** Effort level an agent in this chat runs / will run with (null = the profile's own default / none). */
  effectiveEffort(sessionId, agent) {
    const choice = this._chosenEffort(sessionId, agent);
    if (choice) return choice;
    return this._profileFor(sessionId, agent).effort || null;
  }

  /**
   * A task of this chat needs a real browser: attach Chrome to an agent whose profile says chrome 'on-demand'.
   * Sticky for the chat (switching back would cost a context-summary turn). Returns true when the agent is on-demand.
   * `explicit` = aminDamon's "browser" flag: Founder employees need it, a task text alone never grants them Chrome.
   */
  setBrowserChoice(sessionId, agent, on, explicit = false) {
    const profile = this._profileFor(sessionId, agent);
    if (profile.chrome !== 'on-demand' || (profile.founderEmployee && !explicit)) return false;
    if (on) this.browserChoices.add(`${sessionId}::${agent}`);
    return true;
  }

  /** Whether an agent in this chat runs / will run with Claude-in-Chrome attached. */
  effectiveChrome(sessionId, agent) {
    const c = this._profileFor(sessionId, agent).chrome;
    return c === 'on-demand' ? this.browserChoices.has(`${sessionId}::${agent}`) : !!c;
  }

  /** A Founder employee that runs with Chrome in this chat (its prompt has no browser rules of its own). */
  founderChrome(sessionId, agent) {
    return !!this._profileFor(sessionId, agent).founderEmployee && this.effectiveChrome(sessionId, agent);
  }

  /**
   * A task of this chat needs Figma: attach the Figma MCP to an agent whose profile says figma 'on-demand'. Sticky for the
   * chat, like the browser. Returns true when the agent is on-demand (the process is swapped on its next turn, _deliver).
   */
  setFigmaChoice(sessionId, agent, on) {
    if (this._profileFor(sessionId, agent).figma !== 'on-demand') return false;
    if (on) this.figmaChoices.add(`${sessionId}::${agent}`);
    return true;
  }

  /** Whether an agent in this chat runs / will run with the Figma MCP attached. */
  effectiveFigma(sessionId, agent) {
    const f = this._profileFor(sessionId, agent).figma;
    return f === 'on-demand' ? this.figmaChoices.has(`${sessionId}::${agent}`) : f === true;
  }

  /**
   * aminDamon gave this Founder employee access to Claude artifacts (the claude-artifacts MCP server: designs, prototypes,
   * decks, pages on claude.ai). Sticky for the chat, like Figma. Returns true when the agent is on-demand.
   */
  setArtifactsChoice(sessionId, agent, on) {
    if (this._profileFor(sessionId, agent).artifacts !== 'on-demand') return false;
    if (on) this.artifactsChoices.add(`${sessionId}::${agent}`);
    return true;
  }

  /** Whether an agent in this chat runs / will run with the claude-artifacts MCP server attached. */
  effectiveArtifacts(sessionId, agent) {
    const f = this._profileFor(sessionId, agent).artifacts;
    return f === 'on-demand' ? this.artifactsChoices.has(`${sessionId}::${agent}`) : f === true;
  }

  /**
   * Deny rules (--disallowedTools) for a Figma / artifacts process. Both only load in non-strict MCP mode, which would also
   * bring every claude.ai connector (Docs ...), every user-scope server and the project's .mcp.json servers; this lists what
   * the agent's own `mcp` mode would NOT have given it, so the model never sees (or pays tokens for) those tools.
   * 'servers' agents keep the same working servers as _serversConfigFile; Figma is kept only when the profile has it on.
   * claude-artifacts is never listed here: it is attached or not through CLAUDE_CODE_ARTIFACT (see _spawn).
   */
  _figmaDenyList(profile, cwd, granted = []) {
    const rule = (name) => 'mcp__' + String(name).replace(/[^A-Za-z0-9_-]/g, '_');
    const names = new Set(['claude.ai Claude Docs', 'claude.ai Figma']);
    let keep = new Set(granted); // servers this agent was granted (installed-MCP config) are never denied
    const privateNames = this._privateServerNames();
    try {
      const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
      for (const n of j.claudeAiMcpEverConnected || []) names.add(n);
      const all = j.mcpServers || {};
      const exclude = String(process.env.DAMON_MCP_EXCLUDE || '').split(',').map((x) => x.trim()).filter(Boolean);
      for (const n of Object.keys(all)) {
        names.add(n);
        if (profile.mcp === 'servers' && !exclude.includes(n) && !privateNames.has(n) && !(this.knownGood.size && !this.knownGood.has(n))) keep.add(n);
      }
    } catch { /* no user config: only the connector defaults are denied */ }
    try {
      for (const n of Object.keys(JSON.parse(fs.readFileSync(path.join(cwd || '.', '.mcp.json'), 'utf8')).mcpServers || {})) names.add(n);
    } catch { /* no project .mcp.json */ }
    const keepFigma = profile.figma === true;
    return [...names].filter((n) => !(keepFigma && /figma/i.test(n)) && n !== ARTIFACTS_MCP_KEY && !keep.has(n)).map(rule);
  }

  /** Live agent processes (roots only; their children are found by the resource monitor). Read-only. */
  listProcesses() {
    const out = [];
    for (const [sessionId, session] of this.sessions) {
      for (const slot of this._slots(session)) {
        for (const [agent, a] of Object.entries(slot.agents)) {
          const proc = a && a.proc;
          if (!a || a.killed || !a.alive || !proc || !proc.pid || proc.exitCode != null) continue;
          out.push({ sessionId, agent, taskId: slot.owner || null, pid: proc.pid, runtime: a.runtime || 'claude', spawnedAt: a.spawnedAt || null, extra: slot !== session.main });
        }
      }
    }
    return out;
  }

  hasSession(sessionId) {
    return this.sessions.has(sessionId);
  }

  async createSession(sessionId, projectPath) {
    if (this.sessions.has(sessionId)) return;
    const providerId = this.getProvider();
    if (API_KEY_RUNTIMES[providerId]) {
      if (!this.getApiKeyConfig(providerId)) {
        const e = new Error('No API key is saved for this provider. Add one in the provider panel.');
        e.code = 'CLI_NOT_FOUND';
        throw e;
      }
    } else {
      const codex = providerId === 'codex';
      const cli = codex
        ? await require('./providers/codex').detect(this.codexBin).then((status) => ({ ok: status.installed, version: status.version }))
        : await checkCli(this.claudeBin);
      if (!cli.ok) {
        const e = new Error(codex ? CODEX_INSTALL_HELP : INSTALL_HELP);
        e.code = 'CLI_NOT_FOUND';
        throw e;
      }
    }
    // Agent processes are spawned lazily on their first message (see sendToAgent): an agent that is
    // never used costs nothing, instead of paying a full CLI startup context per agent per session.
    this._newSession(sessionId, projectPath);
  }

  _newSession(sessionId, projectPath) {
    // `main` is the default slot (first task, and every call without a taskId): it keeps its agents - and
    // their context - between tasks. Further concurrent tasks get an independent, short-lived slot in `extra`.
    this.sessions.set(sessionId, { projectPath, main: this._makeSlot(null), extra: new Map() });
  }

  _makeSlot(owner) {
    // `seeds`: agent -> compressed-context summary, injected into that agent's first message after a respawn.
    return { owner, agents: {}, chains: {}, busy: new Set(), aborted: new Set(), seeds: {} };
  }

  /** The slot a task runs in: default slot for the first task (or no taskId), a lazily created one otherwise. */
  _slot(session, taskId, create = true) {
    if (taskId == null) return session.main;
    if (session.main.owner === taskId) return session.main;
    if (session.main.owner == null) { session.main.owner = taskId; return session.main; }
    let slot = session.extra.get(taskId);
    if (!slot && create) { slot = this._makeSlot(taskId); session.extra.set(taskId, slot); }
    return slot || null;
  }

  _slots(session) {
    return [session.main, ...session.extra.values()];
  }

  /**
   * A task is over. The default slot is handed back (agents stay alive with their context); an extra
   * slot is torn down: its agent processes are killed.
   */
  releaseTask(sessionId, taskId) {
    const session = this.sessions.get(sessionId);
    if (!session || taskId == null) return;
    if (this.fileChanges) this.fileChanges.clearTask(sessionId, taskId);
    if (this.commandRuns) this.commandRuns.clearTask(sessionId, taskId);
    if (session.main.owner === taskId) {
      session.main.owner = null;
      session.main.aborted.clear();
      return;
    }
    const slot = session.extra.get(taskId);
    if (!slot) return;
    for (const a of Object.values(slot.agents)) { a.killed = true; killTree(a.proc); }
    session.extra.delete(taskId);
  }

  /**
   * A generated --mcp-config with only the user's stdio MCP servers that are known to work (VPS/SSH ones), so an
   * agent does not also start a dead server or claude.ai connectors it never uses. Cached per manager.
   */
  _serversConfigFile() {
    if (this._serversFile !== undefined) return this._serversFile;
    this._serversFile = null;
    try {
      const all = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers || {};
      const exclude = String(process.env.DAMON_MCP_EXCLUDE || '').split(',').map((x) => x.trim()).filter(Boolean);
      const privateNames = this._privateServerNames();
      const picked = {};
      for (const [n, cfg] of Object.entries(all)) {
        if (exclude.includes(n) || privateNames.has(n)) continue; // an approved remote install reaches only its granted agents
        if (this.knownGood.size && !this.knownGood.has(n)) continue; // never connected: skip (e.g. a dead server)
        picked[n] = cfg;
      }
      if (Object.keys(picked).length) {
        const f = path.join(os.tmpdir(), 'damonix-mcp-servers.json');
        fs.writeFileSync(f, JSON.stringify({ mcpServers: picked }));
        this._serversFile = f;
      }
    } catch { /* fall back to no extra servers */ }
    return this._serversFile;
  }

  /** --mcp-config file with the Playwright MCP server (see playwrightServer). Cached per manager; null on any error. */
  _playwrightConfigFile() {
    if (this._playwrightFile !== undefined) return this._playwrightFile;
    this._playwrightFile = null;
    try {
      const f = path.join(os.tmpdir(), 'damonix-mcp-playwright.json');
      fs.writeFileSync(f, JSON.stringify({ mcpServers: { [PLAYWRIGHT_MCP_KEY]: playwrightServer() } }));
      this._playwrightFile = f;
    } catch { /* the agent runs without Playwright */ }
    return this._playwrightFile;
  }

  _spawn(name, cwd, sessionId, slot = null, isMain = false, modelOverride, providerId = this.getProvider()) {
    const taskIdNow = () => (slot ? slot.owner : null); // the default slot's owner changes between tasks
    const profile = { ...this._profileFor(sessionId, name) };
    const chosen = modelOverride || this._chosenModel(sessionId, name, providerId);
    const model = modelOverride || this.effectiveModel(sessionId, name);
    if (chosen) profile.modelOverride = chosen;
    if (providerId !== 'codex' && model) profile.model = model;
    const chosenEffort = this.effectiveEffort(sessionId, name);
    if (chosenEffort) profile.effort = chosenEffort;
    profile.chrome = this.effectiveChrome(sessionId, name); // resolves 'on-demand' to a boolean
    profile.figma = this.effectiveFigma(sessionId, name); // same for Figma
    const rt = providerId === 'codex' ? codexRuntime : API_KEY_RUNTIMES[providerId] || claudeRuntime; // fixed for this agent's lifetime
    profile.artifacts = rt === claudeRuntime && this.effectiveArtifacts(sessionId, name); // Claude Code CLI only (claude.ai login)
    const useMcp = rt.persistent && claudeRuntime.needsMcpWait(profile);
    const state = { name, cwd, taskIdNow, runtime: rt.id, providerId, proc: null, buffer: '', stderr: '', chars: 0, ctxTokens: 0, primed: false, alive: true, killed: false, pending: null, queue: Promise.resolve(), lastStatusAt: 0, needsMcp: useMcp, wantsChrome: rt.persistent && !!profile.chrome, wantsPlaywright: rt.persistent && !!profile.playwrightMcp, wantsFigma: rt.persistent && profile.figma === true, wantsArtifacts: profile.artifacts === true, spawnedAt: Date.now(), ctl: new Map(), profile, sysPrompt: this._promptFor(sessionId, name, providerId) };
    state.spec = { model, effort: this.effectiveEffort(sessionId, name), chrome: profile.chrome, figma: profile.figma, artifacts: profile.artifacts }; // what this process runs with (compared in _deliver)
    if (isMain) {
      state.forgetResume = () => this._forgetResume(sessionId, name); // called when this context is dropped on purpose
      // A compression summary is saved next to the resume ids until a new conversation holds it: an app restart between
      // "compressed" and the next message must not lose the context (the old resume id is already forgotten then).
      state.persistSeed = (text) => { try { this.persistResumeId?.(sessionId, seedKey(name), text); } catch { /* best effort */ } };
      state.seedSaved = () => {
        if (!state.seedPending) return;
        state.seedPending = false;
        try { this.forgetResumeId?.(sessionId, seedKey(name)); } catch { /* best effort */ }
      };
    }

    const fail = (msg) => {
      state.alive = false;
      if (state.pending) {
        const p = state.pending;
        state.pending = null;
        p.reject(new Error(msg));
      }
    };

    // Provider-neutral handling of normalised events (see providers/claude-runtime.js).
    const handle = (ev) => {
      if (!ev) return;
      if (ev.kind === 'init') {
        state.initSeen = true;
        for (const sv of ev.servers) if (sv.status === 'connected') this._markGood(sv.name);
        if (rt.persistent) console.log('[mcp] ' + name + ' (turn start): ' + (ev.servers.map((sv) => sv.name + ':' + sv.status).join(' ') || '(none)'));
        // Remember the CLI's own session id so a respawn (e.g. after the app restarts) can --resume
        // this exact conversation instead of starting empty. Only the main slot is long-lived enough to matter.
        if (isMain && !state.killed && ev.sessionId && this.persistResumeId) { // a late line must not re-save a dropped id
          try { this.persistResumeId(sessionId, name, ev.sessionId); } catch { /* best effort */ }
          state.seedSaved?.(); // the summary is now part of a conversation that can be resumed
        }
        return;
      }
      if (ev.kind === 'control') {
        const waiter = ev.requestId && state.ctl.get(ev.requestId);
        if (waiter) { state.ctl.delete(ev.requestId); waiter(ev.servers); }
        return;
      }
      if (ev.kind === 'trace') {
        if (!state.pending) return;
        const tid = taskIdNow();
        this._trackFileChanges(ev.obj, { sessionId, taskId: tid, agent: name, cwd, fileDiff: state.fileDiff, state });
        this._trackCommands(ev.obj, { sessionId, taskId: tid, agent: name, cancelScope: state.shellCommands ? 'command' : 'turn' }, state.pending.commandPrefix);
        if (ev.obj.type === 'assistant') {
          const ctx = contextTokensOf(ev.obj);
          if (ctx) {
            if (!state.firstCtx) state.firstCtx = ctx; // first call: system prompt + tools + first message (the floor)
            state.ctxTokens = ctx; // latest call = current real context size
          }
          if (name === 'blog') {
            // Phase steps are never throttled: each one becomes a row in the task status bar.
            for (const step of describeBlogSteps(ev.obj)) this.emit('status', { sessionId, taskId: tid, agent: name, message: `${step.kind}: ${step.text}`, step });
          }
          const now = Date.now();
          if (now - state.lastStatusAt >= STATUS_THROTTLE_MS) {
            const message = describeActivity(ev.obj);
            if (message) { state.lastStatusAt = now; this.emit('status', { sessionId, taskId: tid, agent: name, message }); }
          }
        }
        return;
      }
      if (ev.kind === 'result' && state.pending) {
        const p = state.pending;
        state.pending = null;
        this.commandRuns?.stopAgent(sessionId, taskIdNow(), name, p.commandPrefix);
        this._finishShellWatch(state, { sessionId, taskId: p.taskId || taskIdNow(), agent: name });
        const u = ev.usage;
        if (u) {
          console.log(`[usage] ${name} (${rt.id}): in=${u.input} cacheWrite=${u.cacheWrite} cacheRead=${u.cacheRead} out=${u.output} turns=${u.turns} $${u.costUsd.toFixed(4)}`);
          const costKind = u.costKind || (rt.id === 'codex' ? 'estimated' : 'actual');
          const costKnown = costKind === 'actual' && !u.unknownTurns;
          const turnCost = costKind === 'actual' ? turnCostOf(state, rt.id, u.costUsd) : 0;
          const estimatedCostUsd = u.estimatedCostUsd ?? (costKind === 'estimated' ? Number(u.costUsd) || 0 : 0);
          this.emit('usage', { sessionId, taskId: p.taskId, agent: name, ...u, costUsd: turnCost, estimatedCostUsd, costCumulative: false, costKnown, costKind, provider: providerId, model: rt.id === 'codex' ? state.observedModel || codexRuntime.mapProfile(profile, name).model : (state.spec && state.spec.model) || null, context: this._contextTokens(state), contextWindow: state.contextWindow }); // provider/model feed the credit meter
        }
        if (ev.isError) p.reject(Object.assign(new Error(ev.text || ev.errorText), { code: ev.stopCode }));
        else { state.chars += ev.text.length; p.resolve(ev.text); }
      }
    };
    // Split a stdout stream into JSON lines.
    const pump = (chunk, parse) => {
      state.buffer += chunk.toString('utf8');
      let i;
      while ((i = state.buffer.indexOf('\n')) >= 0) {
        const line = state.buffer.slice(0, i).trim();
        state.buffer = state.buffer.slice(i + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        parse(obj);
      }
    };

    if (API_KEY_RUNTIMES[providerId]) {
      // Direct API: no subprocess at all - one or more HTTP calls per turn, made in-process (see providers/*-runtime.js).
      state.shellCommands = new Map();
      const apiRt = API_KEY_RUNTIMES[providerId];
      const parser = apiRt.createParser();
      state.startTurn = (text) => {
        const cfg = this.getApiKeyConfig(providerId);
        if (!cfg || !cfg.key) { if (state.pending) { const p = state.pending; state.pending = null; p.reject(new Error('No API key is saved for this provider. Add one in the provider panel.')); } return; }
        const args = { profile, agent: name, projectPath: cwd, parser, text, systemPrompts: { ...SYSTEM_PROMPTS, [name]: state.sysPrompt }, onEvent: handle, shellCommands: state.shellCommands, guard: state.pending?.guard };
        if (providerId === 'google-genai') {
          args.apiKey = cfg.key;
        } else {
          const clientKey = `${providerId}::${cfg.key}::${cfg.baseURL || ''}`;
          let client = this._apiClients.get(clientKey);
          if (!client) {
            if (providerId === 'anthropic') {
              const Anthropic = require('@anthropic-ai/sdk');
              client = new Anthropic({ apiKey: cfg.key });
            } else {
              const OpenAI = require('openai');
              const preset = require('./providers/openai-presets').byId(cfg.preset);
              client = new OpenAI({ apiKey: cfg.key, baseURL: cfg.baseURL || (preset && preset.baseURL) || undefined });
            }
            this._apiClients.set(clientKey, client);
          }
          args.client = client;
        }
        apiRt.startTurn(args).catch((err) => { if (state.pending) { const p = state.pending; state.pending = null; p.reject(err); } });
      };
      return state;
    }

    if (!rt.persistent) {
      // Codex: one `codex exec --json` run per turn; the thread id carries the context between turns.
      const parser = codexRuntime.createParser(codexRuntime.mapProfile(profile, name).model);
      const resumeKey = `${name}::codex`;
      if (isMain) state.clearPersistedThread = () => {
        try { this.forgetResumeId?.(sessionId, resumeKey); } catch { /* best effort */ }
      };
      if (isMain && !slot?.seeds?.[name]) parser.state.threadId = this.getResumeId?.(sessionId, resumeKey) || null;
      let lastSnapshot = {};
      const refreshContext = () => {
        const meta = readCodexContext(parser.state.threadId);
        lastSnapshot = meta;
        if (meta.context) state.ctxTokens = meta.context;
        if (meta.window) state.contextWindow = meta.window;
        if (meta.model && meta.model !== state.observedModel) {
          state.observedModel = meta.model;
          this.emit('modelChoice', { sessionId, agent: name, model: meta.model });
        }
      };
      if (parser.state.threadId) refreshContext();
      state.primed = !!parser.state.threadId;
      state.startTurn = (text) => {
        const browser = profile.playwrightMcp || profile.chrome;
        let mcpKeys = {};
        try { mcpKeys = this.installedMcpEnv?.(name, sessionId) || {}; } catch { mcpKeys = {}; }
        const extraEnv = { ...(this.agentEnv?.(name) || {}), ...mcpKeys, ...protectEnv(), DAMONIX_CODEX_GUARD: '1' };
        const claudeServersFile = ['all', 'servers'].includes(profile.mcp) ? this._serversConfigFile() : null;
        const files = [
          ...(profile.mcp === 'all' ? findMcpConfigs(cwd) : []),
          claudeServersFile,
          this.installedMcpFile?.(name, sessionId),
          profile.emailMcp && this.emailMcpFile?.(),
          profile.umamiMcp && this.umamiMcpFile?.(),
          profile.mediaMcp && this.mediaMcpFile?.(cwd),
        ];
        const localToolsOnly = name === 'advisor' || profile.founder;
        const mcp = codexRuntime.mcpOptions(localToolsOnly ? [] : files, extraEnv, !localToolsOnly && browser ? playwrightServer() : null, claudeServersFile);
        const threadId = parser.state.threadId;
        const before = lastSnapshot;
        const images = chatImagePaths(this.attachmentsRoot, sessionId, text);
        const compact = this.autoCompressThreshold(name);
        const args = codexRuntime.buildArgs({ ...profile, codexCompactTokens: compact }, name, threadId, [...(state.safetyArgs || []), ...mcp.args, ...images.flatMap((file) => ['--image', file])]);
        const command = codexRuntime.commandFor(this.codexBin);
        state.fileDiff = canChangeFiles(profile) ? captureCodexFileDiff(cwd) : null;
        parser.state.fileDiff = !!state.fileDiff;
        const proc = spawn(command.bin, [...command.prefix, ...args], { cwd, env: mcp.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
        state.proc = proc;
        state.buffer = '';
        parser.state.lastError = '';
        let started = false;
        let stderr = '';
        let terminalEvent;
        const parse = (obj) => {
          if (state.proc !== proc || state.killed) return;
          if (obj.type === 'turn.completed' || obj.type === 'turn.failed') {
            terminalEvent = obj;
            return;
          }
          parser.feed(obj).forEach((ev) => {
            if (ev.kind === 'init') {
              started = true;
              if (isMain && parser.state.threadId) {
                try { this.persistResumeId?.(sessionId, resumeKey, parser.state.threadId); } catch { /* best effort */ }
              }
            }
            handle(ev);
          });
        };
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (c) => pump(c, parse));
        proc.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(-2000); state.stderr = stderr; });
        proc.on('error', (err) => { stderr = err.message; });
        proc.stdin.on('error', () => {}); // CLI may close stdin before reading it if startup fails.
        proc.on('close', (code) => {
          if (state.proc !== proc) return;
          if (state.killed) { state.fileDiff = null; return; }
          if (state.buffer.trim()) pump('\n', parse);
          state.proc = null;
          refreshContext();
          const resumeError = terminalEvent?.error?.message || parser.state.lastError || stderr.trim();
          if (state.pending && threadId && !started && codexRuntime.isMissingThread(resumeError)) {
            const pending = state.pending;
            state.pending = null;
            state.fileDiff = null;
            parser.state.threadId = null;
            state.primed = false;
            state.clearPersistedThread?.();
            return pending.reject(Object.assign(new Error(resumeError), { code: 'CODEX_THREAD_MISSING' }));
          }
          if (terminalEvent) {
            const sameThread = threadId && threadId === parser.state.threadId;
            const baseline = sameThread ? before.totalUsage : !threadId && terminalEvent.type === 'turn.failed' ? { input_tokens: 0, output_tokens: 0 } : null;
            const [result] = parser.feed(terminalEvent, baseline, lastSnapshot.totalUsage);
            if (lastSnapshot.compactedAt && lastSnapshot.compactedAt !== before.compactedAt) {
              this.emit('status', { sessionId, taskId: taskIdNow(), agent: name, contextCompacted: true,
                message: `Codex compressed the context for ${name}.` });
            }
            if (state.fileDiff && !result.isError) {
              // Some Codex tool surfaces perform edits without emitting a file_change item.
              // Verify files from the agent's existing CHANGES report against the same baseline.
              for (const [i, file] of parseChangedPaths(extractChanges(result.text)).entries()) {
                const id = `codex-reported:${proc.pid}:${i}`;
                handle(toolUse(id, 'Edit', { file_path: file, codexFileKind: 'reported' }));
                handle(toolResult(id, '', false));
              }
            }
            if (!result.isError && isMain && parser.state.threadId) {
              try { this.persistResumeId?.(sessionId, resumeKey, parser.state.threadId); } catch { /* best effort */ }
              state.seedSaved?.();
            }
            state.fileDiff = null;
            handle(result);
          } else if (state.pending) {
            state.fileDiff = null;
            const p = state.pending;
            state.pending = null;
            if (!started && !threadId) state.primed = false;
            const abrupt = code === 3221226505 || code === -1073741510;
            p.reject(new Error(abrupt
              ? `${name} was terminated unexpectedly by the system (not by Damon). It will restart automatically on the next message.`
              : `${name} (codex) exited (code ${code}). ${parser.state.lastError || stderr.trim()}`));
          }
        });
        if (browser) text = `[Browser tools] Use the damon_playwright MCP server for browser work. If its tools are deferred, search the tool catalog for Playwright and the tool name before concluding they are unavailable.\n\n${text}`;
        if (profile.figma) text = `[Figma tools] Look for Figma in the available Codex MCP tools. Search the tool catalog if the tools are deferred.\n\n${text}`;
        proc.stdin.end(codexRuntime.encodeInput(text));
      };
      return state;
    }

    // promptAsSystem agents (the router) carry their static prompt as the system prompt, which is cached across
    // processes; _turn then skips the usual prepend. No file -> old behaviour (prompt prepended to the first message).
    const promptFile = profile.promptAsSystem ? claudeRuntime.systemPromptFile(name, state.sysPrompt) : null;
    state.promptInSystem = !!promptFile;
    const resumeId = isMain && !slot?.seeds?.[name] && this.getResumeId ? this.getResumeId(sessionId, name) : null; // a seeded process starts from the summary only
    // User-approved installed MCP servers (installed-mcp.json) that THIS agent was granted; appended to mcpConfigs for every mcp mode.
    const installedMcp = this.installedMcpFile ? this.installedMcpFile(name, sessionId) : null;
    const args = claudeRuntime.buildArgs(profile, { systemPromptFile: () => promptFile, mcpConfigs: [...(profile.mcp === 'all' ? findMcpConfigs(cwd) : []), ...(installedMcp ? [installedMcp] : [])], serversFile: () => this._serversConfigFile(), figmaDeny: () => this._figmaDenyList(profile, cwd, grantedNames(installedMcp)), emailConfig: () => (this.emailMcpFile ? this.emailMcpFile() : null), playwrightConfig: () => this._playwrightConfigFile(), umamiConfig: () => (this.umamiMcpFile ? this.umamiMcpFile() : null), mediaConfig: () => (this.mediaMcpFile ? this.mediaMcpFile(cwd) : null), settingsFile: () => claudeRuntime.hygieneSettingsFile({ shellGuard: !!profile.shellGuard }), resumeId });
    // Per-agent extra env (e.g. the marketing email bridge URL/token); only the named agent gets it.
    let extraEnv = {};
    try { extraEnv = (this.agentEnv && this.agentEnv(name)) || {}; } catch { extraEnv = {}; }
    // Keys the user stored for this agent's installed MCP servers (referenced as ${...} in the installed-MCP config).
    try { extraEnv = { ...extraEnv, ...((this.installedMcpEnv && this.installedMcpEnv(name, sessionId)) || {}) }; } catch { /* no keys */ }
    // A resumed conversation already holds the agent prompt: do not prepend it again (that duplicated it after every app restart).
    state.primed = !!resumeId;
    const proc = spawn(this.claudeBin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: true, windowsHide: true, detached: process.platform !== 'win32', env: { ...claudeRuntime.HYGIENE_ENV, ...(profile.playwrightMcp ? { MCP_TIMEOUT: String(PLAYWRIGHT_MCP_TIMEOUT_MS) } : {}), ...process.env, ...extraEnv, CLAUDE_CODE_ARTIFACT: profile.artifacts ? '1' : '0', ...protectEnv() } });
    state.proc = proc;
    proc.stdout.on('data', (chunk) => pump(chunk, (obj) => handle(claudeRuntime.parseLine(obj))));
    proc.stderr.on('data', (d) => { state.stderr = (state.stderr + d.toString('utf8')).slice(-2000); });
    proc.on('error', (err) => fail(`${name} failed to start: ${err.message}`));
    // The CLI can close its stdin (crash/exit) while a turn is being written: without this listener the
    // EPIPE becomes an uncaughtException and takes the whole app down. Fail just this agent's turn instead;
    // the next message respawns it.
    proc.stdin.on('error', (err) => { if (!state.killed) fail(`${name} process closed its input (${err.code || err.message}). It will restart on the next message.`); });
    proc.on('exit', (code) => {
      // A --resume id the CLI no longer recognises (e.g. its own history was pruned) makes it exit immediately,
      // before any init line: drop the stale id so the next spawn attempt starts a fresh conversation instead of
      // repeating the same failure. Only an exit of its own counts: this app also stops processes before their first
      // message (MCP connect retry, cancel, app quit), and that says nothing about the id - forgetting it there
      // dropped the conversation after a restart while the chat still showed its messages.
      if (resumeId && !state.initSeen && !state.killed && this.forgetResumeId) { try { this.forgetResumeId(sessionId, name); } catch { /* best effort */ } }
      if (!state.killed) {
        // 0xC000013A (STATUS_CONTROL_C_EXIT): Windows force-terminated the process from outside this app
        // (e.g. antivirus, sleep/resume, Task Manager) - not a crash in the CLI itself. Say so plainly; a
        // fresh process will be spawned automatically on the next message to this agent.
        const abrupt = code === 3221226505 || code === -1073741510;
        fail(abrupt
          ? `${name} was terminated unexpectedly by the system (not by Damon). It will restart automatically on the next message.`
          : `${name} process exited (code ${code}). ${state.stderr.trim()}`);
      } else state.alive = false;
    });
    // MCP servers (SSH/VPS, Chrome, Figma) connect in the background after spawn; _waitForMcp holds the first
    // message until they are up (polling the free mcp_status request).
    return state;
  }

  /**
   * Live file changes of ANY agent (built-in or founder employee): Edit/Write tool_use blocks become 'fileChange'
   * events, confirmed by their tool_result. Files changed by a shell command (Bash/PowerShell) are found by the
   * turn's shell watch (shell-file-watch.js) after that command's tool_result.
   */
  _trackFileChanges(obj, { sessionId, taskId, agent, cwd, fileDiff, state }) {
    if (!taskId) return;
    if (!this.fileChanges) this.fileChanges = new FileChangeTracker((ev) => this.emit('fileChange', ev));
    const watch = state && state.shellWatch;
    try {
      if (obj.type === 'assistant' && Array.isArray(obj.message && obj.message.content)) {
        for (const b of obj.message.content) {
          const ch = extractFileChange(b, cwd, fileDiff);
          if (ch) this.fileChanges.add({ sessionId, taskId, agent }, ch);
          else if (watch && b && b.type === 'tool_use' && SHELL_TOOLS.has(b.name) && b.id) state.shellIds.add(b.id);
        }
      } else if (obj.type === 'user') {
        const results = extractToolResults(obj);
        let ranShell = false;
        for (const r of results) {
          if (!watch) break;
          if (state.shellIds.delete(r.toolUseId)) { ranShell = true; continue; }
          const key = !r.isError && this.fileChanges.byTool.get(r.toolUseId);
          const rec = key && this.fileChanges.files.get(key);
          if (rec) watch.touch(rec.path); // already reported by the edit tool; keep the shell scan from repeating it
        }
        this.fileChanges.resolve(results, agent);
        if (ranShell) this._scanShellChanges(watch, { sessionId, taskId, agent });
      }
    } catch (err) { console.error('[fileChange]', err.message); }
  }

  /** Report the files a shell command changed (see shell-file-watch.js). Returns the scan promise. */
  _scanShellChanges(watch, { sessionId, taskId, agent }) {
    return watch.scan().then((list) => {
      for (const c of list) {
        const id = `shell:${randomUUID()}`;
        this.fileChanges.add({ sessionId, taskId, agent }, { ...c, toolUseId: id, tool: 'Shell' });
        this.fileChanges.resolve([{ toolUseId: id, isError: false, text: '' }], agent);
      }
    }).catch((err) => console.error('[fileChange shell]', err.message));
  }

  /** Turn start: snapshot the working tree for agents that can run shell commands (Claude Code / API runtimes). */
  _startShellWatch(a) {
    a.shellWatch = null;
    a.shellIds = new Set();
    if (a.runtime === 'codex' || !a.cwd) return; // Codex has its own file_change items + CHANGES fallback
    const tools = a.profile && a.profile.tools;
    if (tools != null && !tools.some((t) => SHELL_TOOLS.has(t))) return; // edit tools alone are tracked exactly
    try { a.shellWatch = createShellWatch(a.cwd); } catch { a.shellWatch = null; }
  }

  /** Turn end: one last scan (catches writes by sub-agents, MCP tools or background commands), then drop the snapshot. */
  _finishShellWatch(a, ctx) {
    const watch = a.shellWatch;
    a.shellWatch = null;
    if (!watch || !ctx.taskId) return;
    if (!this.fileChanges) this.fileChanges = new FileChangeTracker((ev) => this.emit('fileChange', ev));
    this._scanShellChanges(watch, ctx);
  }

  /** Live shell commands: Bash/PowerShell tool_use blocks of any agent become 'commandRun' events, completed by their tool_result. */
  _trackCommands(obj, { sessionId, taskId, agent, cancelScope }, prefix) {
    if (!taskId) return;
    if (!this.commandRuns) this.commandRuns = new CommandTracker((ev) => this.emit('commandRun', ev));
    try {
      if (obj.type === 'assistant' && Array.isArray(obj.message && obj.message.content)) {
        for (const b of obj.message.content) {
          const cmd = extractCommand(b);
          if (cmd) this.commandRuns.add({ sessionId, taskId, agent, cancelScope }, { ...cmd, toolUseId: prefix + cmd.toolUseId });
        }
      } else if (obj.type === 'user') {
        this.commandRuns.resolve(extractToolResults(obj).map((result) => ({ ...result, toolUseId: prefix + result.toolUseId })));
      }
    } catch (err) { console.error('[commandRun]', err.message); }
  }

  async cancelCommand(sessionId, taskId, id) {
    const rec = this.commandRuns?.get(sessionId, taskId, id);
    if (rec?.status !== 'running') return false;
    const session = this.sessions.get(sessionId);
    const state = session && this._slot(session, taskId, false)?.agents[rec.agent];
    const prefix = state?.pending?.commandPrefix;
    if (!prefix || !id.startsWith(prefix)) return false;
    if (state.shellCommands) {
      const cancel = state.shellCommands.get(id.slice(prefix.length));
      if (!cancel || !(await cancel())) return false;
      this.commandRuns.stop(rec, 'cancelled', 'Cancelled by the user.');
    } else {
      if (!state.proc || state.proc.exitCode != null || !this.abortAgent(sessionId, rec.agent, taskId)) return false;
      this.commandRuns.stopAgent(sessionId, taskId, rec.agent, prefix, rec);
    }
    return true;
  }

  /** Names of remote MCP servers installed through an approval (index.js sets privateMcpNames): only granted agents get them. */
  _privateServerNames() {
    try { return new Set(this.privateMcpNames ? this.privateMcpNames() : []); } catch { return new Set(); }
  }

  /**
   * An MCP server was installed / logged in / given a key for this agent: stop its idle process in the chat's default
   * slot so the next message respawns it with the new --mcp-config and env. Unlike resetAgent the conversation is kept
   * (the resume id stays), and a turn in flight finishes first (same chain step). Returns true when a process was there.
   */
  refreshAgentTools(sessionId, agentName) {
    const s = this.sessions.get(sessionId);
    const slot = s && s.main;
    if (!slot || !slot.agents[agentName]) return false;
    const prev = slot.chains[agentName] || Promise.resolve();
    const p = prev.then(() => {
      const a = slot.agents[agentName];
      if (a) { a.killed = true; a.alive = false; killTree(a.proc); delete slot.agents[agentName]; }
    });
    slot.chains[agentName] = p.catch(() => {});
    return true;
  }

  /** [{ sessionId, agent }] of every live default-slot agent process: for refreshAgentTools after an install. */
  mainAgents() {
    const out = [];
    for (const [sessionId, s] of this.sessions) for (const agent of Object.keys((s.main && s.main.agents) || {})) out.push({ sessionId, agent });
    return out;
  }

  /** Called after the user registered an MCP server from the app: trust it and rebuild the cached --mcp-config so new processes include it. */
  trustMcpServer(server) {
    this._markGood(server);
    this._serversFile = undefined;
  }

  _markGood(server) {
    if (this.knownGood.has(server)) return;
    this.knownGood.add(server);
    try { fs.writeFileSync(KNOWN_MCP_FILE, JSON.stringify([...this.knownGood])); } catch { /* best effort */ }
  }

  /** Send a message and resolve with the agent's full response text. Messages to one agent are serialised. */
  sendToAgent(sessionId, agentName, message, timeoutMs, taskId, modelOverride, providerOverride, guard, opts = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return Promise.reject(new Error('Session not started'));
    if (!this.registry.has(sessionId, agentName)) return Promise.reject(new Error(`Unknown agent: ${agentName}`));
    const activeProvider = providerOverride || this.getProvider();
    if (API_KEY_RUNTIMES[activeProvider] && API_KEY_RUNTIMES[activeProvider].UNSUPPORTED_AGENTS.includes(agentName)) {
      return Promise.reject(Object.assign(new Error(`${agentName} is not supported on this API key provider (needs the browser). Switch the provider to Claude Code to use it.`), { code: 'PROVIDER_UNSUPPORTED', agent: agentName }));
    }
    const slot = this._slot(session, taskId);
    const prev = slot.chains[agentName] || Promise.resolve();
    const run = () => {
      slot.busy.add(agentName);
      return this._deliver(session, slot, sessionId, agentName, message, timeoutMs, modelOverride, providerOverride, guard, opts || {}).finally(() => slot.busy.delete(agentName));
    };
    const p = prev.then(run).catch((e) => { e.agent = agentName; throw e; });
    slot.chains[agentName] = p.catch(() => {});
    // Registered before the caller's own continuation, so a compression it starts is queued ahead of the
    // caller's next message to this agent.
    if (!guard) p.then(() => { this._maybeAutoCompress(sessionId, session, slot, agentName); }, () => {});
    return p;
  }

  /** Auto-compress threshold (tokens) for an agent; 0 = off. Per-agent env > global env > constructor option. */
  autoCompressThreshold(agentName) {
    const key = String(agentName).toUpperCase();
    const env = parseThreshold(process.env[`DAMON_AUTO_COMPRESS_TOKENS_${key}`]);
    if (env !== undefined) return env;
    const all = parseThreshold(process.env.DAMON_AUTO_COMPRESS_TOKENS);
    if (all !== undefined) return all;
    // Token saving: heavy agents (coding, testing, security) get a lower default (75k) to compress earlier,
    // unless the user explicitly configured a global threshold (settings.autoCompressTokens) - that wins.
    if (!this.autoCompressTokensExplicit && ['coding', 'testing', 'security'].includes(String(agentName))) return 75000;
    return this.autoCompressTokens;
  }

  /** Current context size of an agent process in tokens: the API's own figure when known, else chars/4. */
  _contextTokens(a) {
    if (!a) return 0;
    return a.ctxTokens > 0 ? a.ctxTokens : Math.round((a.chars || 0) / 4);
  }

  /**
   * Conversation tokens a summary could drop: real growth since the process's first API call (system prompt, tool
   * schemas and the first message are excluded, a fresh process pays for them anyway), at least the chars/4 estimate
   * of the text exchanged. For Codex the whole thread figure is used (no per-call figures).
   */
  _droppableTokens(a) {
    if (!a) return 0;
    if (a.runtime === 'codex') return this._contextTokens(a);
    const grown = a.ctxTokens > 0 && a.firstCtx > 0 ? a.ctxTokens - a.firstCtx : 0;
    return Math.max(grown, Math.round((a.chars || 0) / 4));
  }

  /**
   * Called after every successful turn. When the agent's context has crossed the threshold, queue a
   * compressContext for that agent: same safe chain step as the manual button (after the turn that just ended,
   * before later messages; a failed summary keeps the old process). Default slot only.
   * Hysteresis: a process that started from a summary records its size after its first turn as a baseline and
   * is only compressed again after growing AUTO_COMPRESS_MIN_GROWTH beyond it; a failed attempt is retried only
   * after the same growth. Returns the compression promise (or null when nothing was started).
   */
  _maybeAutoCompress(sessionId, session, slot, agentName) {
    try {
      if (slot !== session.main || this.sessions.get(sessionId) !== session) return null;
      const threshold = this.autoCompressThreshold(agentName);
      if (!threshold) return null;
      const a = slot.agents[agentName];
      if (!a || !a.alive || a.runtime === 'codex') return null; // native compaction preserves the thread
      const tokens = this._contextTokens(a);
      if (a.seeded && a.baseTokens == null) { a.baseTokens = tokens; return null; }
      if (tokens < threshold) return null;
      if (a.baseTokens != null && tokens < a.baseTokens + AUTO_COMPRESS_MIN_GROWTH) return null;
      if (a.autoRetryAt && tokens < a.autoRetryAt) return null;
      if (slot.compressing && slot.compressing.has(agentName)) return null;
      console.log(`[auto-compress] ${agentName}: ~${tokens} tokens >= ${threshold}, compressing`);
      this.emit('status', { sessionId, taskId: slot.owner, agent: agentName, message: AUTO_COMPRESS_STATUS });
      return this.compressContext(sessionId, { minChars: 0, agents: [agentName] }).then((results) => {
        const r = results[0] || { agent: agentName, status: 'skipped' };
        if (r.status !== 'compressed') a.autoRetryAt = this._contextTokens(a) + AUTO_COMPRESS_MIN_GROWTH;
        console.log(`[auto-compress] ${agentName}: ${r.status}${r.error ? ' (' + r.error + ')' : ''}`);
        this.emit('autoCompress', { sessionId, ...r, tokens, threshold });
        return r;
      }).catch((err) => { console.error('[auto-compress]', agentName, err.message); return null; });
    } catch (err) {
      console.error('[auto-compress]', agentName, err.message);
      return null;
    }
  }

  /** Ask a running agent process for its MCP server states. Free: no model call, no tokens. */
  _mcpStatus(a, timeoutMs = 5000) {
    return new Promise((resolve) => {
      if (!a.alive || !a.proc || a.runtime === 'codex') return resolve(null);
      const id = 'mcp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const timer = setTimeout(() => { a.ctl.delete(id); resolve(null); }, timeoutMs);
      a.ctl.set(id, (servers) => { clearTimeout(timer); resolve(servers); });
      try { a.proc.stdin.write(claudeRuntime.encodeMcpStatus(id)); } catch { clearTimeout(timer); a.ctl.delete(id); resolve(null); }
    });
  }

  /**
   * Hold the first message until the MCP servers this agent relies on are connected. They connect in the
   * background after spawn and, under load, take anywhere from ~20s to over a minute; a message sent earlier runs
   * without their tools (and later tool-list changes also invalidate the prompt cache). Polling is free.
   * "Relied on" = servers that have connected before (persisted), plus Chrome for Chrome agents and Playwright for
   * the testing agent. A server that has outright failed is not waited for.
   *
   * Playwright MCP ("damon_playwright") is covered by this same wait, no separate warm-up turn is needed: the profile
   * flag makes needsMcp true (claudeRuntime.needsMcpWait) and the server is always "relied on", so the first message is
   * held while it is pending, even on a machine where it has never connected. Its only special case is the slow npx
   * cold start: the wait window is stretched to PLAYWRIGHT_MCP_TIMEOUT_MS (the same value the CLI gets as MCP_TIMEOUT).
   * If it still fails, _deliver restarts the agent twice (npm keeps what it already downloaded) and then runs degraded.
   */
  async _waitForMcp(a, sessionId, agentName, slot = null) {
    if (!a.needsMcp || a.mcpReady) return [];
    const deadline = a.spawnedAt + (a.wantsPlaywright ? Math.max(MCP_WAIT_MAX_MS, PLAYWRIGHT_MCP_TIMEOUT_MS + 5000) : MCP_WAIT_MAX_MS);
    let announced = false;
    let last = '';
    for (;;) {
      const servers = await this._mcpStatus(a);
      if (!a.alive) return [];
      if (servers) {
        for (const sv of servers) if (sv.status === 'connected') this._markGood(sv.name);
        const relied = (sv) => this.knownGood.has(sv.name) || (a.wantsChrome && sv.name === 'claude-in-chrome') || (a.wantsPlaywright && sv.name === PLAYWRIGHT_MCP_KEY) || (a.wantsFigma && /figma/i.test(sv.name)) || (a.wantsArtifacts && sv.name === ARTIFACTS_MCP_KEY);
        const waiting = servers.filter((sv) => sv.status === 'pending' && (relied(sv) || this.knownGood.size === 0));
        last = servers.map((sv) => sv.name + ':' + sv.status).join(' ');
        const failed = servers.filter((sv) => sv.status === 'failed' && relied(sv));
        if (failed.length) { a.mcpReady = true; return failed.map((sv) => sv.name); } // will not recover in this process
        if (servers.length && !waiting.length) break; // everything we rely on is connected
      }
      if (Date.now() >= deadline) { console.warn('[mcp] ' + agentName + ': gave up waiting, continuing degraded - ' + last); break; }
      if (!announced) { announced = true; this.emit('status', { sessionId, taskId: slot ? slot.owner : null, agent: agentName, message: 'در حال اتصال سرورهای MCP…' }); }
      await new Promise((r) => setTimeout(r, 2000));
    }
    a.mcpReady = true;
    console.log('[mcp] ' + agentName + ' ready after ' + Math.round((Date.now() - a.spawnedAt) / 1000) + 's: ' + last);
    return [];
  }

  /**
   * Prepend the agent's own skills note (agent-skills.js: name + description + SKILL.md path of each skill the user
   * installed for this employee). Sent once per process and again only when the list changed, so installing or removing
   * a skill takes effect on the agent's next message without a respawn. `agentSkillsNote(agent, profile, projectPath)` is set by the
   * main process; without it (tests, no skills) the message is returned untouched.
   */
  _withSkills(a, agentName, message, projectPath, sessionId) {
    if (typeof this.agentSkillsNote !== 'function') return message;
    let note = '';
    try { note = this.agentSkillsNote(agentName, a.profile, projectPath, sessionId) || ''; } catch { note = ''; }
    const first = a.skillsNote === undefined;
    if (note === (a.skillsNote || '')) { a.skillsNote = note; return message; }
    a.skillsNote = note;
    if (!note) return `[Your skills] All of your installed skills were removed. Ignore the earlier skills list.\n\n${message}`;
    return `${note}${first ? '' : '\n(This list replaces any earlier skills list.)'}\n\n${message}`;
  }

  /**
   * Founder mode: prepend the employee's long-term memory of this project (founder-store employeeMemoryNote). Same
   * change detection as the skills note: sent once per process and again only when the memory changed.
   */
  _withMemory(a, agentName, message, sessionId) {
    if (typeof this.agentMemoryNote !== 'function') return message;
    let note = '';
    try { note = this.agentMemoryNote(sessionId, agentName) || ''; } catch { note = ''; }
    if (note === (a.memoryNote || '')) { a.memoryNote = note; return message; }
    a.memoryNote = note;
    return note ? `${note}

${message}` : message;
  }

  /**
   * Put the project context note in front of a message, per process: whole the first time, then only the lines that
   * changed (noteDelta), "unchanged" when nothing did, and whole again every NOTE_FULL_EVERY deltas or when a delta would
   * not be much smaller. A fresh/compressed/resumed process has no `noteSent`, so it gets the whole note.
   */
  _withNote(a, message, note) {
    if (!note) return message;
    const prev = a.noteSent;
    a.noteSent = note;
    if (prev !== undefined && (a.noteDeltas || 0) < NOTE_FULL_EVERY) {
      const delta = prev === note ? NOTE_UNCHANGED : noteDelta(prev, note);
      if (delta) {
        a.noteDeltas = (a.noteDeltas || 0) + 1;
        return delta === NOTE_UNCHANGED ? `${delta}\n\n${message}` : `[${delta}]\n\n${message}`;
      }
    }
    a.noteDeltas = 0;
    return `[${note}]\n\n${message}`;
  }

  async _deliver(session, slot, sessionId, agentName, message, timeoutMs, modelOverride, providerOverride, guard, opts = {}) {
    for (let attempt = 0; ; attempt++) {
      guard?.();
      let a = slot.agents[agentName];
      const providerId = providerOverride || this.getProvider();
      if (a?.providerId && a.providerId !== providerId) {
        a.forgetResume?.();
        a.killed = true; a.alive = false; killTree(a.proc);
        delete slot.agents[agentName];
        a = null;
      }
      if (a?.runtime === 'codex' && attempt === 0) {
        a.profile.modelOverride = modelOverride || this._chosenModel(sessionId, agentName, providerId);
        a.profile.effort = this.effectiveEffort(sessionId, agentName);
        a.profile.chrome = this.effectiveChrome(sessionId, agentName);
        a.profile.figma = this.effectiveFigma(sessionId, agentName);
        a.spec = null; // exec resume accepts these per-turn options.
      }
      // aminDamon picked a different model/effort (or the task needs the browser) for this task: swap the process, carrying the context over as a summary.
      if (attempt === 0 && a && a.alive && a.spec) {
        const from = a.spec; // kept here: a failed switch clears a.spec
        const to = { model: modelOverride || this.effectiveModel(sessionId, agentName), effort: this.effectiveEffort(sessionId, agentName), chrome: this.effectiveChrome(sessionId, agentName), figma: this.effectiveFigma(sessionId, agentName), artifacts: a.runtime === 'claude' && this.effectiveArtifacts(sessionId, agentName) };
        const picked = from.model !== to.model || from.effort !== to.effort;
        if (picked || (from.chrome !== undefined && from.chrome !== to.chrome) || (from.figma !== undefined && from.figma !== to.figma) || (from.artifacts !== undefined && !!from.artifacts !== !!to.artifacts)) {
          let outcome = 'killed';
          if (guard) {
            a.forgetResume?.();
            a.killed = true; a.alive = false; killTree(a.proc);
            delete slot.agents[agentName];
          } else outcome = await this._retireForSpecChange(slot, agentName, a);
          if (picked) this._noteSpecSwap(sessionId, agentName, from, to, outcome);
          a = slot.agents[agentName];
        }
      }
      // A summary saved before an app restart (the in-memory seed is gone): continue from it, not from an empty context.
      if ((!a || !a.alive) && slot === session.main && !(slot.seeds && slot.seeds[agentName])) {
        let saved = null;
        try { saved = this.getResumeId?.(sessionId, seedKey(agentName)) || null; } catch { saved = null; }
        if (saved) slot.seeds[agentName] = saved;
      }
      // First use (lazy) or crashed: fresh process, fresh context.
      if (!a || !a.alive) a = slot.agents[agentName] = this._spawn(agentName, session.projectPath, sessionId, slot, slot === session.main, modelOverride, providerId);
      const failed = await this._waitForMcp(a, sessionId, agentName, slot);
      if (failed.length && attempt < 2) {
        console.warn('[mcp] ' + agentName + ': ' + failed.join(', ') + ' failed to connect - restarting this agent (' + (attempt + 1) + '/2)');
        this.emit('status', { sessionId, taskId: slot.owner, agent: agentName, message: 'اتصال سرور ناموفق بود؛ تلاش مجدد…' });
        a.killed = true; a.alive = false; killTree(a.proc);
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      if (!a.alive && attempt < 2) continue; // died while connecting
      if (slot.aborted.delete(agentName)) throw cancelError(agentName); // cancelled while connecting
      if (a.runtime === 'codex' && (a.profile.founder || a.profile.founderEmployee || agentName === 'advisor')) {
        a.safetyArgs = await codexRuntime.missionSafetyArgs(this.codexBin, session.projectPath, agentName === 'advisor' || a.profile.founder);
        if (a.killed || slot.aborted.delete(agentName)) throw cancelError(agentName);
      }
      message = this._withNote(a, message, opts.note);
      // A respawn after "compress context": hand the new process the summary of the old one's work.
      const seed = slot.seeds && slot.seeds[agentName];
      if (seed && !a.primed) {
        delete slot.seeds[agentName];
        message = seedBlock(seed) + message;
        a.seeded = true; // its size after this first turn is the baseline for auto-compression
        a.seedPending = true; // the saved copy is dropped once this conversation has an id (seedSaved)
      }
      guard?.();
      const turnMessage = this._withSkills(a, agentName, this._withMemory(a, agentName, message, sessionId), session.projectPath, sessionId);
      try {
        return await this._turn(a, agentName, turnMessage, timeoutMs, guard, slot.owner);
      } catch (error) {
        if (error.code !== 'CODEX_THREAD_MISSING' || !(a.profile.founder || a.profile.founderEmployee)) throw error;
        guard?.();
        return this._turn(a, agentName, `The previous Codex thread is unavailable. Use the mission reports and files to continue.\n\n${turnMessage}`, timeoutMs, guard, slot.owner);
      }
    }
  }

  /**
   * The wanted model/effort of a running agent changed. A process that never got a message is simply dropped; one with
   * context first writes a summary (same path as "compress context") and is replaced by a fresh process seeded with it.
   * If summarising fails the old process is kept and keeps running with its old setting.
   * Resolves with what happened: 'dropped' | 'summarised' | 'kept'.
   */
  async _retireForSpecChange(slot, name, a) {
    if (!a.primed || a.chars === 0) {
      a.forgetResume?.(); // it may have been spawned with --resume: the new spec must not reload that history
      a.killed = true; a.alive = false; killTree(a.proc);
      delete slot.agents[name];
      return 'dropped';
    }
    const r = await this._compressAgent(slot, name, 0);
    if (r.status !== 'compressed') {
      console.warn(`[model] ${name}: could not switch model/effort (${r.error || r.reason}); keeping the running process`);
      a.spec = null; // stop retrying the switch on every turn
      return 'kept';
    }
    return 'summarised';
  }

  /**
   * A running agent's model/effort differs from what is wanted now. Counted and emitted ('specSwap'; index.js appends it to
   * userData/model-swaps.jsonl) so the cost of switching can be compared over time. outcome: 'summarised' (summary turn +
   * cold process), 'dropped' (no message yet), 'killed' (guarded turn, no summary), 'kept' (summary failed, not switched).
   */
  _noteSpecSwap(sessionId, agent, from, to, outcome) {
    const pick = ({ model, effort }) => ({ model: model || null, effort: effort || null });
    const entry = { at: new Date().toISOString(), sessionId, agent, founder: this.isFounderSession(sessionId), from: pick(from), to: pick(to), outcome };
    this.specSwapCount += 1;
    const show = (s) => `${s.model || 'default'}/${s.effort || 'default'}`;
    console.log(`[spec-swap] #${this.specSwapCount} ${agent}: ${show(entry.from)} -> ${show(entry.to)} (${outcome})`);
    this.emit('specSwap', entry);
  }

  /**
   * Compress the context of the session's agents without losing the thread of the work.
   * Per agent (default slot only - extra slots are short-lived parallel tasks): the agent first writes a
   * structured summary of its own context, then its process is replaced by a fresh one that starts from that
   * summary. The whole thing is one step in the agent's message chain, so it runs strictly AFTER the turn that
   * is in flight (and anything queued before it) and BEFORE anything queued later: a safe boundary, never mid-turn.
   * An agent that fails to summarise keeps its old process and context untouched.
   * Resolves with one entry per agent that had a process: { agent, status: 'compressed'|'skipped'|'failed', before, after }
   * (token estimates, chars/4).
   */
  async compressContext(sessionId, { minChars = COMPRESS_MIN_CHARS, agents = this.registry.ids(sessionId) } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not started');
    const slot = session.main;
    const names = agents.filter((n) => slot.agents[n] && slot.agents[n].alive);
    return Promise.all(names.map((name) => {
      if (slot.compressing && slot.compressing.has(name)) return { agent: name, status: 'skipped', reason: 'already compressing', before: 0, after: 0 };
      (slot.compressing = slot.compressing || new Set()).add(name);
      const prev = slot.chains[name] || Promise.resolve();
      const run = () => {
        slot.busy.add(name);
        return this._compressAgent(slot, name, minChars).finally(() => { slot.busy.delete(name); slot.compressing.delete(name); });
      };
      const p = prev.then(run);
      slot.chains[name] = p.catch(() => {});
      return p;
    }));
  }

  async _compressAgent(slot, name, minChars) {
    const a = slot.agents[name];
    // Conversation part only (see _droppableTokens): tool output counts, the fixed system prompt/tools do not.
    const before = this._droppableTokens(a);
    if (!a || !a.alive) return { agent: name, status: 'skipped', reason: 'not running', before, after: before };
    if (before * 4 < minChars) return { agent: name, status: 'skipped', reason: 'small', before, after: before };
    let summary;
    try {
      summary = String(await this._turn(a, name, COMPRESS_PROMPT, COMPRESS_TIMEOUT_MS) || '').trim();
    } catch (err) {
      return { agent: name, status: 'failed', error: err.message, before, after: before };
    }
    // A summary that is empty/tiny would silently destroy the context: keep the old process instead.
    if (summary.length < COMPRESS_MIN_SUMMARY) return { agent: name, status: 'failed', error: 'summary too short', before, after: before };
    if (!a.alive || slot.agents[name] !== a) return { agent: name, status: 'failed', error: 'agent stopped meanwhile', before, after: before };
    summary = summary.slice(0, COMPRESS_MAX_SUMMARY);
    a.killed = true; a.alive = false; killTree(a.proc);
    delete slot.agents[name];
    slot.seeds[name] = summary;
    a.forgetResume?.(); // the next spawn starts from the seed summary, not --resume of the old history
    a.persistSeed?.(summary); // after forgetResume (which also drops a saved seed): survives an app restart
    const after = Math.round((summary.length + seedBlock('').length) / 4);
    return { agent: name, status: 'compressed', before, after };
  }

  /**
   * Cancel one agent's in-flight turn (user pressed cancel on that employee). The process is killed because a
   * stray late result would corrupt the next turn; it respawns fresh on its next message.
   * Returns true if the agent had a turn in flight.
   */
  abortAgent(sessionId, agentName, taskId) {
    const s = this.sessions.get(sessionId);
    const slot = s && this._slot(s, taskId, false);
    if (!slot || !slot.busy.has(agentName)) return false;
    const a = slot.agents[agentName];
    if (a && a.pending) {
      const p = a.pending;
      a.pending = null; a.alive = false; a.killed = true; killTree(a.proc);
      p.reject(cancelError(agentName));
    } else {
      slot.aborted.add(agentName); // still starting up: _deliver bails out before sending
    }
    return true;
  }

  _turn(a, agentName, message, timeoutMs, guard, taskId = a.taskIdNow?.()) {
    return new Promise((resolve, reject) => {
      let text = a.primed || a.promptInSystem ? message : `${a.sysPrompt !== undefined ? a.sysPrompt : SYSTEM_PROMPTS[agentName]}\n\n---\n\n${message}`;
      if (!a.primed && a.runtime === 'codex') text = `${codexRuntime.toolLimitNote(a.profile || getProfile(agentName))}${text}`;
      a.primed = true;
      a.chars += text.length;
      a.lastUsedAt = Date.now();
      let timer = null;
      const done = (fn) => (v) => { a.lastUsedAt = Date.now(); if (timer) clearTimeout(timer); fn(v); };
      a.pending = { resolve: done(resolve), reject: done(reject), guard, taskId, commandPrefix: `${randomUUID()}:` };
      this._startShellWatch(a);
      if (timeoutMs) {
        timer = setTimeout(() => {
          // A late result would corrupt the next turn, so drop this process; the next send respawns it.
          a.pending = null; a.alive = false; a.killed = true; killTree(a.proc);
          reject(new Error(`${agentName} did not respond within ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }
      if (a.runtime === 'codex' || API_KEY_RUNTIMES[a.runtime]) {
        try { a.startTurn(text); }
        catch (error) { a.pending = null; a.primed = false; done(reject)(error); }
      }
      else if (!a.proc || a.proc.stdin.destroyed || !a.proc.stdin.writable) {
        a.pending = null; a.alive = false; done(reject)(new Error(`${agentName} process is not running. It will restart on the next message.`));
      } else {
        try { a.proc.stdin.write(claudeRuntime.encodeInput(text)); }
        catch (error) { a.pending = null; a.alive = false; done(reject)(error); }
      }
    });
  }

  /** Context size in tokens and the window of a running main-slot agent process, or null (Autopilot advisor). */
  contextInfo(sessionId, agentName) {
    const a = this.sessions.get(sessionId)?.main.agents[agentName];
    return a && a.alive ? { tokens: this._contextTokens(a), window: a.contextWindow || CONTEXT_WINDOW_TOKENS } : null;
  }

  getContextEstimate(sessionId, agentName) {
    const main = this.sessions.get(sessionId)?.main; // the default slot carries the session's context
    const a = main?.agents[agentName];
    if (!a) {
      if (main?.reaped?.[agentName] !== undefined) return main.reaped[agentName];
      if (this.getProvider() !== 'codex') return 0;
      const meta = readCodexContext(this.getResumeId?.(sessionId, `${agentName}::codex`));
      return meta.context && meta.window ? Math.min(100, meta.context / meta.window * 100) : 0;
    }
    // Real context size (API figure; chars/4 only before the first reply). chars/4 alone missed tool output and the system prompt.
    return Math.min(100, this._contextTokens(a) / (a.contextWindow || CONTEXT_WINDOW_TOKENS) * 100);
  }

  getAllEstimates(sessionId) {
    const out = {};
    for (const n of this.registry.ids(sessionId)) out[n] = Math.round(this.getContextEstimate(sessionId, n));
    return out;
  }

  /**
   * Stop agent processes that sit idle, so that many opened chats do not pile up in RAM: everything unused for
   * `idleMs`, and beyond that the longest-unused ones above `maxIdle`. Only default slots with no task, and only
   * when the next message can --resume the conversation (or there is none yet). Codex and API-key agents keep no
   * process between turns. Returns the number of processes stopped.
   */
  reapIdle({ now = Date.now(), idleMs = IDLE_AGENT_MS, maxIdle = MAX_IDLE_AGENTS } = {}) {
    const idle = [];
    for (const [sessionId, s] of this.sessions) {
      const slot = s.main;
      if (slot.owner != null || slot.busy.size || slot.compressing?.size) continue;
      for (const [name, a] of Object.entries(slot.agents)) {
        if (!a.alive || a.pending || !a.proc || a.runtime !== 'claude') continue;
        if (a.primed && !this.getResumeId?.(sessionId, name)) continue;
        idle.push({ sessionId, slot, name, a, used: a.lastUsedAt || a.spawnedAt || 0 });
      }
    }
    idle.sort((x, y) => x.used - y.used);
    let excess = idle.length - maxIdle;
    let stopped = 0;
    for (const { sessionId, slot, name, a, used } of idle) {
      if (excess <= 0 && now - used < idleMs) break;
      (slot.reaped = slot.reaped || {})[name] = this.getContextEstimate(sessionId, name);
      a.killed = true; a.alive = false; killTree(a.proc);
      delete slot.agents[name];
      excess -= 1;
      stopped += 1;
    }
    return stopped;
  }

  killSession(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    for (const slot of this._slots(s)) for (const a of Object.values(slot.agents)) { a.killed = true; killTree(a.proc); }
    this.sessions.delete(sessionId);
  }

  /**
   * Stop one agent in every session/slot (user disabled it). The kill is a step in the agent's message chain, so a
   * turn that is running right now finishes first; messages queued after it are blocked by the orchestrator.
   */
  disableAgent(agentName) {
    for (const [sessionId, s] of this.sessions) {
      for (const slot of this._slots(s)) {
        const prev = slot.chains[agentName] || Promise.resolve();
        const p = prev.then(() => {
          const a = slot.agents[agentName];
          if (a) { a.killed = true; a.alive = false; killTree(a.proc); delete slot.agents[agentName]; }
          delete slot.seeds[agentName];
          if (slot === s.main) this._forgetResume(sessionId, agentName);
        });
        slot.chains[agentName] = p.catch(() => {});
      }
    }
  }

  /**
   * Drop one agent's process in this task's slot so its next message starts from an empty context (used for the
   * reviewer: each review is independent, so carrying earlier reviews along only costs tokens on every turn).
   * The kill is a step in the agent's message chain: a turn in flight finishes first, later messages respawn it.
   */
  resetAgent(sessionId, agentName, taskId) {
    const s = this.sessions.get(sessionId);
    const slot = s && this._slot(s, taskId, false);
    if (!slot) return false;
    const isMain = slot === s.main;
    const prev = slot.chains[agentName] || Promise.resolve();
    const p = prev.then(() => {
      const a = slot.agents[agentName];
      if (a) { a.killed = true; a.alive = false; killTree(a.proc); delete slot.agents[agentName]; }
      if (slot.seeds) delete slot.seeds[agentName];
      if (isMain) this._forgetResume(sessionId, agentName);
    });
    slot.chains[agentName] = p.catch(() => {});
    return true;
  }

  /**
   * A new user prompt routes to a long-lived agent (orchestrator: first route to `coding` in a prompt) whose context
   * still carries earlier tasks, which every API call of the new task would re-read. Above NEW_TASK_COMPRESS_TOKENS the
   * old context is summarised first: the same safe chain step as "compress context" (after any queued turn, before the
   * new task's message; a failed summary keeps the old process). Never a hard kill: a follow-up prompt usually needs
   * the previous task's decisions. Only the default slot, and only when it belongs to `taskId`: an extra slot starts
   * empty, and the default slot of another running task must not be touched. Skipped when automatic compression is off,
   * a turn/compression is already queued, or the conversation part is too small for a summary to pay off.
   * Returns true when a compression was queued.
   */
  maybeResetForNewTask(sessionId, agentName, taskId = null) {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    const slot = s.main;
    if (taskId != null && slot.owner !== taskId) return false;
    const a = slot.agents[agentName];
    if (!a || !a.alive || a.runtime === 'codex') return false; // Codex compacts its own thread
    if (slot.busy.has(agentName) || (slot.compressing && slot.compressing.has(agentName))) return false;
    if (!this.autoCompressThreshold(agentName)) return false; // the user turned automatic compression off
    const tokens = this._contextTokens(a);
    if (tokens <= NEW_TASK_COMPRESS_TOKENS) return false;
    if (this._droppableTokens(a) < AUTO_COMPRESS_MIN_GROWTH) return false; // mostly system prompt/tools: nothing to save
    if (a.autoRetryAt && tokens < a.autoRetryAt) return false; // a summary failed recently
    console.log(`[task] ${agentName}: context ${tokens} tokens > ${NEW_TASK_COMPRESS_TOKENS}, compressing for the new task`);
    this.compressContext(sessionId, { minChars: 0, agents: [agentName] }).then(([r] = []) => {
      if (r && r.status === 'failed') a.autoRetryAt = this._contextTokens(a) + AUTO_COMPRESS_MIN_GROWTH;
      console.log(`[task] ${agentName}: ${r ? r.status : 'skipped'}${r && r.error ? ' (' + r.error + ')' : ''}`);
    }).catch((err) => console.error('[task]', agentName, err.message));
    return true;
  }

  /**
   * A main-slot agent's context is being dropped on purpose (summarised, reset, disabled, model/provider switch):
   * forget the saved CLI conversation ids so the next spawn cannot --resume the old history. Extra slots never save
   * or use them. Not for app shutdown, cancel, timeout or crash: those continue the same conversation.
   */
  _forgetResume(sessionId, name) {
    delete this.sessions.get(sessionId)?.main.reaped?.[name];
    for (const key of [name, `${name}::codex`, seedKey(name)]) {
      try { this.forgetResumeId?.(sessionId, key); } catch { /* best effort */ }
    }
  }

  /** Kill every agent process; each one respawns fresh (empty context) on its next message. */
  clearContext(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    for (const slot of this._slots(s)) for (const a of Object.values(slot.agents)) { a.killed = true; killTree(a.proc); }
    for (const name of this.registry.ids(sessionId)) this._forgetResume(sessionId, name);
    s.main.agents = {};
    s.main.seeds = {};
    for (const slot of s.extra.values()) slot.agents = {};
  }

  stopAll() {
    for (const id of [...this.sessions.keys()]) this.killSession(id);
  }
}

module.exports = { AgentManager, turnCostOf, INSTALL_HELP, CODEX_INSTALL_HELP, PLAYWRIGHT_MCP_KEY, playwrightServer };
