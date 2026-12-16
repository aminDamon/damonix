---
agent: coding
date: 2026-11-24
task: Remotion spike: decide real component, add embedded-scope and embedded-motion rules
flow: none
result: done
review: unknown
---

# Remotion spike: real component decision and quality rules

## Summary
The real-component route is the final decision for the Remotion spike. `fallback-criteria.js` gives `REAL_COMPONENT`. The spike scene is now wrapped in the kit's `Scene` and `Transition`, and the quality check gained the `embedded-scope` rule and a wider `embedded-motion` rule (three.js `useFrame` and `Clock`). This supersedes the "not run" verdict in the earlier report of the same day.

## Decision (REAL_COMPONENT)
- Verdict: `REAL_COMPONENT`, from `fallback-criteria.js`.
- Re-render: 2m56s, exit 0.
- Determinism: not re-hashed in this run. The earlier frame-hash result stands as recorded in the logic doc.
- Screenshot fallback is kept in the project but is not used.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `backend/video-kit/scripts/quality-lib.js` | New `embedded-scope` rule: real components only from `<src>/embedded/`, inside a kit `Scene` that also holds a kit `Transition`. `embedded-motion` also bans three.js `useFrame` and `Clock` (any namespace alias, named or aliased imports from `'three'`). `findTags` returns `end`. | Keep real components deterministic and inside kit timing. |
| `backend/video-kit/scripts/check-quality.js` | Header comment lists `embedded-motion`, `embedded-scope` and the `embedded/` policy. | Document the rules. |
| `marketing/videos/real-component-spike/src/Spike.tsx` | Scene wrapped in kit `Scene` and `Transition` in and out. | Satisfy `embedded-scope`. |
| `marketing/videos/real-component-spike/src/Root.tsx` | Shares `SPIKE_FRAMES` with `Spike.tsx`. | One source for composition length. |
| `marketing/videos/real-component-spike/fallback-criteria.js` | `PHASE3_3D_POLICY` and an optional `threeD` flag: `check:quality` must pass outright, otherwise `3d-quality` selects the fallback. Comment lists the exact `check:quality` commands and why `--allow-silent` is permanent for the spike. | Make the 3D route decision mechanical. |
| `test/video-quality.test.js` | About 25 tests for the allowlist, `embedded-scope`, `embedded-motion`, and a spike directory check. Two `MOTION` cases for aliased namespace Clock and named/aliased Clock import. | Cover the new rules. |
| `test/video-spike-fallback.test.js` | Phase 3 (3D) test. | Cover `threeD`. |

`ScreenshotFallback` (`Root.tsx` composition) is unchanged.

## Behaviour / API impact
None. No app source, IPC channel, setting, migration or env var changed.

## Verification
- `check:quality --static-only` on the spike `src`: exit 0.
- Full `check:quality` with ffprobe on the silent `spike.mp4`: exit 0 only with `--allow-silent`; exit 1 on the audio rule without it.
- Re-render: 2m56s, exit 0.
- `fallback-criteria.js` verdict: `REAL_COMPONENT`.
- Test suites: two tests fail. They are unrelated to this change and were already failing. Their names are not in the change summary, so they are not listed here. Overall `npm test` result: not recorded.
- `marketing/videos/_kit/scripts/quality-lib.js` is an older copy and was not synced: not run.

## Follow-ups and risks
- `stripComments` keeps string contents, so a literal `"Date.now()"` inside `embedded/` is flagged. Known limitation.
- Determinism needs a fresh frame-hash run before the spike result is treated as current.
- Phase 2 items (Tailwind, `framer-motion`, `window.api` components) are still untested.
- Keep `--allow-silent` for the spike only. Do not use it for delivered videos with audio.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md) (spike decision, `embedded-scope`, `embedded-motion`, known limitations)
- ADR (if any): none. Recorded as a decision in the logic doc, not an ADR.
- CHANGELOG: yes
