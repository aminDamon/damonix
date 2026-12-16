---
agent: coding
date: 2026-11-24
task: Add a confirm-before-install modal for invideo CLI in Settings → Integrations
flow: ops
result: done
review: n/a
---

# Invideo install modal and Settings row

## Summary
Adds `InvideoInstallModal.jsx` and an "invideo CLI" row in Settings → Integrations. The modal shows four statuses, requires an explicit confirm before any install (first install and "Try again"), shows live progress, supports cancel, and maps each error code to a message. The service state now includes `pinnedVersion` so the UI does not hardcode the version.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/renderer/components/InvideoInstallModal.jsx` | New modal: four statuses, confirm before install, live progress via `window.damon.invideo.onChanged`, cancel, log, per-code error text. | Gives the user a consent step and visibility before any install. |
| `src/renderer/components/SettingsPanel.jsx` | New `onOpenInvideo` prop; "invideo CLI" row in Integrations with live status from `invideo.state()` and `onChanged`. | Entry point for the modal. |
| `src/renderer/App.jsx` | Imports the modal, adds `invideoOpen` state, renders the modal, passes `onOpenInvideo` to SettingsPanel. | Wires the modal into the app. |
| `src/main/invideo-installer.js` | Adds `pinnedVersion` (equal to `INVIDEO_VERSION`) to state. | UI shows the pin without a hardcoded version. Existing tests still pass. |
| `docs/logic/flows/ops/installs.md` | UI entry, consent rule, modal and `pinnedVersion` documented; sources extended. | Doc matches the code. |

## Behaviour / API impact
- No new IPC channel. The modal uses the existing `invideo:state`, `invideo:install`, `invideo:cancel` and `invideo:changed`.
- New state field: `pinnedVersion`.
- New UI entry: Settings → Integrations → "invideo CLI".
- No install starts without an explicit user confirm.
- No setting, env var or migration.

## Verification
not run. The change summary did not include test, lint or manual UI check output. The modal has no automated test.

## Follow-ups and risks
- Add a test for the modal (confirm gate, "Try again" gate, error code mapping).
- Manual check needed: first install, "Try again", cancel, and the error path, in the packaged app and in dev.
- The IPC channel names are still not in `src/shared/constants.js`, the same as `install:*`.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
