---
agent: coding
date: 2026-11-28
task: Stop the Invideo/ElevenLabs MCP status check from timing out and show a readable error when login status cannot be read
flow: ops
result: done
review: n/a
---

# Invideo MCP status check: per-server login check and error reporting

## Summary
The MCP status check ran `claude mcp list` for all servers, which took longer than the 45 s limit once several servers were registered. `check()` now reads registration from `codex mcp list --json` (timeout raised from 8 s to 30 s) and checks each server's login with `claude mcp get <name>`, parsed by `parseStatus`. When login status still cannot be read, the response carries an `error` and the tab shows it.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/invideo-mcp.js` | `check()` uses `claude mcp get <name>` via `parseStatus` (replaces `parseListLine`); `codex mcp list --json` timeout 8 s to 30 s; shared `run` catches synchronous `exec` errors; `check()` returns `error` (timeout or no status, with stderr tail) when login is unreadable | Checking all servers at once exceeded the 45 s limit; users need a reason when status is missing |
| `src/shared/constants.js` | Comment for `INVIDEO_MCP_CHECK` updated | Response may now include `error` |
| `src/renderer/components/InvideoMcpTab.jsx` | `mcpLabel(st, checking)` shows "Registered, checking login…" and "Could not check the connection"; `check()` error shown in the tab message | Makes the failure visible instead of a stuck status |
| `test/invideo-mcp.test.js` | Tests for `parseStatus` and single-server check; ElevenLabs test aligned; new test for three login-check failure modes | Covers the new parsing and error path |

## Behaviour / API impact
- **`*_MCP_CHECK` response:** may now include `error` (string). No new IPC channel, setting, env var or migration.
- **Timeouts:** `codex mcp list --json` 30 s (was 8 s).
- **Restart:** main-process changes apply only after the app is restarted.

## Verification
Not run. No test or manual UI check was executed in this docs pass; the change is described from the coding agent's CHANGES list.

## Follow-ups and risks
- Login state is still read from the Claude CLI output format; if that output changes, `parseStatus` returns no status and the tab shows the error.
- OAuth still completes in the terminal; UI behaviour is not covered by tests.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
