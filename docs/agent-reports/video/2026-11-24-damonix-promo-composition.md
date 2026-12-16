---
agent: video
date: 2026-11-24
task: Damonix promo video as a Remotion composition with screenshots and synthesized music
flow: none
result: done
review: skipped
---

# Damonix promo video composition

## Summary
Added the first per-video Remotion project, `marketing/videos/damonix-promo/`, with a `DamonixPromo` composition built only from the kit's `Scene`, `SafeText` and `Transition`. Screenshots are cropped to the studio area, and the music is regenerated with an FFmpeg filter graph because invideo was unavailable. The project lives outside the kit and imports it by relative path, since the video agent may only write under `marketing/videos/`.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `marketing/videos/damonix-promo/src/index.ts` | New Remotion entry point | Per-video project |
| `marketing/videos/damonix-promo/src/Root.tsx` | Registers `DamonixPromo` | New composition |
| `marketing/videos/damonix-promo/src/Promo.tsx` | Scenes from kit components; black/gold palette set locally | Promo content without changing the kit theme |
| `marketing/videos/damonix-promo/public/` | Three cropped screenshots and `music.wav` | Assets; chat panels cropped out to avoid private data |
| `marketing/videos/damonix-promo/music.filter` | FFmpeg filter graph that regenerates the music | Reproducible music when invideo is unavailable |
| `marketing/videos/damonix-promo/node_modules` | Windows junction to `backend/video-kit/node_modules` | Lets a project outside the kit resolve `remotion` |

## Behaviour / API impact
none. No source code, IPC channel, setting, env var or prompt changed. The kit itself is unchanged.

## Verification
not run. The change summary reports no render, `check:quality` or test run.

## Follow-ups and risks
- Render result and `check:quality --src marketing/videos/damonix-promo/src` result are not recorded.
- Remotion's Chromium download can time out on this machine. Workaround: `--browser-executable` with the local Chrome and `--chrome-mode=chrome-for-testing`.
- The installed FFmpeg needs `-/filter_complex <file>`; `-filter_complex_script` does not work.
- The `node_modules` junction is specific to this Windows machine.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- ADR (if any): none. The layout and workarounds are recorded in the flow doc, not as an ADR.
- CHANGELOG: yes
