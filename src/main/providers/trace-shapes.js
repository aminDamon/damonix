/**
 * Claude-shaped trace event builders, shared by runtimes that do not get these for free from a CLI
 * (codex-runtime.js, anthropic-runtime.js). agent-manager.js's _trackFileChanges/_trackCommands and
 * describeActivity() only understand this shape (assistant/user message with tool_use/tool_result/text blocks).
 */
const toolUse = (id, name, input) => ({ kind: 'trace', obj: { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } } });
const toolResult = (id, text, isError) => ({ kind: 'trace', obj: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text || '', is_error: !!isError }] } } });
const textTrace = (type, text) => ({ kind: 'trace', obj: { type: 'assistant', message: { content: [{ type, [type === 'thinking' ? 'thinking' : 'text']: text }] } } });

module.exports = { toolUse, toolResult, textTrace };
