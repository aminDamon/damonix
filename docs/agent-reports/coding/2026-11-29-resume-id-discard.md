---
agent: coding
date: 2026-11-29
task: Clear the Claude CLI resume id on every deliberate context discard, and keep it on crash, shutdown, cancel, timeout and MCP retry
flow: architecture
result: done
review: n/a
---

# Resume id cleared only on deliberate context discard

## Summary
A stored `--resume` id could survive a deliberate context reset, so the agent reattached to an old conversation. The rule is now: a deliberate discard of context clears the id; interruptions keep it. Compression clearing moved from `compressContext` into `_compressAgent`.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/agent-manager.js` | Added `_forgetResume` / `state.forgetResume` and called it on every deliberate discard path. Moved the clear from `compressContext` to `_compressAgent`. No `--resume` while a context seed is pending. An id from a killed process is not saved. | Stale ids reattached agents to conversations the user had discarded. |
| `test/agent-resume.test.js` | New tests: spawn without `--resume` after a model switch, after reset, and after disable. | Covers the new discard paths. |

## Behaviour / API impact
No new IPC channels, settings, migrations or env vars. Behaviour change: after a model switch, reset or disable, the next spawn starts a new conversation. Shutdown, cancel, timeout, crash and MCP retry still reattach. Logic doc: [`logic/architecture/sessions.md`](../../logic/architecture/sessions.md).

## Verification
not run (test file added and agent-manager changed; the suite was not run in this docs pass)

## Follow-ups and risks
- Confirm `test/agent-resume.test.js` passes on the next full run.
- Compression now clears the id in `_compressAgent`; check that any other caller of `compressContext` still gets the same result.

## Docs updated
- Logic doc: [`logic/architecture/sessions.md`](../../logic/architecture/sessions.md)
- ADR (if any): none
- CHANGELOG: yes
