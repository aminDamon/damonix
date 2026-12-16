/**
 * Small pieces shared by every API-key runtime (anthropic, openai-compatible, google-genai): none of them
 * gets CLAUDE.md auto-loading or an effort->token-budget mapping for free from a CLI, so each needs the
 * same logic claude-runtime.js gets via --setting-sources/--effort.
 */
const fs = require('fs');
const path = require('path');

/** profile.project !== false: inline <projectPath>/CLAUDE.md, mirroring what the real CLI auto-loads. */
function projectDocBlock(profile, projectPath) {
  if (profile.project === false) return '';
  try {
    const text = fs.readFileSync(path.join(projectPath, 'CLAUDE.md'), 'utf8');
    return `\n\n---\nProject instructions (CLAUDE.md):\n${text}`;
  } catch { return ''; }
}

function systemPromptFor(profile, agentName, systemPrompts, projectPath) {
  const base = profile.systemPrompt || systemPrompts[agentName] || '';
  return base + projectDocBlock(profile, projectPath);
}

/** Output-token budget per effort level; same mapping an agent would get (abbreviated) via claude-runtime.js's --effort. */
const EFFORT_BUDGET = { low: 1024, medium: 4096, high: 10000, xhigh: 16000, max: 24000 };
const effortBudget = (effort) => EFFORT_BUDGET[effort] || 8192;

function requestAllowed(guard, usage, onEvent) {
  try {
    guard?.(usage);
    return true;
  } catch (err) {
    onEvent({ kind: 'result', text: err.message, isError: true, stopCode: err.code, usage: usage.turns ? usage : null });
    return false;
  }
}

module.exports = { requestAllowed, projectDocBlock, systemPromptFor, EFFORT_BUDGET, effortBudget };
