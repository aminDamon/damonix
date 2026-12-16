---
agent: coding
date: 2026-11-24
task: Add invideo MCP registration (status, register, authorize, open site) to the video agent profile
flow: ops
result: partial
review: skipped
---

# Invideo MCP registration tab

## Summary
The `video` agent profile gets an MCP tab that checks, registers and authorizes the invideo MCP server for Claude Code. The OAuth step runs in the Claude Code CLI (`/mcp` in a terminal), not in Damonix. Binary paths are validated, and paths with spaces are quoted for `cmd`.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/invideo-mcp.js` | New. Register, status check, `/mcp` terminal, open site; `safeBin`, `quoteBin()`, exported `BIN_RE`. | Core logic for the tab. |
| `src/main/index.js` | IPC `invideo-mcp:status\|check\|register\|authorize\|open-site`. | Renderer access. |
| `src/main/preload.js` | `window.damon.invideoMcp`. | Renderer bridge. |
| `src/shared/constants.js` | `INVIDEO_MCP_*` channel constants (documented). | Channel names in one place. |
| `src/main/agent-manager.js` | `trustMcpServer(name)`; resets cached `_serversFile`. | New server must be trusted before use. |
| `src/renderer/components/InvideoMcpTab.jsx` | New tab. | UI. |
| `src/renderer/components/AgentProfileModal.jsx` | Shows the tab only for `agentId === 'video'`. | Scope to the video agent. |
| `test/invideo-mcp.test.js` | New. Registration, validation, status parse, authorize, space-in-path, metacharacter rejection. | Coverage. |

## Behaviour / API impact
- New IPC channels: `invideo-mcp:status`, `invideo-mcp:check`, `invideo-mcp:register`, `invideo-mcp:authorize`, `invideo-mcp:open-site`.
- New preload API: `window.damon.invideoMcp`.
- `agent-manager.js`: `trustMcpServer(name)` added.
- No env var, setting or migration change.
- Prompt drift (not changed here): `src/main/prompts.js` (`video` prompt, about line 797) still says the app has no register button. It should point to the "Agent video → MCP" tab.

## Verification
- `test/invideo-mcp.test.js`: not run.
- Manual UI check: not run.

## Follow-ups and risks
- Run `test/invideo-mcp.test.js` and fix the `video` prompt text.
- Check on Windows that `cmd` quoting works for real `claude` paths with spaces.
- The tab only changes registration. The user still has to finish OAuth in the terminal.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
