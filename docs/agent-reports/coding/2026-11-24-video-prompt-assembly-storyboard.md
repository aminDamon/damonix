---
agent: coding
date: 2026-11-24
task: Rewrite the video prompt's PART E (assembly) and add PART F (render rules) and PART G (storyboard, motion, final checklist)
flow: none
result: done
review: n/a
---

# Video prompt: assembly, render rules and storyboard

## Summary
The `video` agent prompt had an FFmpeg fallback section (PART E) that did not cover assembling Remotion scenes. PART E is rewritten as the assembly tool, and the "What you do" workflow is put in order. PART F (render rules) and PART G (storyboard, motion rules, beat-sync, final checklist) are added. The change is prompt text only.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/prompts.js` | `video` prompt: PART E rewritten as the FFmpeg fallback and assembly tool; "What you do" made an ordered list; PART F and PART G added | Remotion scenes needed a join step and a fixed render and storyboard process |

## Behaviour / API impact
Prompt text only. No new IPC channel, setting, env var or migration. `none`.

## Verification
- `test/prompts.test.js`: not run.
- Manual check of the prompt text: not run.

## Follow-ups and risks
- The prompt rules are not enforced by app code. Whether the agent follows PART F and PART G is unknown until a real run.
- Whether the `video` prompt runs `check:quality` before the final report is still open (see the flow doc).

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- ADR (if any): none
- CHANGELOG: yes
