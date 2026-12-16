---
agent: coding
date: 2026-11-28
task: Add ElevenLabs MCP registration and Codex OAuth support alongside InVideo
flow: ops
result: done
review: skipped
---

# ElevenLabs MCP registration

## Summary
The video agent's existing InVideo MCP connection flow now also registers, logs in to, and checks ElevenLabs. The shared UI and IPC path remains in the video profile MCP tab, with provider-specific settings preserved for Codex.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/invideo-mcp.js` | Added ElevenLabs registration, OAuth and status handling through the shared path. | Reuse the established MCP flow. |
| `src/main/index.js`, `src/main/preload.js` | Wired IPC and renderer APIs for both services. | Expose the operations to the UI. |
| `src/shared/constants.js` | Added the official server URL and five `elevenlabs-mcp` channels. | Keep provider endpoints and IPC names centralized. |
| `src/main/agent-manager.js`, `src/main/providers/codex-runtime.js` | Selected the Claude config source and retained native ElevenLabs OAuth settings. | Keep Codex authentication compatible. |
| `src/renderer/components/AgentProfileModal.jsx`, `InvideoMcpTab.jsx` | Added the ElevenLabs card and shared registration/login/status UI. | Make both connections available from the video profile. |
| `src/main/prompts.js`, `src/main/agent-catalog.js` | Documented the connection path and audio capability. | Guide voice-generation tasks. |
| `test/invideo-mcp.test.js`, `test/prompts.test.js` | Updated registration, collision, provider, and prompt expectations. | Cover the new behavior and guidance. |

## Behaviour / API impact
New ElevenLabs MCP IPC operations and `window.damon.invideoMcp` API entries; no migration or environment variable change.

## Verification
Tests were updated; not run in this docs pass.

## Follow-ups and risks
OAuth still requires the Claude CLI terminal flow. End-to-end Electron UI behavior was not verified.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
