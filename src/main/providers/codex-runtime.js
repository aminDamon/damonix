/**
 * Adapter for the Codex CLI's `exec --json` event stream.
 *
 * Unlike Claude there is no persistent process: every turn is one `codex exec --json` run. Context lives in a
 * Codex "thread"; the first turn starts it (thread.started carries its id) and later turns use `codex exec resume <id>`.
 * Events are normalised to the same shape as claude-runtime (file edits and commands become Claude-shaped tool_use /
 * tool_result traces so the changed-files / command trackers and status lines work unchanged).
 */
const { toolUse, toolResult, textTrace } = require('./trace-shapes');
const fs = require('fs');
const path = require('path');
const { queryCli } = require('./cli-query');
const { ELEVENLABS_MCP } = require('../../shared/constants');

const id = 'codex';
const persistent = false;

const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const { missionEffort } = require('./autopilot-policy');
const LEGACY_MODELS = new Set(['gpt-5-codex', 'gpt-5', 'gpt-5-mini', 'o4-mini']);

function modelFor(profile, agent) {
  const configured = (profile.modelOverride || process.env[`DAMON_CODEX_MODEL_${String(agent).toUpperCase()}`] || process.env.DAMON_CODEX_MODEL || '').trim();
  return configured && !LEGACY_MODELS.has(configured) ? configured : null;
}

