---
agent: coding
date: 2026-11-23
task: Video agent uses invideo, then Remotion, then FFmpeg, with a shared Remotion kit and consent by question
flow: none
result: done
review: unknown
---

# Video agent: engine order, Remotion kit, consent by question

## Summary
The `video` prompt now tries invideo, then Remotion, then FFmpeg, and never installs a tool without an explicit yes. Remotion is a single shared kit at `marketing/videos/_kit/` with pinned versions. The consent flow uses `WHY_QUESTION` because the app has no `INSTALL_REQUEST` handler.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/prompts.js` | New exported `VIDEO_KIT` and `VIDEO_KIT_PACKAGE_JSON`. The `video` prompt gets the engine order, the consent rule, and PART B (Remotion kit: `.kit-ready` check, Node/npm check, ask first, pinned `package.json`, install and Chromium only in `marketing/videos/_kit/`, render and ffprobe commands, deterministic animation). `INSTALL_REQUEST` blocks replaced by `WHY_QUESTION`. PART D adds Remotion bitrate and Persian font/RTL rules. Hard rules allow only these installs. | Add Remotion as a second engine and remove a consent path the app cannot handle |
| `test/prompts.test.js` | Updated the invideo test and added a test for the Remotion kit | Cover the new prompt rules |

## Behaviour / API impact
- Prompts only. No IPC channel, setting, migration or env var was added.
- The consent flow is `WHY_QUESTION`, which the app already shows as a dialog.
- The `video` profile row in `docs/logic/architecture/agents.md` was outdated (FFmpeg on PATH); it now links to the new flow doc.

## Verification
Test file updated. Test run result not reported to docs: unknown.

## Follow-ups and risks
- Run `test/prompts.test.js` to confirm the updated and new cases pass.
- Kit versions are pinned by hand; nothing checks them for updates.
- The render and install steps run in the agent, not in app code, so only the prompt text is tested.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md) (new), [`logic/architecture/agents.md`](../../logic/architecture/agents.md), [`logic/README.md`](../../logic/README.md)
- ADR (if any): none (not a design decision that needs one)
- CHANGELOG: yes
