---
agent: coding
date: 2026-11-23
task: Add a pinned Remotion starter project under backend/video-kit and record the known gaps
flow: none
result: done
review: unknown
---

# Video kit: pinned Remotion starter project

## Summary
Added `backend/video-kit/`, a pinned Remotion 4.0.546 starter with shared config, theme, branded components and a starter `Promo` composition. `electron-builder.yml` now excludes its `node_modules` and `out` from `extraResources`, and `.gitignore` ignores `backend/video-kit/out/`. The kit is not yet usable from the app: its `.ts`/`.tsx` sources are not bundled, and the `video` agent prompt does not reference it.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `backend/video-kit/package.json`, `tsconfig.json`, `remotion.config.ts` | New project: Remotion 4.0.546, React 19.3.1, TypeScript 5.9.3, `@remotion/google-fonts`; scripts `studio`, `render`, `typecheck` | Pinned starter for video production |
| `backend/video-kit/src/config.ts`, `easing.ts`, `theme.ts` | Fixed FPS and resolutions, timings, 80% max text width, shared easing curves, palette, Vazirmatn font | One source for visual constants |
| `backend/video-kit/src/components/{Scene,SafeText,Transition,TitleCard,index}.tsx/ts` | Branded components. `SafeText` animates the whole phrase only, letter-spacing 0, auto RTL, 80% width cap | Consistent, RTL-safe text |
| `backend/video-kit/src/Root.tsx`, `index.ts` | Starter `Promo` composition (16:9, 6 s) with Persian and English title cards | Working example to copy |
| `electron-builder.yml` | Excludes `video-kit/node_modules` and `video-kit/out` from `extraResources` | Keep install and render folders out of the build |
| `.gitignore` | Ignores `backend/video-kit/out/` | Rendered output is not committed |

## Behaviour / API impact
none. No IPC channel, setting, migration or prompt change. Packaged builds do not include the `.ts`/`.tsx` sources (see follow-ups).

## Verification
not run

## Follow-ups and risks
- `electron-builder.yml` does not bundle the `.ts`/`.tsx` sources, so `backend/video-kit/` is missing from packaged builds. The filter needs a change before that works.
- The `video` agent prompt (`src/main/prompts.js`) does not reference `backend/video-kit/`. The agent still uses only `marketing/videos/_kit/`.
- Remotion and React versions are pinned by hand; nothing checks that they stay current.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- Known gaps: [`logic/status/known-gaps.md`](../../logic/status/known-gaps.md)
- ADR (if any): none
- CHANGELOG: yes
