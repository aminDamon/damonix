/**
 * Per-agent runtime profile for the Claude Code CLI process (main process only).
 *
 * Measured fixed cost of ONE turn (even a one-word reply), in context tokens:
 *   all tools + skills + Chrome ........ ~30k      (what every agent used to pay, on every turn / hand-off)
 *   without Chrome ..................... ~28k
 *   + --disable-slash-commands ......... ~20k      (skills list)
 *   + --tools Read,Grep,Glob ........... ~7.6k     (tool schemas)
 * so every field below exists to avoid paying for things an agent never uses.
 *
 *  model       CLI --model. Policy: opus/fable are not profile defaults (aminDamon may pick them per task only with "heavy": true, see AUTO_PICK); haiku for asking+docs; claude-sonnet-5-5 only for flow+coding; claude-sonnet-5 for the rest. Env override: DAMON_MODEL_<AGENT>.
 *  effort      CLI --effort low|medium|high|... (less thinking). Env: DAMON_EFFORT_<AGENT>.
 *  tools       Allowlist of built-in tools (--tools). null = the CLI default set. Smaller = cheaper every turn.
 *  disallow    Only used when `tools` is null: built-in tools to deny.
 *  mcp         'all'     -> every user/project MCP server + claude.ai connectors (Figma, Docs) + extra config files
 *              'servers' -> only the user's working MCP servers (stdio ones such as the VPS/SSH ones, and http-transport ones such as invideo), nothing else
 *              'none' -> --strict-mcp-config (no MCP at all)
 *  chrome      Attach Claude-in-Chrome (--chrome). It alone adds ~12k tokens/turn, so only browsing roles get it.
 *              'on-demand' = off until a task needs the browser (then on for the rest of the chat).
 *              Env: DAMON_CHROME_<AGENT>=1|0 (always / never).
 *  figma       Figma MCP (the claude.ai "Figma" connector, tools mcp__claude_ai_Figma__*). 'on-demand' = off until aminDamon
 *              routes a task with "figma": true (then on for the rest of the chat, AgentManager.setFigmaChoice). The connector
 *              only loads WITHOUT --strict-mcp-config, so a Figma process runs non-strict and every other connector / user
 *              server it should not have is removed again with --disallowedTools (AgentManager._figmaDenyList).
 *              Env: DAMON_FIGMA_<AGENT>=1|0 (always / never).
 *  project     false = do NOT load the project's CLAUDE.md/settings (--setting-sources user). A big CLAUDE.md is paid on
 *              every turn; the router and light agents don't need it. Default true.
 *  skills      Keep the slash-commands/skills list (~8k tokens). Off by default.
 *  playwrightMcp  Attach the Playwright MCP server (key "damon_playwright", see AgentManager._playwrightConfigFile): browser
 *              testing through accessibility-tree snapshots, no Chrome extension needed. testing only.
 *  umamiMcp    Attach the Umami Analytics MCP server (key "damon_umami", see manager.umamiMcpFile in index.js):
 *              traffic/pageview/referrer/event tools for seo and marketing. Skipped silently when Umami is not
 *              connected (Settings or desk right-click > Analytics on the seo desk).
 *  systemPrompt  Replace Claude Code's big default system prompt (only for agents that barely use tools).
 *  promptAsSystem  Claude runtime only: send the agent's whole SYSTEM_PROMPTS text as the system prompt (via
 *              --system-prompt-file) instead of prepending it to the first user message. The system prompt is cached across
 *              processes, so every fresh process (new chat, extra task slot, respawn after compression) reads it at the cache
 *              price instead of re-writing it (measured for aminDamon: first turn $0.026 -> $0.005). `systemPrompt` stays as
 *              the fallback (file could not be written, or Codex), together with the prepended prompt.
 */
const FILE_WRITERS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const READ = ['Read', 'Grep', 'Glob'];
const WEB = ['WebSearch', 'WebFetch'];
const SHELL = ['Bash', 'PowerShell'];

