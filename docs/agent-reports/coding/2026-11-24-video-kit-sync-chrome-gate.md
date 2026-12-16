---
agent: coding
date: 2026-11-24
task: Sync the installed video kit scripts, fix Chrome error hints, and add the mandatory check:quality gate and 3D fallback
flow: none
result: done
review: n/a
---

# Video kit sync, Chrome hints and quality gate

## Summary
The installed kit copy under `marketing/videos/_kit/scripts/` lagged the template, so it is re-synced from `backend/video-kit/scripts/`. Chrome error hints now point to `node scripts/ensure-chrome.js`, since `npx remotion browser ensure` ignores `--chrome-mode` in Remotion 4.0.546. The `video` prompt gains PART H (quality gate) and PART I (3D fallback) and a rewritten B0–B6 flow, and the orchestrator runs `check:quality --final` after each `video` reply.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `marketing/videos/_kit/scripts/check-quality.js`, `quality-lib.js` | Synced from `backend/video-kit/scripts/` | Installed copy lagged the template |
| `marketing/videos/_kit/scripts/chrome-lib.js`, `ensure-chrome.js` | Added (synced) | Kit Chrome handling |
| `backend/video-kit/scripts/chrome-lib.js` | `markKitReady` and `launch` hints say `node scripts/ensure-chrome.js` | `npx remotion browser ensure` ignores `--chrome-mode` |
| `backend/video-kit/scripts/ensure-chrome.js`, `remotion.config.ts`, `.kit-version` | Added or changed | Chrome handling |
| `src/main/prompts.js` | PART H, PART I, B0–B6 rewrite, `VIDEO_KIT.deps` | Quality gate, 3D fallback, kit sync flow |
| `src/main/video-quality-gate.js`, `src/main/orchestrator.js` | Mandatory `check:quality --final` after the video agent replies | Prompt alone not trusted |
| `electron-builder.yml` | `.kit-version` added to kit files | Ship the version marker |
| `test/prompts.test.js`, `test/video-kit-chrome.test.js`, `test/video-quality.test.js`, `test/video-spike-fallback.test.js` | Tests for the above | Coverage |

## Behaviour / API impact
- Prompt: `video` prompt text changed (PART H, PART I, B0–B6). `VIDEO_KIT_PACKAGE_JSON` no longer exists; the sync is a tar copy at B0 plus `npm ci` from the template lockfile (VIDEO_KIT export only).
- Orchestrator: runs `check:quality --final` after each `video` reply.
- Packaging: `electron-builder.yml` now includes `.kit-version`.
- No IPC channel, setting or env var was added.

## Verification
Not run in this docs pass. The coding agent's change summary gives no test results. Two tests in the quality suite were already failing before this work (see `docs/logic/flows/video/video-production.md`).

## Follow-ups and risks
- Decision: the quality gate is in the orchestrator (item 5), without a real-run study.
- Decision: item 10 (kit-drift warning in the release script) is docs only; no warning was added.
- Not verified: a packaged build including `.kit-version`; Chrome handling on a clean machine; the quality gate on a real render; 3D fallback on a real render.
- Copies in `marketing/videos/_kit/scripts/` can drift again; nothing checks them.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- Known gaps: [`logic/status/known-gaps.md`](../../logic/status/known-gaps.md)
- ADR (if any): none
- CHANGELOG: yes
