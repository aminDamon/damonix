/**
 * Direct Anthropic API runtime: calls the Messages API with a user-supplied key instead of shelling out
 * to the `claude` CLI. Unlike claude-runtime.js, 100% of tool EXECUTION happens in this process - the CLI
 * normally does that invisibly. See trace-shapes.js for the Claude-shaped trace events this module must
 * emit so agent-manager.js's existing file-change/command trackers and status line keep working unchanged.
 *
 * Toolset: Read/Glob/Grep/Write/Edit/Bash/PowerShell via api-key-tools.js (shared with openai-compatible
 * and google-genai runtimes), gated by each agent's profile.tools exactly as the CLI's --tools does.
 * No MCP, no Chrome yet - `chrome:true` agents are listed in UNSUPPORTED_AGENTS, mirroring codexRuntime's.
 *
 * Session model: non-persistent (`persistent:false`) - one or more HTTP calls per turn, no long-lived
 * subprocess. Unlike Codex there is no server-side thread to resume: the full message history is kept
 * in-process on the parser object and resent every call, with cache_control breakpoints (on the tools
 * block, the system prompt, and the last message of the previous turn) so repeated turns are mostly
 * served from Anthropic's prompt cache instead of being billed as fresh input every time.
 */
const { toolUse, toolResult, textTrace } = require('./trace-shapes');
const { requestAllowed } = require('./api-key-shared');
const { buildToolset } = require('./api-key-tools');
const { systemPromptFor, effortBudget } = require('./api-key-shared');

const id = 'anthropic';
const persistent = false;

// Agents needing Chrome (browser) have no equivalent here yet - same gate shape as codexRuntime.UNSUPPORTED_AGENTS.
const UNSUPPORTED_AGENTS = ['testing'];

const HYGIENE_ENV = { BASH_MAX_OUTPUT_LENGTH: '12000', MAX_MCP_OUTPUT_TOKENS: '10000' }; // kept for shape-parity; unused (no subprocess env here)
const needsMcpWait = () => false; // no background MCP connection to wait for yet (no MCP client in this runtime)

