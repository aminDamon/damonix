/**
 * Claude Code runtime: how an agent process is started and how its stream-json output is normalised.
 * One persistent process per agent; a turn ends with a {"type":"result"} line.
 *
 * Normalised events (shared with codex-runtime, consumed by AgentManager):
 *   { kind: 'init', servers, sessionId }           MCP server states at turn start + the CLI's own session id (for --resume)
 *   { kind: 'control', requestId, servers }        reply to an mcp_status request
 *   { kind: 'trace', obj }                         assistant/user line in Claude shape (tool_use / tool_result / text)
 *   { kind: 'result', text, isError, usage }       turn finished; usage = { input, cacheWrite, cacheRead, output, turns, costUsd }
 */
const id = 'claude';
const persistent = true;

const q = (s) => '"' + s + '"'; // agents are spawned with shell:true, so values with commas/paths are quoted

/** CLI args for one agent. `helpers`: { mcpConfigs: string[], serversFile: () => string|null } */
function buildArgs(profile, helpers = {}) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'];
  // Reattach to a conversation the CLI already has on disk (e.g. the app was closed and reopened):
  // the agent picks up where it left off instead of starting with an empty context.
  if (helpers.resumeId) args.push('--resume', q(helpers.resumeId));
  if (profile.model) args.push('--model', profile.model);
  if (profile.effort) args.push('--effort', profile.effort);
  // Claude artifacts on (Founder employee, resolved to a boolean by AgentManager; CLAUDE_CODE_ARTIFACT=1 is set in its env):
  // the CLI only adds the claude-artifacts server when a --tools allowlist names "Artifact" and MCP is non-strict.
  const artifacts = profile.artifacts === true;
  // Tool schemas are re-sent on every turn: an allowlist (or deny-list) keeps them small.
  if (profile.tools) args.push('--tools', q([...profile.tools, ...(artifacts && !profile.tools.includes('Artifact') ? ['Artifact'] : [])].join(',')));
  // Figma / artifacts on (resolved to booleans by AgentManager; 'all' agents already see every connector): the process runs
  // NON-strict (the claude.ai Figma connector and claude-artifacts only load that way) and the connectors / user servers
  // it must not have are denied again. A denied server's tools are dropped from the model's tool list, so they cost no tokens.
  const figma = profile.figma === true && profile.mcp !== 'all';
  const nonStrict = figma || (artifacts && profile.mcp !== 'all');
  const deny = [...(!profile.tools && profile.disallow ? profile.disallow : []), ...(nonStrict && helpers.figmaDeny ? helpers.figmaDeny() : [])];
  if (deny.length) args.push('--disallowedTools', q(deny.join(',')));
  // The project's CLAUDE.md is re-read into every turn; agents that don't need project rules load user-level settings only.
  if (profile.project === false) args.push('--setting-sources', 'user');
  if (!profile.skills) args.push('--disable-slash-commands'); // drops the ~8k-token skills list
  // promptAsSystem: the agent's whole static prompt goes in as the system prompt, from a file (too long and too
  // multi-line for a shell argument). The system prompt is prompt-cached ACROSS processes, so a fresh process reads it
  // at the cache price instead of re-writing it inside its first user message.
  const spf = profile.promptAsSystem && helpers.systemPromptFile ? helpers.systemPromptFile() : null;
  if (spf) args.push('--system-prompt-file', q(spf));
  else if (profile.systemPrompt) args.push('--system-prompt', q(String(profile.systemPrompt).split('"').join(' ').split('\n').join(' ')));
  if (profile.mcp !== 'all' && !nonStrict) {
    args.push('--strict-mcp-config'); // only what is listed below (nothing for 'none')
    if (profile.mcp === 'servers') {
      const f = helpers.serversFile && helpers.serversFile();
      if (f) args.push('--mcp-config', q(f));
    }
  }
  // 'all' agents: every config file found for the project. Any mode: the user-approved installed servers
  // (installed-mcp.json, already filtered to this agent by AgentManager) ride in the same list.
  for (const f of helpers.mcpConfigs || []) args.push('--mcp-config', q(f));
  // Dedicated email MCP server (marketing only). The config holds no secret; the token is expanded from the process env.
  if (profile.emailMcp) {
    const f = helpers.emailConfig && helpers.emailConfig();
    if (f) args.push('--mcp-config', q(f));
  }
  // Playwright MCP (testing only): the user's own "playwright" server or the npx fallback, under a distinct key.
  if (profile.playwrightMcp) {
    const f = helpers.playwrightConfig && helpers.playwrightConfig();
    if (f) args.push('--mcp-config', q(f));
  }
  // Umami Analytics MCP server (seo + marketing). The config holds no secret; the token is expanded from the process env.
  // Skipped silently (no file) when Umami is not connected, so the agent still works, just without analytics tools.
  if (profile.umamiMcp) {
    const f = helpers.umamiConfig && helpers.umamiConfig();
    if (f) args.push('--mcp-config', q(f));
  }
  // Stock media + transcription MCP server (video). No secret in the config; skipped when no API key is saved.
  if (profile.mediaMcp) {
    const f = helpers.mediaConfig && helpers.mediaConfig();
    if (f) args.push('--mcp-config', q(f));
  }
  // Claude-in-Chrome is only attached with --chrome and alone costs ~12k tokens/turn.
  if (profile.chrome) args.push('--chrome');
  // Extra settings file (the Read guard hook, see hygieneSettingsFile); loaded on top of the setting sources.
  const s = helpers.settingsFile && helpers.settingsFile();
  if (s) args.push('--settings', q(s));
  return args;
}

