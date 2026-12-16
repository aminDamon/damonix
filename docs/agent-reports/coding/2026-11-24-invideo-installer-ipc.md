---
agent: coding
date: 2026-11-24
task: Wire the invideo installer to IPC and preload, and verify the installed CLI with --version
flow: ops
result: done
review: n/a
---

# Invideo installer: IPC, preload and version check

## Summary
The invideo installer now has IPC handlers in `src/main/index.js` and is exposed to the renderer as `damon.invideo` in `src/main/preload.js`. After install, the service runs `--version` to confirm the pinned version and returns specific error codes on failure. The modal and UI for install are not built yet.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/invideo-installer.js` | Verifies the install with `--version`; adds new error codes. | Confirms the installed CLI matches the pin. |
| `src/main/index.js` | Creates the service instance; handlers for `invideo:state`, `invideo:install`, `invideo:cancel`; emits `invideo:changed`. | Makes the service reachable from the renderer. |
| `src/main/preload.js` | Exposes `damon.invideo`. | Renderer access, same pattern as `install:*`. |
| `test/invideo-installer.test.js` | 16 cases (was 10). | Covers the version check and its error codes. |
| `docs/logic/flows/ops/installs.md` | Section rewritten: IPC and verify described; "not wired" removed. | Doc now matches the code. |

## Behaviour / API impact
- New invoke channels: `invideo:state`, `invideo:install`, `invideo:cancel`.
- New event: `invideo:changed`.
- New preload surface: `damon.invideo`.
- Channels are not registered in `src/shared/constants.js`, the same as `install:*`.
- No setting, env var or migration.

## Verification
not run. The change summary did not include test or lint output.

## Follow-ups and risks
- The install modal and UI are not built. Until they exist, the renderer has no way to start an install.
- The `WHY_QUESTION` consent step is still required before any install. Confirm it is enforced in the UI, not only in the service.
- Channel names are not in `src/shared/constants.js`. Consider moving them there so they are not typo-prone.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
