---
agent: coding
date: 2026-11-24
task: Rewrite the video agent profile comment and add tests for the kit, check:quality and the profile
flow: none
result: done
review: unknown
---

# Video agent: profile comment and tests

## Summary
The `video` agent profile comment in `src/main/agent-profiles.js` was rewritten to describe the three engines, the `_kit` copy, `check:quality` and the write scope `marketing/videos/`. Two test files were extended to cover the kit's compatibility with `VIDEO_KIT`, the `check:quality` script, the template files, the profile's tool scope and the prompt's write rules. Behaviour did not change.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/agent-profiles.js` | `video` profile comment rewritten (three engines, `_kit` copy, `check:quality`, write scope `marketing/videos/`) | The old comment did not match the kit and prompt |
| `test/video-quality.test.js` | Added: compatibility of `backend/video-kit/package.json` with `VIDEO_KIT`, the `check:quality` script entry, and the template files | Catch drift between the kit and the prompt's pinned versions |
| `test/agent-profiles.test.js` | Added: the `video` tool scope, its profile comment, and the prompt's write rules | Lock the profile's scope and documented rules |

## Behaviour / API impact
none (comment and tests only; no IPC, setting, migration or prompt text change).

## Verification
not run (no test run was reported with the change hand-off).

## Follow-ups and risks
- Known gap: the React and `@remotion/google-fonts` versions in `VIDEO_KIT.deps` (`src/main/prompts.js`) differ from `backend/video-kit/package.json`. Recorded in `docs/logic/status/known-gaps.md`.
- Known gap: the `video` prompt does not call `npm run check:quality`, and its render command does not match the kit's `src/index.ts` layout. Recorded in the same file.
- The new tests have not been run; run `test/video-quality.test.js` and `test/agent-profiles.test.js` before relying on them.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- Known gaps: [`logic/status/known-gaps.md`](../../logic/status/known-gaps.md)
- ADR (if any): none
- CHANGELOG: yes
