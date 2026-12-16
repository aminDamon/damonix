---
title: Architecture overview
area: architecture
status: current
updated: 2026-11-23
summary: What Damonix is, its process model and the building blocks every other doc hangs off.
sources:
  - src/main/index.js
  - src/main/agent-manager.js
  - src/main/orchestrator.js
  - src/shared/constants.js
---

# Architecture overview

Damonix is an **Electron desktop app** in which a team of specialised AI agents works on a project folder under an orchestrator. The user picks a folder, writes a prompt, and `aminDamon` (the orchestrator) decides which agent does the work.

## Process model
```
Renderer (React + Vite)  ──IPC──►  Main process (Electron)  ──stdin/stdout──►  Agent processes
 UI, floors, panels                 index.js, orchestrator,                      one `claude -p` CLI per
 window.damon.* (preload)           agent-manager, stores                        (session, agent[, task slot])
```
- **One persistent CLI process per agent** (`claude -p --input-format stream-json --output-format stream-json --verbose`). Messages go in on stdin (one JSON per line); results come back on stdout and are forwarded to the renderer as `agent:event`. See [ADR 0001](../../decisions/0001-one-process-per-agent.md).
- **Agents never talk to each other.** Every hand-off goes through `aminDamon` and the agent manager, so passes can be counted and gated ([orchestration](orchestration.md)).
- **The renderer never touches the disk directly.** Project paths go through `fs-guard` ([ADR 0003](../../decisions/0003-fs-guard-single-gateway.md), [fs-guard](../flows/filesystem/fs-guard.md)).

## Building blocks
| Block | Responsibility | Doc |
|-------|---------------|-----|
| `agent-manager.js` | Spawns/keeps agent processes, slots, compression, model/effort | [sessions](sessions.md), [models-and-effort](models-and-effort.md), [compress-context](../flows/context/compress-context.md) |
| `orchestrator.js` | Routing loop, pass limits, mandatory review, auto-doc | [orchestration](orchestration.md) |
| `providers/` | Claude Code / Codex / API-key runtimes | [providers](providers.md) |
| `prompts.js`, `agent-profiles.js` | What each agent is told and which tools/models it gets | [agents](agents.md) |
| `fs-guard.js` | Sandboxed project filesystem | [fs-guard](../flows/filesystem/fs-guard.md) |
| `cabinet-store.js` | Per-project documents and checklists | [cabinet](../flows/cabinet/cabinet.md) |
| `storage/` | Local vs shared-server persistence | [shared-server-storage](../integrations/shared-server-storage.md) |
| `auth.js`, `user-store.js` | Local users | [auth](auth.md) |
| `server/` | Standalone service for shared projects and licences | [server](../server/server.md) |
| `backend/` | Python scraper and Node MCP servers (email, Umami) | [gmail](../integrations/gmail.md), [umami](../integrations/umami.md) |

## Tech stack
Electron (main, IPC, subprocesses) · React + Vite (renderer) · Tailwind CSS (dark mode via `class`) · Framer Motion · `lucide-react` · `electron-store` v8 (CommonJS) · `uuid` · `electron-builder` (Windows NSIS).

## Design principles (recurring in the code)
- **Token thrift is a feature.** Narrow tool allowlists, no preloaded `CLAUDE.md` for lean agents, on-demand Chrome/Figma, parallel tool calls, per-task model/effort. See [agents](agents.md).
- **The user approves what persists.** Cabinet, installs and e-mail go through proposal/approval dialogs.
- **Read-only where possible.** `reviewer`, `flow`, `asking` cannot write; only `docs` writes documentation.
- **Deterministic over AI at run time.** Generated Playwright scripts are re-run with no model ([ADR 0004](../../decisions/0004-scripted-tests-no-ai-at-runtime.md)).
