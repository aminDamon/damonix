---
agent: coding
date: 2026-11-23
task: Add a quality check script for the video kit (static source rules and ffprobe media rules)
flow: none
result: done
review: n/a
---

# Video kit: quality check script

## Summary
Adds a CLI that checks video kit sources and rendered files against the kit's quality rules. Static rules scan the composition source. Media rules read ffprobe output for scene and final files. It is wired to `npm run check:quality` in `backend/video-kit/`. No app code, IPC or setting changed.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `backend/video-kit/scripts/quality-lib.js` | New. Static rules (linear, easing, transition, persian-text, component, format), ffprobe media rules (scene and final resolution, fps, codec, final audio), `vq-ignore` escape hatch. | Rule logic, testable without a render. |
| `backend/video-kit/scripts/check-quality.js` | New CLI: `--src`, `--kit`, `--final`, `--scenes`, `--allow-silent`, `--static-only`, `--ffprobe`, `--json`. Exit 0 pass, 1 findings, 2 usage error. | Entry point for the rules. |
| `backend/video-kit/package.json` | Added `check:quality` npm script. | Runs the CLI from the kit. |
| `test/video-quality.test.js` | New, 17 tests: each rule, the `vq-ignore` directive, mocked ffprobe media checks, CLI exit codes. | Covers the rules. |

## Behaviour / API impact
- No IPC channel, setting, env var (beyond the optional `FFPROBE_PATH` read by the script), migration or prompt change.
- ffprobe lookup order: `--ffprobe`, `FFPROBE_PATH`, `PATH`, then the kit's bundled `@remotion/compositor-*`.
- `vq-ignore: <rule>` on the same or previous line suppresses one rule for that line.

## Verification
- Tests: `test/video-quality.test.js` added (17 tests). Pass/fail result: unknown (not reported in the hand-off).
- Manual run of `npm run check:quality` against a real render: not run.

## Follow-ups and risks
- The `video` agent prompt does not reference the script yet, so agents do not run it.
- No copy step exists from `backend/video-kit/` to `marketing/videos/_kit/`, so the script checks only the kit in `backend/`.
- The `.ts`/`.tsx` sources are still not bundled in packaged builds (existing gap).

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- ADR (if any): none
- CHANGELOG: yes