// Use argv directly. The npm Windows shim delegates to this JavaScript entry point.
function commandFor(bin) {
  if (bin.endsWith('.js')) return { bin: 'node', prefix: [bin] };
  if (process.platform === 'win32') {
    const dirs = bin === 'codex'
      ? [...(process.env.PATH || '').split(path.delimiter), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin')]
      : [path.dirname(bin)];
    for (const dir of dirs.filter(Boolean)) {
      const exe = path.join(dir, bin === 'codex' ? 'codex.exe' : path.basename(bin));
      if (/\.exe$/i.test(exe) && fs.existsSync(exe)) return { bin: exe, prefix: [] };
      const entry = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if ((bin === 'codex' || /(?:^|[\\/])codex\.cmd$/i.test(bin)) && fs.existsSync(entry)) return { bin: 'node', prefix: [entry] };
    }
  }
  return { bin, prefix: [] };
}

function readAppServer(bin, method, params, timeoutMs, config = []) {
  const init = { id: 1, method: 'initialize', params: { clientInfo: { name: 'damonix', version: '1.0.0' } } };
  return queryCli(commandFor(bin), [...config, 'app-server'], init, (reply, send, finish) => {
    if (reply.id === 1) {
      if (reply.error) return finish(null);
      send({ method: 'initialized' });
      send({ id: 2, method, params });
    }
    if (reply.id === 2) finish(reply.result ?? null);
  }, timeoutMs);
}

async function listModels(bin) {
  const result = await readAppServer(bin, 'model/list', { limit: 100 }, 8000);
  return (Array.isArray(result?.data) ? result.data : [])
    .filter((model) => typeof model?.model === 'string' && !model.hidden && !LEGACY_MODELS.has(model.model))
    .map((model) => ({ id: model.model, label: model.displayName || model.model, isDefault: model.isDefault === true }));
}

function mcpOptions(files, extraEnv, browserServer, claudeServersFile) {
  const servers = {};
  for (const file of files.filter(Boolean)) {
    try {
      const config = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers;
      // The ElevenLabs card registers directly with Codex, which owns this server's OAuth settings.
      if (file === claudeServersFile && config?.[ELEVENLABS_MCP.name]?.url === ELEVENLABS_MCP.url) {
        delete config[ELEVENLABS_MCP.name];
      }
      Object.assign(servers, config);
    } catch { /* optional configuration */ }
  }
  if (browserServer) servers.damon_playwright = browserServer;
  const args = [];
  const env = { ...process.env, ...extraEnv };
  const quote = JSON.stringify;
  for (const [name, server] of Object.entries(servers)) {
    if (!/^[\w-]+$/.test(name) || !server || server.disabled || server.enabled === false) continue;
    const fields = [];
    if (typeof server.url === 'string') {
      fields.push(`url=${quote(server.url)}`);
      const headers = Object.entries(server.headers || {}).map(([key, value], i) => {
        const variable = `DAMON_MCP_HEADER_${name.replace(/-/g, '_')}_${i}`;
        env[variable] = expandEnv(value, env);
        return `${quote(key)}=${quote(variable)}`;
      });
      if (headers.length) fields.push(`env_http_headers={${headers.join(',')}}`);
    } else if (typeof server.command === 'string') {
      fields.push(`command=${quote(server.command)}`, `args=${quote(server.args || [])}`);
      if (server.cwd) fields.push(`cwd=${quote(server.cwd)}`);
      // Credentials stay in the child environment, off the CLI command line.
      const entries = Object.entries(server.env || {});
      for (const [key, value] of entries) env[key] = expandEnv(value, { ...process.env, ...extraEnv });
      if (entries.length) fields.push(`env_vars=${quote(entries.map(([key]) => key))}`);
    } else continue;
    if (name === 'damon_playwright' && browserServer) {
      fields.push('startup_timeout_sec=120', 'required=true');
      fields.push('tools={browser_navigate={approval_mode="approve"},browser_snapshot={approval_mode="approve"},browser_take_screenshot={approval_mode="approve"}}');
    }
    args.push('-c', `mcp_servers.${name}={${fields.join(',')}}`);
  }
  return { args, env };
}

function expandEnv(value, env) {
  return String(value).replace(/\$\{(\w+)\}/g, (_, name) => env[name] || '');
}

/** $ per 1M tokens. Codex CLI reports no cost, so we estimate it from usage and the model's list price. */
const CODEX_PRICE = {
  'gpt-5-codex': { input: 3.0, output: 15.0 },
  'gpt-5': { input: 2.5, output: 10.0 },
  'gpt-5-mini': { input: 0.3, output: 1.2 },
};
const CODEX_DEFAULT_PRICE = { input: 2.5, output: 10.0 };

/** Sandbox for an agent profile: read-only unless it can write files (tools null = everything). */
function sandboxFor(profile, agent) {
  if (agent === 'advisor' || profile.founder) return 'read-only';
  if (profile.founderEmployee) return profile.tools?.some((t) => WRITE_TOOLS.includes(t)) ? 'workspace-write' : 'read-only';
  const env = process.env[`DAMON_CODEX_SANDBOX_${String(agent).toUpperCase()}`];
  if (['read-only', 'workspace-write', 'danger-full-access'].includes(env)) return env;
  if (!profile.tools) return 'workspace-write';
  return profile.tools.some((t) => WRITE_TOOLS.includes(t)) ? 'workspace-write' : 'read-only';
}

/**
 * Network inside a workspace-write sandbox. On by default, like a Claude Code agent: a writing agent must be able to
 * install packages, build, render (Remotion fetches fonts/Chromium), push. Read-only sandboxes never get it.
 * DAMON_CODEX_NETWORK_<AGENT>=1|0 overrides.
 */
function needsNetwork(agent) {
  const env = process.env[`DAMON_CODEX_NETWORK_${String(agent).toUpperCase()}`];
  if (env === '1') return true;
  if (env === '0') return false;
  return true;
}

/**
 * Founder director on Codex: his own sandbox is read-only (he manages, employees execute), and Codex tells the model
 * so in its permissions block. Without this note he took that as "the whole session is read-only", told writing
 * employees to hand back patches as text and asked the user to "open a write session".
 */
const DIRECTOR_NOTE = '[Your sandbox] Only YOUR OWN process is read-only, because you are the manager and never edit files yourself. '
  + 'This is NOT a read-only session: every employee with Write/Edit/Bash runs in its own process with write access to the project '
  + 'and can run commands (builds, tests, installs, renders, git). Never describe the session, turn, task or project as read-only, '
  + 'never tell an employee to return a patch/diff as text instead of applying it, and never ask the user to open a session with '
  + 'write access. Route implementation to an employee with write tools and have it apply, run and verify the work.\n\n';

/**
 * Codex has no per-tool allowlist (only the sandbox), so a profile's tool limits are restated in the first message.
 * A prompt-level rule, not enforcement. '' when the profile has no limits.
 */
function toolLimitNote(profile) {
  if (!profile || !Array.isArray(profile.tools)) return '';
  if (profile.founder) return DIRECTOR_NOTE + '[Processes] Never stop the app, its dev server or another agent. Stop only a PID you started.\n\n';
  if (!profile.tools.length) return '[Tool limits] Do not run commands or edit files; answer from the given text only.\n\n';
  // Codex reads files through the shell, so shell is never banned outright, only restricted to read-only use.
  const canWrite = profile.tools.some((t) => WRITE_TOOLS.includes(t));
  const canShell = profile.tools.includes('Bash');
  const rules = [];
  if (!canShell) rules.push('use the shell only for read-only inspection (cat, grep, ls, git diff/log); never run builds, installs, network or state-changing commands');
  if (!canWrite) rules.push('do NOT create or modify files');
  // Founder employee with write access: Codex has no Edit tool and no hook, so the tool discipline is restated here.
  // apply_patch edits show up as file-change cards (file_change items) and keep UTF-8 text intact; shell writes do not.
  const edits = profile.founderEmployee && canWrite
    ? '[File edits] Change and create project files ONLY with apply_patch. Never write a project file from the shell (no "> file", '
      + 'tee, sed -i, heredocs, Set-Content/Out-File, python/node scripts that write files). Read a file in slices: rg -n to find the '
      + 'place, then sed -n \'a,bp\'; never cat a whole file.\n\n'
    : '';
  return `${rules.length ? `[Tool limits] You must ${rules.join(' and ')}.\n\n` : ''}${edits}`;
}

// Session-scoped approval of exactly the bundled guard. Never bypass trust for
// other hooks in the user's configuration or in the selected project.
let guardFile;
async function missionSafetyArgs(bin, cwd, readOnly) {
  if (!guardFile || !fs.existsSync(guardFile)) {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'damonix-guard-'));
    guardFile = path.join(dir, 'process-guard.js');
    fs.copyFileSync(path.join(__dirname, '..', 'process-guard-hook.js'), guardFile);
  }
  const command = `node "${guardFile.split(path.sep).join('/')}"`;
  const args = ['-c', 'features.hooks=true', '-c', `hooks.PreToolUse=[{matcher="^Bash$",hooks=[{type="command",command=${JSON.stringify(command)},timeout=12}]}]`];
  const result = await readAppServer(bin, 'hooks/list', { cwds: [cwd] }, 8000, args);
  const hook = result?.data?.[0]?.hooks?.find((h) => h.source === 'sessionFlags' && h.command === command && h.enabled);
  if (!hook?.key || !hook.currentHash) throw new Error('Codex could not load the Damonix process guard. Update the Codex CLI and retry.');
  args.push('-c', `hooks.state={${JSON.stringify(hook.key)}={trusted_hash=${JSON.stringify(hook.currentHash)}}}`);
  if (readOnly) {
    // MCP processes run outside the filesystem sandbox. Disable every configured
    // server and connector for the read-only agent, including project/user entries.
    const config = await readAppServer(bin, 'config/read', { cwd, includeLayers: false }, 8000);
    if (!config?.config) throw new Error('Could not inspect the read-only Codex tool configuration.');
    const servers = Object.keys(config.config.mcp_servers || {}).map((name) =>
      `${JSON.stringify(name)}={enabled=false}`);
    args.push('-c', `mcp_servers={${servers.join(',')}}`);
    args.push('-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.multi_agent=false', '-c', 'features.multi_agent_v2=false', '-c', 'features.browser_use=false', '-c', 'features.computer_use=false');
  }
  return args;
}