const AGENT_PROFILES = {
  // Router: its prompt says "do NOT explore files, just route". It runs 2-3 turns per user prompt, so keep it tiny.
  aminDamon: { model: 'claude-sonnet-5', project: false, effort: 'low', tools: [], mcp: 'none', chrome: false, promptAsSystem: true, systemPrompt: 'You are aminDamon, the routing director of a multi-agent team. Follow the instructions in the first user message exactly and reply in the requested format.' },
  asking:    { model: 'claude-haiku-5-5', project: false, tools: [...READ, ...WEB], mcp: 'none', chrome: false },
  flow:      { model: 'claude-sonnet-5-5', effort: 'medium', tools: READ, mcp: 'none', chrome: false, figma: 'on-demand' },
  // coding: explicit allowlist without Agent to prevent hidden subagent spawning (measured: CSS fix spawned 3 subagents = 58 API calls + 2.7M cache-read tokens off the counter)
  // mcp 'servers' (not 'all'): the most-used agent no longer pays for claude.ai connector schemas (Figma, Docs) and project
  // .mcp.json servers on every turn. Needs them for a task? DAMON_MCP_CODING=all. Never uses the VPS servers? DAMON_MCP_CODING=none.
  // effort 'medium': thinking/output are the most expensive tokens; the user (or aminDamon's auto pick) raises it per chat for hard tasks.
  coding:    { model: 'claude-sonnet-5-5', effort: 'medium', tools: [...READ, ...FILE_WRITERS, ...SHELL, ...WEB], mcp: 'servers', chrome: false, figma: 'on-demand' },
  docs:      { model: 'claude-haiku-5-5', project: false, tools: [...READ, 'Write', 'Edit', ...WEB], mcp: 'none', chrome: false, figma: 'on-demand' },
  // project:false = TANAB-sized CLAUDE.md files (~19k tokens) are not re-read on every turn; the agent reads the needed section on demand.
  analyze:   { model: 'claude-sonnet-5', project: false, tools: [...READ, 'Bash', ...WEB], mcp: 'servers', chrome: 'on-demand', figma: 'on-demand' },   // audits live sites / panels; the ONLY agent for browser SEO work. Chrome (~12k tokens/turn) is attached only when aminDamon routes with "browser": true (AgentManager.setBrowserChoice)
  // testing: browser/e2e testing; explicit allowlist without Agent. The browser is Playwright MCP (playwrightMcp), so no
  // Claude-in-Chrome (~12k tokens/turn saved, no extension needed). DAMON_CHROME_TESTING=1 attaches Chrome again.
  testing:   { model: 'claude-sonnet-5', effort: 'low', tools: [...READ, ...FILE_WRITERS, ...SHELL, ...WEB], mcp: 'none', chrome: false, playwrightMcp: true, figma: 'on-demand' },
  // security: code audits/fixes; explicit allowlist without Agent. To audit servers, set DAMON_MCP_SECURITY=servers.
  security:  { model: 'claude-sonnet-5', effort: 'medium', tools: [...READ, ...FILE_WRITERS, ...SHELL, ...WEB], mcp: 'none', chrome: false },
  idea:      { model: 'claude-sonnet-5', project: false, effort: 'medium', tools: [...READ, ...WEB], mcp: 'none', chrome: false },
  // Independent read-only code reviewer (never writes; judges coding's CHANGES).
  reviewer:  { model: 'claude-sonnet-5', effort: 'medium', tools: READ, mcp: 'none', chrome: false, project: true },
  // Git/GitHub specialist: needs Bash (git, gh) and Edit (conflict resolution); explicit allowlist without Agent
  github:    { model: 'claude-sonnet-5', effort: 'medium', tools: [...SHELL, 'Edit'], mcp: 'none', chrome: false },
  // No Chrome (~12k tokens/turn; measured: an SEO run of 21 calls never used it), no preloaded CLAUDE.md (~19k/turn on a big project),
  // and an allowlist instead of every built-in tool schema. Needs a real browser (Search Console, logged-in panels)? aminDamon routes that to analyze,
  // or set DAMON_CHROME_SEO=1.
  // Marketing: content, social, email, competitor/data analysis. No Chrome by default (set DAMON_CHROME_MARKETING=1 for ad/analytics panels),
  // no preloaded project CLAUDE.md, tool allowlist. Override MCP with DAMON_MCP_MARKETING.
  // SECURITY: NO Bash. Marketing's process env carries DAMON_EMAIL_TOKEN (email bridge); with Bash it could print/exfiltrate it.
  // Email goes through the dedicated "damon_email" MCP server (emailMcp: true) instead. Do not add Bash back (test/agent-profiles.test.js).
  marketing: { model: 'claude-sonnet-5', project: false, tools: [...READ, 'Edit', 'Write', 'MultiEdit', ...WEB], mcp: 'servers', chrome: false, emailMcp: true, umamiMcp: true, figma: 'on-demand' },
  // Blog: article ideas and drafts (JSON format in src/shared/blog-schema.js). Read + web + Write, no project CLAUDE.md, no Chrome.
  // Bash is only for the internal scraper CLI (backend/scraper/damon_scrape.py, path in $DAMON_SCRAPER_PY); the prompt forbids other use.
  // mcp 'none': blog reads the web only through built-in WebSearch/WebFetch and the internal scraper, never through external MCP
  // servers (e.g. a fetch MCP stays reserved for seo). DAMON_MCP_BLOG can still override it explicitly.
  blog: { model: 'claude-sonnet-5', project: false, tools: [...READ, ...WEB, 'Write', 'Bash'], mcp: 'none', chrome: false },
  // Video producer. Engines, in order: invideo MCP server (motion graphics + audio), the shared Remotion kit (React motion graphics rendered locally;
  // template backend/video-kit, installed once into marketing/videos/_kit after the user's yes, quality gate: npm run check:quality), then local
  // FFmpeg (fallback and scene assembly). Scope: it may write anywhere under marketing/videos/ (the _kit folder AND the per-video <name>/ output
  // folders), never outside it. The prompt (prompts.js, Hard rules) enforces this; the tool list does not. Bash is needed for npm/npx/ffmpeg/ffprobe.
  // Explicit allowlist (no Agent, no PowerShell), MCP 'servers' (invideo) plus damon_media (stock media + transcription,
  // attached once the user saved an API key; mediaMcp), no Chrome, no preloaded project CLAUDE.md.
  // Model: Opus 5.5 at high effort by default (creative quality); aminDamon may raise it to Fable 5.2 for campaigns/teasers but
  // can never move it to sonnet/haiku (AUTO_PICK.claude.floor.video in shared/constants.js; only the user's requested_model can).
  video:     { model: 'claude-opus-5-5', effort: 'high', project: false, tools: ['Read', 'Write', 'Bash', 'Edit', 'Glob'], mcp: 'servers', chrome: false, mediaMcp: true },
  seo:       { model: 'claude-sonnet-5', project: false, tools: [...READ, 'Bash', 'Edit', 'Write', 'MultiEdit', ...WEB], mcp: 'servers', chrome: false, umamiMcp: true },
};