/**
 * Technical enforcement of the TOKEN_HYGIENE prompt block (a prompt alone is only a request).
 * Tool output is paid again on every later turn of the same process, so cap it at the source:
 *   BASH_MAX_OUTPUT_LENGTH   chars of shell output kept per command (CLI default 30000)
 *   MAX_MCP_OUTPUT_TOKENS    tokens of one MCP tool result (CLI default 25000)
 * Returned as DEFAULTS: spread them BEFORE process.env so a value the user already set wins.
 */
const HYGIENE_ENV = { BASH_MAX_OUTPUT_LENGTH: '12000', MAX_MCP_OUTPUT_TOKENS: '10000' };

/**
 * Settings file with a PreToolUse hook that refuses a full Read of a large file (src/main/read-guard-hook.js).
 * The hook script is copied next to it in the temp dir so it also works from a packaged (asar) build; it runs with
 * plain `node` and fails open when node is missing. Returns null when disabled (DAMON_READ_GUARD=0) or on any error.
 */
/*
 * opts.shellGuard (Founder-mode employees that own Edit/Write, see AgentManager._profileFor): also attach the
 * shell-write guard (src/main/shell-write-guard-hook.js) on Bash/PowerShell, so project files are changed with
 * Edit/Write and read with Read instead of sed -i / heredocs / inline scripts / cat. DAMON_SHELL_GUARD=0 turns it off.
 */
