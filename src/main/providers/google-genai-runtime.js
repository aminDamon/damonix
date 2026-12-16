/**
 * Google AI Studio (Gemini) runtime: a third wire format, different from both Anthropic's Messages API
 * and the OpenAI-compatible Chat Completions shape used by openai-compatible-runtime.js. Same constraint
 * as the other two: no CLI, so tool EXECUTION happens in this process via api-key-tools.js's shared table.
 *
 * Uses the plain REST endpoint via fetch (no @google/genai dependency - the request/response shape is
 * simple enough, consistent with email-connect.js's existing raw-fetch pattern elsewhere in this codebase).
 * Uses non-streaming generateContent (not streamGenerateContent): its newline-delimited JSON-array chunk
 * framing is underdocumented/fragile to hand-parse, and agent-manager.js only consumes the final resolved
 * text per turn anyway (see the `trace` event's incremental-text use in claude-runtime.js, which this
 * runtime does not need to replicate exactly - a single `textTrace` per turn is enough for the status line).
 *
 * Tool-call shape: a model reply's candidate.content.parts[] holds `functionCall: {name, args}`; a reply
 * goes back as one content block with role 'user' (Gemini has no separate "tool" role) holding a
 * `functionResponse: {name, response}` part per call. Usage: usageMetadata.{promptTokenCount,
 * candidatesTokenCount, cachedContentTokenCount}.
 */
const { toolUse, toolResult, textTrace } = require('./trace-shapes');
const { requestAllowed } = require('./api-key-shared');
const { buildToolset } = require('./api-key-tools');
const { systemPromptFor, effortBudget } = require('./api-key-shared');

const id = 'google-genai';
const persistent = false;

const UNSUPPORTED_AGENTS = ['testing'];
const HYGIENE_ENV = { BASH_MAX_OUTPUT_LENGTH: '12000', MAX_MCP_OUTPUT_TOKENS: '10000' };
const needsMcpWait = () => false;

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const toGeminiDecl = (t) => ({ name: t.name, description: t.description, parameters: t.input_schema });

function createParser() {
  return { contents: [] };
}

async function startTurn({ apiKey, profile, agent, projectPath, parser, text, systemPrompts, onEvent, fetchImpl, shellCommands, guard }) {
  onEvent({ kind: 'init', servers: [], sessionId: null });
  const doFetch = fetchImpl || fetch;
  const { defs, handlers } = buildToolset(profile, projectPath, shellCommands);
  const system = systemPromptFor(profile, agent, systemPrompts, projectPath);
  const model = profile.modelOverride || profile.model || 'gemini-3-pro';
  const maxOutputTokens = effortBudget(profile.effort);
  const tools = defs.length ? [{ functionDeclarations: defs.map(toGeminiDecl) }] : undefined;

  parser.contents.push({ role: 'user', parts: [{ text }] });

  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, turns: 0, costUsd: 0, costKind: 'unknown', unknownTurns: 0 };
  let finalText = '';

  for (;;) {
    if (!requestAllowed(guard, usage, onEvent)) return;
    usage.turns++;
    const body = { contents: parser.contents, tools, generationConfig: { maxOutputTokens } };
    if (system) body.systemInstruction = { parts: [{ text: system }] };

    let json;
    try {
      const res = await doFetch(`${API_BASE}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
      });
      json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((json.error && json.error.message) || `Gemini API error (${res.status})`);
    } catch (err) {
      usage.unknownTurns++;
      const msg = err && err.message ? err.message : 'Gemini API request failed';
      return onEvent({ kind: 'result', text: msg, isError: true, errorText: msg, usage });
    }

    usage.unknownTurns++; // Usage metadata contains tokens, without billed USD.
    const u = json.usageMetadata || {};
    usage.input += u.promptTokenCount || 0;
    usage.output += u.candidatesTokenCount || 0;
    usage.cacheRead += u.cachedContentTokenCount || 0;

    const candidate = (json.candidates || [])[0];
    const parts = (candidate && candidate.content && candidate.content.parts) || [];
    const textParts = parts.filter((p) => typeof p.text === 'string');
    for (const p of textParts) onEvent(textTrace('text', p.text));
    const turnText = textParts.map((p) => p.text).join('');
    finalText += turnText;
    parser.contents.push({ role: 'model', parts });

    const calls = parts.filter((p) => p.functionCall);
    if (!calls.length) return onEvent({ kind: 'result', text: finalText, isError: false, usage });

    const responseParts = [];
    for (let i = 0; i < calls.length; i++) {
      if (!requestAllowed(guard, usage, onEvent)) return;
      const fc = calls[i].functionCall;
      const callId = `${agent}-${usage.turns}-${i}`;
      onEvent(toolUse(callId, fc.name, fc.args || {}));
      const handler = handlers[fc.name];
      let out;
      if (!handler) out = { ok: false, text: `Tool "${fc.name}" is not available to this agent.` };
      else { try { out = await handler(fc.args || {}, callId); } catch (e) { out = { ok: false, text: e.message }; } }
      onEvent(toolResult(callId, out.text, !out.ok));
      responseParts.push({ functionResponse: { name: fc.name, response: { result: out.text } } });
    }
    parser.contents.push({ role: 'user', parts: responseParts });
  }
}

const encodeInput = (text) => String(text);

module.exports = { id, persistent, UNSUPPORTED_AGENTS, HYGIENE_ENV, needsMcpWait, createParser, startTurn, encodeInput };
