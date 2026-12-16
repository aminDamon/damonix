---
agent: coding
date: 2026-11-24
task: Make the invideo modal gate and error mapping unit-testable, and register invideo IPC names in constants
flow: ops
result: done
review: n/a
---

# Invideo modal: testable helpers and IPC constants

## Summary
`InvideoInstallModal.jsx` now exports its pure helpers (`canStartInstall`, `errorText`, `ERROR_TEXT`) so their logic can be tested. A new test covers the confirm gate, "Try again", and the error-code mapping, including the generic fallback. `src/shared/constants.js` registers the four invideo IPC names under `IPC`, matching the raw strings already used in `index.js` and `preload.js`. Component behaviour is unchanged. No test tooling was added, so rendering is not tested.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/renderer/components/InvideoInstallModal.jsx` | Exports `canStartInstall`, `errorText`, `ERROR_TEXT`. Component unchanged. | Lets the gate and error mapping be tested without a JSX loader. |
| `test/invideo-install-modal.test.js` | New. Tests the confirm and "Try again" gate, and the error-code mapping with the generic fallback. Helpers are read from the `.jsx` text and run with `vm`. | Covers the consent rule and the error text. |
| `src/shared/constants.js` | Adds `INVIDEO_STATE`, `INVIDEO_INSTALL`, `INVIDEO_CANCEL`, `INVIDEO_CHANGED` to `IPC`. | Names the existing `invideo:*` channels in one place. No behaviour change. |
| `docs/logic/flows/ops/installs.md` | IPC registration and modal test coverage updated; sources extended. | Doc matches the code. |

## Behaviour / API impact
- No new channel and no behaviour change. The four `IPC` constants have the same string values as before.
- No setting, env var or migration.

## Verification
not run. The change summary did not include test output, and the modal has no rendering test. The new test file was not run in this session.

## Follow-ups and risks
- The `vm`-based test reads `.jsx` source text. A refactor of the helpers can break it without a runtime error. Consider moving the helpers into a plain `.js` module.
- Rendering is not tested. Manual checks remain: first install, "Try again", cancel, error path.
- `install:*` channels are still not registered in `IPC`; only the invideo names are.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