const DEFAULT_PROFILE = { model: null, effort: null, tools: null, disallow: [], mcp: 'all', chrome: false, figma: false, skills: false, project: true, systemPrompt: null };

// Permanent local overrides: KEY=VALUE lines (e.g. DAMON_CHROME_ANALYZE=1) from <repo>/damon.env and ~/.damon.env.
// Real environment variables win; missing files are ignored.
(function loadLocalEnv() {
  if (process.env.NODE_TEST_CONTEXT) return; // keep node:test runs on pure defaults
  const fs = require('fs'), path = require('path'), os = require('os');
  for (const f of [path.join(__dirname, '..', '..', 'damon.env'), path.join(os.homedir(), '.damon.env')]) {
    let txt; try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of txt.split(/\r?\n/)) {
      const m = /^\s*(DAMON_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
})();

function getProfile(agentId) {
  const p = { ...DEFAULT_PROFILE, ...(AGENT_PROFILES[agentId] || {}) };
  const key = String(agentId).toUpperCase();
  if (process.env[`DAMON_MODEL_${key}`]) p.model = process.env[`DAMON_MODEL_${key}`];
  if (process.env[`DAMON_EFFORT_${key}`]) p.effort = process.env[`DAMON_EFFORT_${key}`];
  const mcp = process.env[`DAMON_MCP_${key}`];
  if (mcp === 'all' || mcp === 'servers' || mcp === 'none') p.mcp = mcp;
  const c = process.env[`DAMON_CHROME_${key}`];
  if (c === '1' || c === '0') p.chrome = c === '1';
  const f = process.env[`DAMON_FIGMA_${key}`];
  if (f === '1' || f === '0') p.figma = f === '1';
  return p;
}

module.exports = { AGENT_PROFILES, getProfile };
