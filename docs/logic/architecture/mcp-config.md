---
title: MCP configuration
area: architecture
status: current
updated: 2026-11-23
summary: How agents load MCP servers; Windows notes.
sources:
  - src/main/agent-manager.js
---

# MCP configuration
Agents are Claude Code CLI processes, so they load MCP servers exactly like the CLI does. `agent-manager.js` (`_spawn`) adds:
- `--chrome` — Claude-in-Chrome is **not** in any config file; it is only attached with this flag (needs the Chrome extension installed and Chrome running).
- `--mcp-config <file>` for every `claude_desktop_config.json` found (checked in `%APPDATA%\Claude`, `%USERPROFILE%\.claude`, `%USERPROFILE%\.config\claude`, only if it has `mcpServers`).
- A startup wait before the first message (`_waitForMcp`, polling the free `mcp_status` request, up to 90 s): MCP servers connect asynchronously (`pending` in the init event), so a prompt sent immediately would run without their tools. This replaced the earlier throwaway "ready" turn.
- `--mcp-config <file>` with the `damon_playwright` server for the `testing` agent, used only while it is generating a script (see "Scripted browser tests").

Config the CLI loads on its own (no flag needed): user/local-scope servers in `%USERPROFILE%\.claude.json`, project-scope `<project>\.mcp.json`, and claude.ai connectors (Figma, Docs, …) from the logged-in account.

The active provider (`activeProvider`, see Session model) does not change this in Phase 1: agents are still Claude Code processes, so the setup above applies whichever provider is selected.

Adding a server: run `claude mcp add <name> -s user -- <command> [args]` (or `-s project` to write `.mcp.json`; `--transport http <url>` for remote). Check with `claude mcp list`. Restart the session in Damonix (or clear context) so agents respawn.

Windows notes:
- Agents are spawned with `shell: true`, so `--mcp-config` paths are quoted; npx-based servers may need `cmd /c npx ...` in the config.
- A slow/unreachable server (e.g. an SSH one timing out after 30s) stays `pending`/`failed` but does not block the others.

---

**Related:** [installs](../flows/ops/installs.md)