const hygieneFiles = new Map(); // variant -> settings file path (null = could not be written)
const HOOKS = { read: ['read-guard-hook.js', 'damonix-read-guard.js'], shell: ['shell-write-guard-hook.js', 'damonix-shell-write-guard.js'], proc: ['process-guard-hook.js', 'damonix-process-guard.js'] };
function hygieneSettingsFile({ shellGuard = false } = {}) {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const read = process.env.DAMON_READ_GUARD !== '0';
  const shell = !!shellGuard && process.env.DAMON_SHELL_GUARD !== '0';
  // Every agent: never kill the app it runs in (taskkill /IM node.exe, the app's PIDs, its dev port). DAMON_PROCESS_GUARD=0 turns it off.
  const proc = process.env.DAMON_PROCESS_GUARD !== '0';
  if (!read && !shell && !proc) return null;
  const variant = `${read ? 'r' : ''}${shell ? 's' : ''}${proc ? 'p' : ''}`;
  const used = [read && HOOKS.read, shell && HOOKS.shell, proc && HOOKS.proc].filter(Boolean);
  const hookPath = (copy) => path.join(os.tmpdir(), copy);
  // Re-create the files when the temp dir was cleaned while the app runs (Storage Sense, cleaners): a cached path to a
  // deleted file makes the CLI exit with "Settings file not found".
  if (hygieneFiles.has(variant)) {
    const cached = hygieneFiles.get(variant);
    try {
      if (!cached || (fs.existsSync(cached) && used.every(([, copy]) => fs.existsSync(hookPath(copy))))) return cached;
    } catch { return null; }
  }
  hygieneFiles.set(variant, null);
  try {
    const entry = (matcher, [src, copy]) => {
      fs.writeFileSync(hookPath(copy), fs.readFileSync(path.join(__dirname, '..', src)));
      return { matcher, hooks: [{ type: 'command', command: `node "${hookPath(copy).split('\\').join('/')}"`, timeout: 10 }] };
    };
    const PreToolUse = [];
    if (read) PreToolUse.push(entry('Read', HOOKS.read));
    if (shell) PreToolUse.push(entry('Bash|PowerShell', HOOKS.shell));
    if (proc) PreToolUse.push(entry('Bash|PowerShell', HOOKS.proc));
    const f = path.join(os.tmpdir(), variant === 'r' ? 'damonix-hygiene-settings.json' : `damonix-hygiene-settings-${variant}.json`);
    fs.writeFileSync(f, JSON.stringify({ hooks: { PreToolUse } }));
    hygieneFiles.set(variant, f);
  } catch { /* no guard: the prompt rule still applies */ }
  return hygieneFiles.get(variant);
}

/**
 * Write an agent's static prompt to a temp file for --system-prompt-file (see promptAsSystem). The name carries a
 * content hash, so a prompt change never reuses a stale file. Returns null on any error (caller falls back to
 * prepending the prompt to the first user message).
 */
const promptFiles = new Map();
function systemPromptFile(name, text) {
  if (!text) return null;
  try {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const hash = require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 12);
    const f = path.join(os.tmpdir(), `damonix-prompt-${String(name).replace(/[^\w-]/g, '')}-${hash}.txt`);
    if (promptFiles.get(f) && fs.existsSync(f)) return f;
    fs.writeFileSync(f, text);
    promptFiles.set(f, true);
    return f;
  } catch { return null; }
}

const needsMcpWait = (profile) => profile.mcp !== 'none' || !!profile.chrome || !!profile.playwrightMcp || profile.figma === true || profile.artifacts === true;

/** stdin payload for one user message. */
const encodeInput = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
const encodeMcpStatus = (requestId) => JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'mcp_status' } }) + '\n';

/** One parsed stream-json object -> normalised event (or null to ignore). */
function parseLine(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.type === 'system' && obj.subtype === 'init') return { kind: 'init', servers: obj.mcp_servers || [], sessionId: obj.session_id || null };
  if (obj.type === 'control_response') {
    const r = obj.response || {};
    return { kind: 'control', requestId: r.request_id, servers: (r.response && r.response.mcpServers) || [] };
  }
  if (obj.type === 'result') {
    const u = obj.usage || {};
    return {
      kind: 'result',
      text: typeof obj.result === 'string' ? obj.result : '',
      isError: !!obj.is_error,
      errorText: obj.subtype || 'Claude returned an error',
      usage: {
        input: u.input_tokens || 0,
        cacheWrite: u.cache_creation_input_tokens || 0,
        cacheRead: u.cache_read_input_tokens || 0,
        output: u.output_tokens || 0,
        turns: obj.num_turns || 1,
        costUsd: Number(obj.total_cost_usd) || 0,
        ...(typeof obj.total_cost_usd === 'number' ? {} : { costKind: 'unknown', unknownTurns: 1 }),
      },
    };
  }
  if (obj.type === 'assistant' || obj.type === 'user') return { kind: 'trace', obj };
  return null;
}

module.exports = { id, persistent, buildArgs, needsMcpWait, encodeInput, encodeMcpStatus, parseLine, HYGIENE_ENV, hygieneSettingsFile, systemPromptFile };
