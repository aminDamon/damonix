---
agent: coding
date: 2026-11-24
task: Remotion spike Tailwind and SSIM checks, invideo agent env, MCP prompt fix, test-store no-op fix, and the release plan gate (item 10 code)
flow: ops
result: partial
review: n/a
---

# Remotion spike Tailwind and SSIM, invideo env, release plan gate

## Summary
The real-component spike gains a Tailwind canary built before render (solution B) and a JS SSIM visual check against an approved reference. The `video` agent gets the invideo CLI path through `agentEnv()`. The `video` prompt no longer describes a nonexistent MCP register button. Publishing is blocked unless `REMOTION_PLAN_CONFIRMED` is set. Items 5, 9 and the docs part of 10 remain open.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/invideo-installer.js` | New `agentEnv()`: `DAMON_INVIDEO_BIN`, plus `.bin` on `PATH` once installed | Item 8 |
| `src/main/index.js` | `manager.agentEnv('video')` returns `invideoInstaller.agentEnv()` | Item 8 |
| `src/main/prompts.js` | A4: removed the nonexistent "Register MCP" button | The user runs `claude mcp add` |
| `src/main/test-store.js` | `_mutateOnce`: a no-op mutation does not bump `updatedAt` or write | Fixes the setScriptRun test |
| `scripts/check-remotion-plan.js` (new), `scripts/publish-update.sh` | Gate needs `REMOTION_PLAN_CONFIRMED=<plan>`; `DRY_RUN=1` warns only | Item 10 code |
| `marketing/videos/real-component-spike/scripts/` | New `build-video-css.js`, `check-tailwind-canary.js`, `visual-lib.js`, `compare-reference.js` | Tailwind canary, SSIM |
| `marketing/videos/real-component-spike/src/` | `TailwindCanary.tsx` (new), `Root.tsx` registers it, `jsx.d.ts` declares `*.css`, `video.css` (generated, committed) | Tailwind canary |
| `marketing/videos/real-component-spike/fallback-criteria.js` | `MIN_VISUAL_SSIM` 0.98, `visualSimilarity`, Chrome-version warnings, `warnings` in result | Visual check |
| `test/video-spike-visual.test.js`, `test/remotion-plan-gate.test.js` (new) | Tests | Coverage |
| `test/video-spike-fallback.test.js`, `test/prompts.test.js`, `test/invideo-installer.test.js`, `test/scraper.test.js` | Updated | Follow the changes |

## Behaviour / API impact
- Env: `DAMON_INVIDEO_BIN` is passed to the `video` agent once the CLI is installed. `REMOTION_PLAN_CONFIRMED` is read by `scripts/publish-update.sh`.
- Prompt: `video` prompt A4 text changed (no MCP register button).
- No IPC channel, setting or migration was added.

## Verification
Not run: the change summary gives no test results. Test files are listed above.

## Follow-ups and risks
- Decisions: Tailwind solution B (pre-render CSS), Tailwind not yet a kit dependency; JS SSIM instead of FFmpeg (bundled FFmpeg lacks `ssim`); `reference.json` needs `approved: true`; no MCP register button (user runs `claude mcp add`); release gate blocks without `REMOTION_PLAN_CONFIRMED`; spike may move out of `marketing/videos/real-component-spike` if it becomes official.
- Open: item 5 (real multi-run verification of the `check:quality` gate bypass) is pending user approval.
- Open: item 9 (Remotion license / ADR doc) is not written.
- Open: the docs part of item 10 is not done.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md), [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md), [`logic/flows/ops/auto-update.md`](../../logic/flows/ops/auto-update.md)
- Known gaps: [`logic/status/known-gaps.md`](../../logic/status/known-gaps.md)
- ADR (if any): none
- CHANGELOG: yes
