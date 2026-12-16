---
title: Agents and profiles
area: architecture
status: current
updated: 2026-11-28
summary: The agent roster, what each role does, and the profile fields that control tools, model, MCP and Chrome.
sources:
  - src/main/agent-profiles.js
  - src/main/prompts.js
  - src/shared/constants.js
  - src/main/media-service.js
---

# Agents and profiles

The roster is defined in `src/shared/constants.js` (`AGENTS`, `TARGET_AGENTS`, `AGENT_COLORS`); runtime profiles in `src/main/agent-profiles.js`; behaviour in `SYSTEM_PROMPTS` (`src/main/prompts.js`). The profile table in [`product/overview-fa.md`](../product/overview-fa.md) §5 is the detailed per-agent reference (Persian).

## Roles
| Agent | Role | Writes? | Notes |
|-------|------|---------|-------|
| `aminDamon` | Orchestrator. Reads project docs, routes prompts, holds the full context | no tools (text/JSON only) | Picks model/effort per task ([models-and-effort](models-and-effort.md)) |
| `asking` | Quick answers | no | Haiku, read + web tools |
| `flow` | Planning, task breakdowns | no | Only for ambiguity or explicit plan requests (it re-reads files in its own process, which is costly) |
| `coding` | Writes and edits code | yes | Ends replies with `CHANGES:`; tags tiny edits `TRIVIAL: yes` |
| `docs` | The **only** documentation writer | docs only | See [STANDARDS](../../STANDARDS.md) |
| `reviewer` | Independent read-only review of `coding`'s changes | no | `VERDICT: APPROVE` / `CHANGES_REQUESTED` |
| `analyze` | Deep technical analysis | no | Chrome on demand |
| `testing` | QA: tests and Playwright scripts | yes | Playwright MCP for browser testing |
| `security` | Security review | yes (code) | No MCP by default |
| `idea` | Innovation proposals | no | |
| `seo` | SEO analysis | yes | Umami MCP, no project `CLAUDE.md` |
| `marketing` | Copy, campaigns, competitor analysis | yes | No `Bash`; Gmail + Umami MCP |
| `blog` | Articles | yes (`blog/`) | [blog flow](../flows/blog/agent-format.md) |
| `github` | Git and `gh` work | yes (conflicts) | Dangerous git ops only on explicit request ([github-agent](../flows/git/github-agent.md)) |
| `video` | Video production (invideo, Remotion, FFmpeg; stock and transcription via `damon_media` when a media key is saved) | yes (`marketing/videos/`) | Runs `claude-opus-5-5`/`high`; aminDamon may raise it to `claude-fable-5-2` but never lower it (`AUTO_PICK.claude.floor.video`). Engine order, consent rules and the Creative Director step in [video-production](../flows/video/video-production.md); the `damon_media` MCP is attached only when at least one key is saved (`mediaMcp`); skips the mandatory review |
| goal-team agents | Dynamic agents built per goal | per grant | [goal-mode](../flows/goal/goal-mode.md) |

## Profile fields
`DEFAULT_PROFILE` applies when a field is absent.
- `model`, `effort` — defaults per agent; overridable per chat and by env `DAMON_MODEL_<AGENT>`, `DAMON_EFFORT_<AGENT>`.
- `tools` — explicit allowlist. `coding`/`testing`/`security` use one on purpose: an unrestricted tool set once let a simple CSS fix spawn sub-agents and burn millions of cache-read tokens.
- `mcp` — `all` | `servers` | `none` (`DAMON_MCP_<AGENT>`).
- `chrome` — `true` | `false` | `'on-demand'` (attached only after routing sets `"browser": true`; `DAMON_CHROME_<AGENT>`).
- `figma` — `'on-demand'` for several agents (attached when routing sets `"figma": true`; `DAMON_FIGMA_<AGENT>`).
- `project` — whether the project's `CLAUDE.md` is preloaded (lean agents grep instead).
- Integration flags: `emailMcp`, `umamiMcp`, `playwrightMcp`.

## Prompt building blocks (`prompts.js`)
`TOKEN_HYGIENE` (parallel tool calls, grep then partial read, hard cap on big files/output), `NO_DOCS_RULES` (non-docs writers must not edit docs and end with `CHANGES:`), `WHY_INSTRUCTIONS` (ask the user via `WHY_QUESTION`), `CABINET_INSTRUCTIONS` (`CABINET_PROPOSE:`), `UMAMI_INSTRUCTIONS`, `IMAGE_RULE`, goal-mode rules.

## Adding an agent (checklist)
1. `constants.js`: `AGENTS`, `TARGET_AGENTS`, `AGENT_COLORS`.
2. `agent-profiles.js`: profile (start from the leanest possible tools).
3. `prompts.js`: system prompt, routing rule in `aminDamon`, suffix lists.
4. `orchestrator.js`: `WRITER_AGENTS` if it writes files.
5. Renderer: desk position (`lib/agents.js`), `CompanyFloor2D.jsx`, `AgentDesk.jsx`, `AgentAvatar.jsx`, order/colour lists in `TeamControls.jsx` and `SettingsPanel.jsx`.
6. Tests: `test/agent-profiles.test.js`, `test/prompts.test.js`.
7. Docs: add the agent here and create `docs/agent-reports/<agent>/` on its first report.