// $/MTok, input/output (Anthropic list prices) - Anthropic doesn't return price, so cost is computed client-side.
// `cr` = an explicit cache-read price where Anthropic lists one that is not 10% of input (Opus 5.5, Fable 5.2, Sonnet 5.5).
const PRICING = {
  'claude-haiku-4-5': { in: 1, out: 5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-sonnet-4-5': { in: 3, out: 15 },
  'claude-sonnet-5': { in: 2, out: 10 },
  'claude-sonnet-5-5': { in: 2, out: 10, cr: 0.1 },
  'claude-opus-4-1': { in: 15, out: 75 },
  'claude-opus-5': { in: 5, out: 25 },
  'claude-opus-5-5': { in: 4, out: 20, cr: 0.2 },
  'claude-fable-5-2': { in: 8, out: 40, cr: 0.2 },
};
// Prompt-cache reads default to 10% of the base input price (unless `cr` is listed); writes at 125% (5-min TTL).
const cost = (model, u) => {
  const p = PRICING[model] || { in: 3, out: 15 };
  const cr = typeof p.cr === 'number' ? p.cr : p.in * 0.1;
  return ((u.input * p.in) + (u.cacheWrite * p.in * 1.25) + (u.cacheRead * cr) + (u.output * p.out)) / 1e6;
};

/**
 * One parser/session object per (sessionId, agentName), created once by agent-manager and reused across
 * turns - carries the full message history (the thing a CLI's --resume would otherwise do on disk).
 */
function createParser() {
  return { messages: [], threadId: null };
}

/**
 * Run one turn: append the user message, loop Messages API calls (streaming) until a non-tool_use stop,
 * executing tool_use blocks locally in between. Emits normalised events via onEvent, matching the shape
 * claude-runtime.js/codex-runtime.js already produce.
 */
async function startTurn({ client, profile, agent, projectPath, parser, text, systemPrompts, onEvent, shellCommands, guard }) {
  onEvent({ kind: 'init', servers: [], sessionId: null });
  const { defs: tools, handlers } = buildToolset(profile, projectPath, shellCommands);
  const system = systemPromptFor(profile, agent, systemPrompts, projectPath);
  const model = profile.modelOverride || profile.model || 'claude-sonnet-5';
  const maxTokens = effortBudget(profile.effort);

  parser.messages.push({ role: 'user', content: [{ type: 'text', text }] });

  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, turns: 0, costUsd: 0, costKind: 'estimated', unknownTurns: 0 };
  let finalText = '';

  for (;;) {
    if (!requestAllowed(guard, usage, onEvent)) return;
    usage.turns++;
    // cache_control on the system prompt and on the last message of what was already sent before this call,
    // so a growing conversation is mostly served from cache instead of re-billed as fresh input every turn.
    const systemBlocks = system ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : undefined;
    const msgs = parser.messages.map((m, i) => {
      if (i !== parser.messages.length - 1 || !Array.isArray(m.content)) return m;
      const content = m.content.map((b, j) => (j === m.content.length - 1 ? { ...b, cache_control: { type: 'ephemeral' } } : b));
      return { ...m, content };
    });
    const toolsWithCache = tools.length ? tools.map((t, i) => (i === tools.length - 1 ? { ...t, cache_control: { type: 'ephemeral' } } : t)) : undefined;

    let resp;
    try {
      const stream = client.messages.stream({ model, max_tokens: maxTokens, system: systemBlocks, tools: toolsWithCache, messages: msgs });
      stream.on('text', (delta) => { finalText += delta; });
      resp = await stream.finalMessage();
    } catch (err) {
      usage.unknownTurns++;
      const msg = err && err.message ? err.message : 'Anthropic API request failed';
      return onEvent({ kind: 'result', text: msg, isError: true, errorText: msg, usage });
    }

    const u = resp.usage || {};
    if (!resp.usage || !PRICING[model]) usage.unknownTurns++;
    usage.input += u.input_tokens || 0;
    usage.cacheWrite += u.cache_creation_input_tokens || 0;
    usage.cacheRead += u.cache_read_input_tokens || 0;
    usage.output += u.output_tokens || 0;
    usage.estimatedCostUsd = PRICING[model] ? cost(model, usage) : 0;
    usage.costUsd = usage.estimatedCostUsd;

    const textBlocks = resp.content.filter((b) => b.type === 'text');
    for (const b of textBlocks) onEvent(textTrace('text', b.text));
    parser.messages.push({ role: 'assistant', content: resp.content });

    const calls = resp.content.filter((b) => b.type === 'tool_use');
    if (!calls.length || resp.stop_reason !== 'tool_use') {
      return onEvent({ kind: 'result', text: finalText, isError: false, usage });
    }

    if (!requestAllowed(guard, usage, onEvent)) return;
    const results = [];
    for (const call of calls) {
      if (!requestAllowed(guard, usage, onEvent)) return;
      onEvent(toolUse(call.id, call.name, call.input));
      const handler = handlers[call.name];
      let out;
      if (!handler) out = { ok: false, text: `Tool "${call.name}" is not available to this agent.` };
      else { try { out = await handler(call.input || {}, call.id); } catch (e) { out = { ok: false, text: e.message }; } }
      onEvent(toolResult(call.id, out.text, !out.ok));
      results.push({ type: 'tool_result', tool_use_id: call.id, content: out.text, is_error: !out.ok });
    }
    parser.messages.push({ role: 'user', content: results });
  }
}

const encodeInput = (text) => String(text);

module.exports = { id, persistent, UNSUPPORTED_AGENTS, HYGIENE_ENV, needsMcpWait, createParser, startTurn, encodeInput, cost, PRICING };
