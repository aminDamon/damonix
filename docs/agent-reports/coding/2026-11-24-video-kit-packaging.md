---
agent: coding
date: 2026-11-24
task: Bundle the video kit in packaged builds, expose it to the video agent via DAMON_VIDEO_KIT, and add a copy step on first use
flow: none
result: done
review: n/a
---

# Video kit: packaging and first-use copy

## Summary
The video kit sources (`backend/video-kit/`) are now included in the packaged app through the `extraResources` filter. The main process sets `DAMON_VIDEO_KIT` to the kit template path (packaged or dev), next to `DAMON_SCRAPER_PY`. The `video` prompt gained step B0, which copies the template into `marketing/videos/_kit` on first use without overwriting and without `node_modules` or `out`. Two tests cover the prompt wiring and the builder patterns.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `electron-builder.yml` | Added `**/*.ts` and `**/*.tsx` to the `extraResources` filter for the video kit. | The kit sources were not packaged. |
| `src/main/index.js` | Sets env var `DAMON_VIDEO_KIT` to the video-kit template path (packaged or dev). | The prompt needs a path to copy from. |
| `src/main/prompts.js` | `video` prompt PART B, new step B0: copy from `$DAMON_VIDEO_KIT` to `marketing/videos/_kit` on first use; no overwrite; skip `node_modules` and `out`. | Gives the agent a kit without a manual copy. |
| `test/prompts.test.js` | Two tests: the video prompt references `DAMON_VIDEO_KIT` and step B0; `electron-builder.yml` has the `.js`/`.ts`/`.tsx`/`.json` patterns and excludes `video-kit/node_modules` and `video-kit/out`. | Guards the wiring. |

## Behaviour / API impact
- New env var: `DAMON_VIDEO_KIT` (set by `src/main/index.js`, read by the `video` agent via the prompt).
- Prompt change: `video` PART B step B0 (copy on first use).
- No IPC channel, setting or migration change.

## Verification
- `test/prompts.test.js`: two tests added. Pass/fail result: not run (not reported in the hand-off).
- Real packaged build (`electron-builder`) to confirm `resources/backend/video-kit` contents: not run.

## Follow-ups and risks
- Manual follow-up: run a packaged build and confirm `resources/backend/video-kit` holds the sources (recorded in `docs/logic/status/known-gaps.md`).
- The email MCP bundling gap in `CLAUDE.md` was not changed by this work; it was not verified as resolved.
- Whether the prompt runs `check:quality` is not covered by this change.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- Status: [`logic/status/known-gaps.md`](../../logic/status/known-gaps.md)
- ADR (if any): none
- CHANGELOG: yes