/** Map the shared agent profile to CLI options. */
function mapProfile(profile, agent) {
  return {
    model: modelFor(profile, agent),
    effort: missionEffort(id, profile.effort),
    sandbox: sandboxFor(profile, agent),
  };
}

/** Args for one turn. The prompt goes on stdin (trailing `-`). Sandbox/approval are config overrides so they also apply to `resume`. */
function buildArgs(profile, agent, threadId, mcpArgs = []) {
  const o = mapProfile(profile, agent);
  const args = ['exec'];
  if (threadId) args.push('resume', threadId);
  args.push('--json', '--skip-git-repo-check');
  if (o.model) args.push('-m', o.model);
  args.push('-c', `sandbox_mode=${o.sandbox}`, '-c', 'approval_policy=never');
  // Founder director: Codex's own developer-level "<permissions instructions> sandbox is read-only" outranks anything we put
  // in the user message, so he kept telling the user the whole chat (and every employee) was read-only. Drop that block
  // and state the real situation at the same developer level. His sandbox itself stays read-only.
  if (profile.founder) args.push('-c', 'include_permissions_instructions=false', '-c', `developer_instructions=${JSON.stringify(DIRECTOR_NOTE.trim())}`);
  // Codex reads AGENTS.md, not CLAUDE.md: fall back to CLAUDE.md for agents that preload project rules, and load
  // no project doc at all for the lean agents (project: false), matching Claude's `--setting-sources user`.
  if (profile.project === false) args.push('-c', 'project_doc_max_bytes=0');
  else args.push('-c', "project_doc_fallback_filenames=['CLAUDE.md']");
  // git push / gh need the network, which workspace-write blocks by default.
  if (needsNetwork(agent) && o.sandbox === 'workspace-write') args.push('-c', 'sandbox_workspace_write.network_access=true');
  if (o.effort) args.push('-c', `model_reasoning_effort=${o.effort}`);
  if (profile.codexCompactTokens > 0) args.push('-c', `model_auto_compact_token_limit=${profile.codexCompactTokens}`);
  args.push(...mcpArgs);
  args.push('-');
  return args;
}

