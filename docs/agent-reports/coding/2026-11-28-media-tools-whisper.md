---
agent: coding
date: 2026-11-28
task: Add stock footage search/download, ElevenLabs transcription, local Whisper captions and kit v3 presets for the video agent
flow: none
result: done
review: n/a
---

# Media tools (stock, transcription) and local captions

## Summary
The video agent gets a local `damon_media` MCP server for stock search and download and for ElevenLabs transcription. Keys are stored encrypted by the app, and the agent sees only a local bridge URL and token. Captions can run locally through whisper.cpp inside the kit, with consent, and kit v3 adds `cinematic` and `pop` presets.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/media-tools.js` | New: stock search and download, ElevenLabs `scribe_v2` transcription, with path, host and size limits | Core media operations |
| `src/main/media-service.js` | New: encrypted `mediaKeys` setting and local bridge | Keys stay out of the agent |
| `backend/stock/damon-media-mcp.js` | New: MCP server `damon_media` (`stock_search`, `stock_download`, `transcribe_audio`) | Exposes the tools to agents |
| `src/main/index.js`, `preload.js`, `src/shared/constants.js` | IPC `media-keys:status/save/remove/open-site`, `mediaMcpFile`, video env, bridge start and stop | Renderer and agent wiring |
| `src/main/agent-manager.js`, `agent-profiles.js`, `providers/claude-runtime.js` | `mediaMcp` flag for `video` in Claude and Codex, only when a key is saved | Attach server conditionally |
| `src/main/prompts.js` | PART J (stock), K (motion), L (captions); Whisper install with consent; audio upload exception; new `VIDEO_KIT.deps` entry | Agent instructions |
| `src/main/agent-catalog.js`, `agent-skills.js`, `skill-proposals.js`, `scripts/build-skill-manifest.js` | `bundled` skill type; two skills in the video catalog; no auto-install proposals for bundled skills | Skills ship with the app |
| `backend/skills/remotion-motion-library/SKILL.md`, `backend/skills/caption-styling/SKILL.md` | New skill files (product content) | Bundled skills |
| `src/renderer/components/MediaKeysCard.jsx`, `AgentProfileModal.jsx` | Key card in the video MCP tab | Key entry UI |
| `backend/video-kit/src/components/*.tsx`, `captionPages.ts`, `words.ts`, `index.ts`, `easing.ts`, `config.ts` | `cinematic` and `pop` easings; presets and caption pages | Kit v3 |
| `backend/video-kit/scripts/transcribe-whisper.js`, `captions-lib.js` | Local whisper.cpp 1.5.5 (default `medium`) in `_kit/whisper.cpp` | Local captions |
| `backend/video-kit/scripts/quality-lib.js` | Each `CinematicTransition` preset counts as one transition type; messages updated | Quality gate matches presets |
| `backend/video-kit/package.json`, `package-lock.json`, `.kit-version` | `@remotion/install-whisper-cpp@4.0.546`; kit version 3 | Pinned dependency |
| `electron-builder.yml`, `.gitignore` | Package `SKILL.md` files; ignore `whisper.cpp` | Packaging |
| `test/media-service.test.js`, `test/video-kit-captions.test.js`, agent-skills, agent-profiles, prompts tests | New coverage of the new behaviour | Tests |

## Behaviour / API impact
- **IPC:** `media-keys:status`, `media-keys:save`, `media-keys:remove`, `media-keys:open-site`; `mediaMcpFile`.
- **Settings:** `mediaKeys` (encrypted).
- **Env (video agent only):** `DAMON_MEDIA_URL`, `DAMON_MEDIA_TOKEN`.
- **MCP:** `damon_media` with `stock_search`, `stock_download`, `transcribe_audio`; attached only when at least one key is saved.
- **Skill type:** new `bundled`, not downloaded.
- **Dependencies:** `@remotion/install-whisper-cpp@4.0.546`; whisper.cpp 1.5.5 at install time.

## Verification
not run (the new tests were written but not executed in this docs pass; the coding agent's run was not recorded in the CHANGES list).

## Follow-ups and risks
- Stock and transcription calls and the Whisper path have not been run end to end.
- Bundled skills are not yet checked in a packaged build.
- Whisper installation needs a real machine check (network, disk, consent flow).
- `damon_media` depends on keys the user saves; without them the tools are absent by design.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- Logic doc: [`logic/architecture/agents.md`](../../logic/architecture/agents.md) (video row)
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md) (sources)
- ADR (if any): none
- CHANGELOG: yes
