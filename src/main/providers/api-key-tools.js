/**
 * Shared tool definitions + handler table for every API-key runtime (anthropic-runtime.js,
 * openai-compatible-runtime.js, google-genai-runtime.js). None of them has a CLI executing tools for
 * them, so this is the one place tool EXECUTION lives; each runtime only translates its own wire format's
 * tool-call representation into a `{name, input}` call and a `{ok, text}` result around this table.
 *
 * Gated by profile.tools exactly like claude-runtime.js's --tools allowlist (src/main/agent-profiles.js).
 */
const { TOOL_DEFS: FS_DEFS, makeFsTools } = require('../anthropic-tools/fs-tools');
const { TOOL_DEFS: GREP_DEFS, makeGrepTool } = require('../anthropic-tools/grep-tool');
const { TOOL_DEFS: WRITE_DEFS, makeWriteTools } = require('../anthropic-tools/write-tools');
const { TOOL_DEFS: BASH_DEFS, makeBashTool } = require('../anthropic-tools/bash-tool');

/** { toolName: toolDef } for every tool this module can provide. */
const DEF_BY_NAME = {};
for (const d of [...FS_DEFS, ...GREP_DEFS, ...WRITE_DEFS, ...BASH_DEFS]) DEF_BY_NAME[d.name] = d;

/** Builds { defs: [...toolDef], handlers: { name: fn } } for one agent, limited to its profile.tools allowlist. */
function buildToolset(profile, projectPath, shellCommands) {
  const allow = new Set(profile.tools || []);
  const fsTools = makeFsTools(projectPath);
  const grepTool = makeGrepTool(projectPath);
  const writeTools = makeWriteTools(projectPath);
  const bashTool = makeBashTool(projectPath, shellCommands);
  const available = { Read: fsTools.Read, Glob: fsTools.Glob, Grep: grepTool.Grep, Write: writeTools.Write, Edit: writeTools.Edit, Bash: bashTool.Bash, PowerShell: bashTool.Bash };

  const defs = [];
  const handlers = {};
  for (const name of Object.keys(available)) {
    if (!allow.has(name)) continue;
    // Bash and PowerShell share one handler (same shell underneath) but each gets its own tool def so the
    // model sees the same two distinct tool names it would under the real CLI (src/main/agent-profiles.js SHELL).
    defs.push(name === 'PowerShell' ? { ...DEF_BY_NAME.Bash, name: 'PowerShell', description: 'Run a PowerShell/shell command in the project directory.' } : DEF_BY_NAME[name]);
    handlers[name] = available[name];
  }
  return { defs, handlers };
}

module.exports = { buildToolset };