const encodeInput = (text) => String(text);
const isMissingThread = (message) => /(?:session|thread|rollout)[^\n]*(?:not found|does not exist)|no (?:local )?(?:session|thread|rollout) found/i.test(message);

// Some CLI versions emit thread-lifetime totals on resume. Only subtract the pre-turn
// baseline when the rollout confirms that the CLI returned the same cumulative counters.
function turnCounts(reported, previous, current) {
  if (!previous || !current) return reported;
  const counts = {};
  for (const key of ['input_tokens', 'cached_input_tokens', 'output_tokens']) {
    const optional = key === 'cached_input_tokens';
    const before = previous[key] ?? (optional ? 0 : undefined);
    const after = current[key] ?? (optional ? 0 : undefined);
    if (!Number.isFinite(before) || !Number.isFinite(after) || after < before ||
        after !== (reported[key] ?? (optional ? 0 : undefined))) return reported;
    counts[key] = after - before;
  }
  const writes = 'cache_write_input_tokens';
  if (Number.isFinite(reported[writes]) && current[writes] === reported[writes]) {
    counts[writes] = Math.max(0, current[writes] - (previous[writes] || 0));
  }
  return counts;
}

/** Stateful per-agent parser. feed(obj) -> normalised events. Tracks the thread id and the last agent message of the turn. */
function createParser(modelId) {
  const st = { threadId: null, lastText: '', lastError: '', started: new Set(), modelId: modelId || null };
  function feed(obj, previousTotal, currentTotal) {
    if (!obj || typeof obj !== 'object') return [];
    switch (obj.type) {
      case 'thread.started':
        if (obj.thread_id) st.threadId = obj.thread_id;
        return [{ kind: 'init', servers: [] }];
      case 'turn.started': st.lastText = ''; st.lastError = ''; st.started.clear(); return [];
      case 'error': st.lastError = String(obj.message || 'error'); return [];
      case 'turn.failed': {
        const reported = obj.usage || (previousTotal && currentTotal);
        const failedUsage = reported ? turnCounts(reported, previousTotal, currentTotal) : null;
        const msg = (obj.error && obj.error.message) || st.lastError || 'Codex turn failed';
        return [{ kind: 'result', text: msg, isError: true, errorText: msg, usage: failedUsage ? feed({ type: 'turn.completed', usage: failedUsage })[0].usage : { input: 0, output: 0, turns: 1, costUsd: 0, costKind: 'unknown', unknownTurns: 1 } }];
      }
      case 'turn.completed': {
        const u = turnCounts(obj.usage || {}, previousTotal, currentTotal);
        const cached = u.cached_input_tokens || 0;
        const uncached = Math.max(0, (u.input_tokens || 0) - cached);
        const cacheWrite = Math.min(uncached, Math.max(0, u.cache_write_input_tokens || 0));
        const input = uncached - cacheWrite;
        const output = u.output_tokens || 0;
        const price = CODEX_PRICE[st.modelId] || CODEX_DEFAULT_PRICE;
        const costUsd = (uncached * price.input + output * price.output) / 1_000_000;
        return [{
          kind: 'result', text: st.lastText, isError: false, errorText: '',
          // OpenAI usage counts cached tokens inside input_tokens; split them like Claude's fields.
          // Codex CLI reports no real cost, so costUsd here is estimated from CODEX_PRICE.
          usage: { input, cacheWrite, cacheRead: cached, output, turns: 1, costUsd,
            ...(!Number.isFinite(u.input_tokens) || !Number.isFinite(u.output_tokens) ? { costKind: 'estimated', unknownTurns: 1 } : {}) },
        }];
      }
      case 'item.started': case 'item.updated': case 'item.completed': return item(obj.type === 'item.completed', obj.item || {});
      default: return [];
    }
  }
  function item(done, it) {
    const out = [];
    switch (it.type) {
      case 'agent_message':
        if (done && typeof it.text === 'string') { st.lastText = it.text; out.push(textTrace('text', it.text)); }
        break;
      case 'reasoning':
        if (done) out.push(textTrace('thinking', it.text || ''));
        break;
      case 'command_execution':
        if (!st.started.has(it.id)) { st.started.add(it.id); out.push(toolUse(it.id, 'Bash', { command: it.command || '' })); }
        if (done) {
          st.started.delete(it.id);
          out.push(toolResult(it.id, it.aggregated_output, it.status === 'failed' || (typeof it.exit_code === 'number' && it.exit_code !== 0)));
        }
        break;
      case 'file_change':
        // The CLI reports paths and kinds. Damonix computes line changes from the pre-turn workspace.
        if (done) {
          (it.changes || []).forEach((c, i) => {
            if (!c || !c.path || (c.kind === 'delete' && !st.fileDiff)) return;
            const tid = `${it.id}:${i}`;
            const kind = c.kind === 'add' ? 'create' : c.kind === 'delete' ? 'delete' : 'modify';
            out.push(toolUse(tid, kind === 'create' ? 'Write' : 'Edit', { file_path: c.path, codexFileKind: kind }));
            out.push(toolResult(tid, '', it.status === 'failed'));
          });
        }
        break;
      case 'web_search':
        if (done) {
          out.push(toolUse(it.id, 'WebSearch', { query: it.query || '' }));
          out.push(toolResult(it.id, '', it.status === 'failed'));
        }
        break;
      case 'mcp_tool_call':
        if (!st.started.has(it.id)) {
          st.started.add(it.id);
          out.push(toolUse(it.id, `mcp__${it.server}__${it.tool}`, it.arguments || {}));
        }
        if (done) {
          st.started.delete(it.id);
          out.push(toolResult(it.id, JSON.stringify(it.result || it.error || ''), it.status === 'failed' || !!it.error));
        }
        break;
      default: break;
    }
    return out;
  }
  return { feed, state: st };
}

module.exports = { id, persistent, missionSafetyArgs, modelFor, commandFor, readAppServer, listModels, mcpOptions, mapProfile, sandboxFor, needsNetwork, toolLimitNote, buildArgs, encodeInput, isMissingThread, createParser, CODEX_PRICE, CODEX_DEFAULT_PRICE };
