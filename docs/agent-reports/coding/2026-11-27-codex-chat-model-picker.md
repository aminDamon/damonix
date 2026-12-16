---
agent: coding
date: 2026-11-27
task: Enable Codex model selection from the chat and preserve Astra fallback models
flow: architecture
result: done
review: n/a
---

# Codex chat model picker and Astra models

## Summary
Codex users can open the model chip in chat and choose a model for `aminDamon`. The two Astra model IDs remain selectable when the Codex CLI catalog omits them, and an explicit choice is shown immediately even when a different model was previously observed.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/renderer/components/ProviderPanel.jsx` | Made the chat model chip open the picker and save selections. | Allow direct model selection in chat. |
| `src/shared/constants.js` | Added both Astra IDs to the Codex fallback catalog. | Keep the models available when `model/list` omits them. |
| `src/main/index.js` | Prioritized the explicit `aminDamon` choice in `MODELS_GET` labels. | Reflect a user's selection immediately. |
| tests and test support | Covered both Astra IDs, picker behavior, and IPC selection. | Verify catalog, resolution, and UI behavior. |

## Behaviour / API impact
`MODELS_SET_CHOICE` is used by the chat picker. `MODELS_GET` distinguishes the explicit picker choice from the observed running Codex model for display.

## Verification
Not run in this docs pass; the change summary reports the relevant unit and Electron tests.

## Follow-ups and risks
none

## Docs updated
- Logic doc: [`logic/architecture/models-and-effort.md`](../../logic/architecture/models-and-effort.md)
- ADR (if any): none
- CHANGELOG: yes
