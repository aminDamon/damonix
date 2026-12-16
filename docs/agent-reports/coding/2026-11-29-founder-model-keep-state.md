---
agent: coding
date: 2026-11-29
task: Replace the "set model and effort on every route" rule with "keep the current state, change only for a justified upgrade", and log model/effort swaps
flow: architecture
result: done
review: n/a
---

# Founder model and effort: keep current state, log swaps

## Summary
Founder mode asked aminDamon to pick a model and effort on every route, which caused needless swaps of running employees. The rule is now to keep the current setting and change it only for a justified upgrade. A saved chat choice is cleared when the employee's default changes or when he is fired. Every model/effort swap is now logged as a `specSwap` event.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/founder-prompts.js` | "Model/effort on every route" rule replaced by "keep current state, change only for a justified upgrade". The reply JSON template was aligned. | Stop unnecessary swaps. |
| `src/main/founder-runtime.js` | Company block text fixed; each employee's current model/effort added. A saved chat choice is cleared on default change or firing. | aminDamon sees the current setting before deciding. |
| `src/main/agent-manager.js` | `specSwapCount` counter, `_noteSpecSwap` and a `specSwap` event. `_retireForSpecChange` now returns its result. | Makes each swap observable. |
| `src/main/index.js` | `specSwap` events are appended to `userData/model-swaps.jsonl`. The task-budget hint no longer asks for a pick on every route. | Persistent swap log; removes the per-route instruction. |
| `test/agent-resume.test.js` | Test for the swap log. | Covers `specSwap` logging. |
| `test/founder-mode.test.js` | Tests for default preservation, current-state display, and clearing a stale saved choice. | Covers the new rule. |

## Behaviour / API impact
- Behaviour change: aminDamon no longer picks a model/effort on every route; an unchanged setting stays. A saved chat choice disappears when the employee's default changes or he is fired.
- New event `specSwap` and new file `userData/model-swaps.jsonl` (append-only log). No new IPC channels, settings or migrations.
- Logic docs: [`logic/flows/founder/founder-mode.md`](../../logic/flows/founder/founder-mode.md), [`logic/architecture/models-and-effort.md`](../../logic/architecture/models-and-effort.md).

## Verification
not run (the docs pass does not execute the suite; the new tests were not executed here).

## Follow-ups and risks
- Run `test/founder-mode.test.js` and `test/agent-resume.test.js` on the next full run.
- Check that `model-swaps.jsonl` does not grow without limit in long-running installs.

## Docs updated
- Logic doc: [`logic/flows/founder/founder-mode.md`](../../logic/flows/founder/founder-mode.md), [`logic/architecture/models-and-effort.md`](../../logic/architecture/models-and-effort.md)
- ADR (if any): none
- CHANGELOG: yes
