---
agent: coding
date: 2026-11-24
task: Spike: render a real app component (AgentAvatar, AgentBadge) inside Remotion
flow: none
result: partial
review: unknown
---

# Remotion spike: real app component renders

## Summary
A spike Remotion project checks whether real renderer components can be rendered in Remotion. It registers `RealComponentSpike`, which renders the real `AgentAvatar` and `AgentBadge` through a relative import from `src/renderer/`. A hand render gives identical frame hashes across runs (about 48 s for 90 frames). Tailwind classes do not apply yet, so this is not a production path.

## Decision (REAL_COMPONENT)
Not recorded. `fallback-criteria.js` has not been run on a `results.json`, so the verdict is "not run". Until it is run, the spike is neither `REAL_COMPONENT` nor `SCREENSHOT_FALLBACK`.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `marketing/videos/real-component-spike/src/index.ts` | New. Entry point, registers the Remotion root. | Spike entry. |
| `marketing/videos/real-component-spike/src/Root.tsx` | New. Registers `RealComponentSpike` and `ScreenshotFallback`. | Spike composition and fallback composition. |
| `marketing/videos/real-component-spike/src/Spike.tsx` | New. Renders `AgentAvatar` and `AgentBadge` from `src/renderer/components/`. | Test the real component render. |
| `marketing/videos/real-component-spike/src/jsx.d.ts` | New. Loose types for `.jsx` imports. | Allow importing the renderer `.jsx` files. |
| `marketing/videos/real-component-spike/remotion.config.ts` | New. Webpack override that aliases `react` and `react-dom` to `_kit/node_modules`. | One React copy in the bundle. |
| `marketing/videos/real-component-spike/.gitignore` | New. Ignores `out/`. | Keep render output out of git. |

No source files changed in this run. The allowlist, `embedded-motion` rule, tests and fallback already existed.

## Behaviour / API impact
None. No app source, IPC channel, setting, migration or env var changed.

## Fallback and decision criteria
If the real-component route fails, the spike falls back to manual UI screenshots (`src/ScreenshotFallback.tsx`, `src/fallback-shots.ts`). `Root.tsx` registers both compositions; `fallback-criteria.js` decides which one to render. Any failure selects the fallback:
- build: render/bundle exit code must be 0;
- determinism: same frame rendered twice gives identical hashes (at least 2 hashes);
- mock limit: at most 3 mocked app modules and 60 lines of mock code;
- time-box: spike at most 120 min; `check:quality` fixed within 30 min;
- visual: key-frame SSIM against the approved reference at least 0.98.

Exit 0 is `REAL_COMPONENT`, exit 1 is `SCREENSHOT_FALLBACK`. Tests: `test/video-spike-fallback.test.js`.

The fallback activates only when `fallback-criteria.js` exits 1, meaning any one criterion fails. The criteria are defined only in `marketing/videos/real-component-spike/fallback-criteria.js`. In `src/Root.tsx`, the `ScreenshotFallback` composition sits next to `RealComponentSpike`; the render step picks one by the verdict, and `Root.tsx` does not decide. Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md).

## Verification
- Spike render, by hand: identical frame hashes across runs, about 48 s for 90 frames.
- `check:quality --static-only` on `marketing/videos/real-component-spike/src`: not run.
- Full `check:quality` with `out/spike-final.mp4` (the render with `music.wav` added; the bare spike render has no audio): not run.
- `fallback-criteria.js` verdict: not run.
- Time spent on the spike: unknown (no value in the earlier report).
- `npm test`: not run.

## Follow-ups and risks
- To close this report, record: the verdict, both `check:quality` results (findings if any), and the total spike minutes. Then run `node fallback-criteria.js results.json`.
- Phase 2: Tailwind classes do not apply to the rendered component. `framer-motion` and `window.api` components are untested.
- `__dirname` cannot be used in `remotion.config.ts`.
- The spike imports app code by relative path. Moving files in `src/renderer/` breaks the render.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md) (fallback paragraph, including `Root.tsx`)
- ADR (if any): none
- CHANGELOG: no (not written; the entry waits for the verdict)
