---
agent: coding
date: 2026-11-28
task: Make the video agent more creative (stronger model, relaxed taste rules in prompt and quality gate, Creative Director step)
flow: video
result: done
review: n/a
---

# Creative video agent

## Summary
The video agent was on `claude-sonnet-5`/medium, its prompt and quality gate enforced taste rules as hard errors, and it wrote the scenario in the same step as the render code. It now runs Opus 5.5/high with a router floor, taste rules are recommendations in both the prompt and `check:quality`, and a Creative Director step (PART G0) runs before the storyboard. Technical and safety rules are unchanged.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/agent-profiles.js` | `video`: `claude-opus-5-5`, effort `high` | Stronger default model |
| `src/shared/constants.js` | `AUTO_PICK.claude.floor.video = [opus-5-5, fable-5-2]` | Router cannot move video to sonnet/haiku |
| `src/main/orchestrator.js` | `applyPick` honors the floor (also with an enabled-model list) | Mechanical guard, not only prompt text |
| `src/main/prompts.js` | Router VIDEO rule; video PART G0 (Creative Director); PART G/K taste rules made recommendations; PART H rule list; workflow steps | Creative freedom, separate creative step |
| `src/main/providers/anthropic-runtime.js` | Opus 5.5 $4/$20, Fable 5.2 $8/$40, explicit cache-read prices | Prices were wrong (Fable $1/$5, Opus 5.5 $5/$25) |
| `backend/video-kit/scripts/quality-lib.js` | Removed `linear` and `transition` rules; `easing` only flags unknown `EASE.*`; CSS motion is `css-motion` | Gate aligned with the prompt |
| `backend/video-kit/scripts/check-quality.js` | Header rule list | Docs in the script |
| `backend/video-kit/.kit-version` | 3 -> 4 | Installed `_kit` copies pick up the new gate |
| `test/*.test.js` | video-quality, video-kit-captions, prompts, orchestrator, agent-profiles | New rules covered; technical-rule tests unchanged |

## Decisions
- Raw text tags (`<p>`, `<span>`) stay a `component` error: `SafeText` provides auto-RTL, letter-spacing 0, the 80% width cap and whole-phrase animation for Persian.
- 3D stays disabled (`PHASE3_3D_POLICY.ENABLED: false`): the kit has no `three`/`@remotion/three`, WebGL in headless Chrome needs software GL, and the reopen condition requires a spike and an ADR.
- The effort pick for video is not floored. The router prompt asks for high.

## Verification
- `claude -p --model claude-fable-5-2` and `--model claude-opus-5-5 --effort high`: both accepted by the CLI (`canonicalModel` matched); the Fable cost matched $8/$40 with $0.20 cache reads.
- `node --test test/`: 675/675 passed.

## Follow-ups
- Existing `_kit` installs re-sync on the next video task and ask again before `npm ci` (kit v4).
- `backend/video-kit/src/easing.ts` still says "Do not inline Easing.* elsewhere" in a comment. It was left unchanged to avoid touching kit source.
