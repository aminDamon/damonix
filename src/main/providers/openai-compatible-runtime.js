/**
 * OpenAI-Chat-Completions-compatible runtime: covers OpenAI itself, OpenRouter, DeepSeek, Groq, Together,
 * and any other endpoint speaking the same wire format (see openai-presets.js) - the only per-preset
 * difference is `baseURL` (and sometimes which model ids exist). Same constraint as anthropic-runtime.js:
 * no CLI, so tool EXECUTION happens in this process via api-key-tools.js's shared handler table.
 *
 * Wire-format translation vs anthropic-runtime.js: tool defs become {type:'function', function:{name,
 * description, parameters}}; a model's tool call arrives as tool_calls[].function.{name, arguments} (a
 * JSON string, built up across streamed deltas, not sent whole); the reply goes back as one role:'tool'
 * message per call_id, not a single role:'user' message of blocks like Anthropic's tool_result shape.
 *
 * No native prompt-cache token split across all presets (OpenRouter passes through whatever the
 * underlying provider reports, which varies) - cache fields stay 0. No universal $/MTok table across every
 * preset's models, so cost is reported as OpenRouter's own `usage.cost` when present, else 0.
 */
const { toolUse, toolResult, textTrace } = require('./trace-shapes');
const { requestAllowed } = require('./api-key-shared');
const { buildToolset } = require('./api-key-tools');
const { systemPromptFor, effortBudget } = require('./api-key-shared');

const id = 'openai-compatible';
const persistent = false;

const UNSUPPORTED_AGENTS = ['testing'];
const HYGIENE_ENV = { BASH_MAX_OUTPUT_LENGTH: '12000', MAX_MCP_OUTPUT_TOKENS: '10000' };
const needsMcpWait = () => false;

const toOpenAiTool = (t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } });

function createParser() {
  return { messages: [] };
}

/** Accumulate one streamed delta's tool_calls fragments into `acc` (keyed by index), OpenAI's documented pattern. */
function applyToolCallDelta(acc, deltas) {
  for (const d of deltas || []) {
    const cur = acc[d.index] || (acc[d.index] = { id: '', type: 'function', function: { name: '', arguments: '' } });
    if (d.id) cur.id = d.id;
    if (d.function?.name) cur.function.name += d.function.name;
    if (d.function?.arguments) cur.function.arguments += d.function.arguments;
  }
}

async function startTurn({ client, profile, agent, projectPath, parser, text, systemPrompts, onEvent, shellCommands, guard }) {
  onEvent({ kind: 'init', servers: [], sessionId: null });
  const { defs, handlers } = buildToolset(profile, projectPath, shellCommands);
  const tools = defs.map(toOpenAiTool);
  const system = systemPromptFor(profile, agent, systemPrompts, projectPath);
  const model = profile.modelOverride || profile.model;
  const maxTokens = effortBudget(profile.effort);

  if (!parser.messages.length && system) parser.messages.push({ role: 'system', content: system });
  parser.messages.push({ role: 'user', content: text });

  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, turns: 0, costUsd: 0, costKind: 'actual', unknownTurns: 0 };
  let finalText = '';

  for (;;) {
    if (!requestAllowed(guard, usage, onEvent)) return;
    usage.turns++;
    let stream;
    try {
      stream = await client.chat.completions.create({ model, max_tokens: maxTokens, messages: parser.messages, tools: tools.length ? tools : undefined, stream: true, stream_options: { include_usage: true } });
    } catch (err) {
      usage.unknownTurns++;
      const msg = err && err.message ? err.message : 'Request failed';
      return onEvent({ kind: 'result', text: msg, isError: true, errorText: msg, usage });
    }

    let turnText = '';
    const toolAcc = {};
    let finishReason = null;
    let hasCost = false;
    try {
      for await (const chunk of stream) {
        const choice = chunk.choices && chunk.choices[0];
        const delta = choice && choice.delta;
        if (delta?.content) { turnText += delta.content; onEvent(textTrace('text', delta.content)); }
        if (delta?.tool_calls) applyToolCallDelta(toolAcc, delta.tool_calls);
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (chunk.usage) {
          usage.input += chunk.usage.prompt_tokens || 0;
          usage.output += chunk.usage.completion_tokens || 0;
          usage.cacheRead += chunk.usage.prompt_tokens_details?.cached_tokens || 0;
          if (Number.isFinite(chunk.usage.cost)) { usage.costUsd += chunk.usage.cost; hasCost = true; }
        }
      }
    } catch (err) {
      if (!hasCost) usage.unknownTurns++;
      const msg = err && err.message ? err.message : 'Stream failed';
      return onEvent({ kind: 'result', text: msg, isError: true, errorText: msg, usage });
    }

    if (!hasCost) usage.unknownTurns++;
    finalText += turnText;
    const calls = Object.values(toolAcc);
    const assistantMsg = { role: 'assistant', content: turnText || null };
    if (calls.length) assistantMsg.tool_calls = calls;
    parser.messages.push(assistantMsg);

    if (!calls.length || finishReason !== 'tool_calls') {
      return onEvent({ kind: 'result', text: finalText, isError: false, usage });
    }

    for (const call of calls) {
      if (!requestAllowed(guard, usage, onEvent)) return;
      let input = {};
      try { input = call.function.arguments ? JSON.parse(call.function.arguments) : {}; } catch { input = {}; }
      onEvent(toolUse(call.id, call.function.name, input));
      const handler = handlers[call.function.name];
      let out;
      if (!handler) out = { ok: false, text: `Tool "${call.function.name}" is not available to this agent.` };
      else { try { out = await handler(input, call.id); } catch (e) { out = { ok: false, text: e.message }; } }
      onEvent(toolResult(call.id, out.text, !out.ok));
      parser.messages.push({ role: 'tool', tool_call_id: call.id, content: out.text });
    }
  }
}

const encodeInput = (text) => String(text);

module.exports = { id, persistent, UNSUPPORTED_AGENTS, HYGIENE_ENV, needsMcpWait, createParser, startTurn, encodeInput };
