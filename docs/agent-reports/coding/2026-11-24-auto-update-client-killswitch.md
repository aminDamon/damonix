---
agent: coding
date: 2026-11-24
task: Rewrite the Electron auto-update client (status IPC, banner, kill switch, policy) and add server kill switch and rollback test
flow: ops
result: done
review: unknown
---

# Auto-update client: kill switch, status UI, runbook

## Summary
`src/main/auto-update.js` is rewritten as a controller (`check`, `install`, `getStatus`, `stop`) with an HTTPS-only, Windows-only policy and a client kill switch. The native dialog is removed. The renderer gets `update:*` IPC, a banner and a Settings section. The server gets a kill switch (`disable|enable`) and an end-to-end rollback test.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/auto-update.js` | Rewritten. HTTPS-only feed (loopback http only with `DAMON_UPDATE_DEV=1`), Windows only, kill switch (`DAMON_UPDATE_DISABLED=1` or `<userData>/update-disabled`), `allowDowngrade=true`, startup delay and jitter, 6 h interval with jitter, file log, silent auto-failures, `quitAndInstall` only from `install()`. | Controlled policy and visible status. |
| `src/main/index.js` | `setupAutoUpdate(send)`, `dialog` removed; handlers for `update:status`, `update:check`, `update:install`. | IPC to renderer. |
| `src/shared/constants.js` | `UPDATE_STATUS`, `UPDATE_CHECK`, `UPDATE_INSTALL`. | IPC names. |
| `src/main/preload.js` | `window.damon.update.{status, check, install, onStatus}`. | Renderer access. |
| `src/renderer/components/UpdateBanner.jsx` | New banner: progress, Restart & install, dismiss per state and version. | Show update state. |
| `src/renderer/App.jsx` | Update status state and banner wiring. | Show the banner. |
| `src/renderer/components/SettingsPanel.jsx` | Updates section: status text and "Check for updates". | Manual check. |
| `server/src/update-routes.js` | Kill switch: `UPDATES_DISABLED` file makes `latest.yml` and `win/*` return 404 with `x-damon-updates: disabled` on both mounts. `archive/*` unaffected. | Stop new updates without breaking rollback. |
| `server/scripts/archive-update.js` | `disable` and `enable` commands; exports `disableUpdates`, `enableUpdates`, `KILL_FILE`. | Operator control. |
| `server/test/update-routes.test.js` | End-to-end rollback test (CLI archive and rollback, feed, installer download) and kill-switch test. | Cover the runbook. |
| `test/auto-update.test.js` | New client tests: URL policy, platform, kill switch, flags, silent failure, manual error, install flow, log file. | Cover the controller. |
| `test/hardening.test.js` | Old `setupAutoUpdate` test and import removed. | Replaced by the new test file. |

## Behaviour / API impact
- New IPC channels: `update:status` (push), `update:check`, `update:install`.
- New env vars: `DAMON_UPDATE_DEV=1` (loopback http feed, development only) and `DAMON_UPDATE_DISABLED=1` (client kill switch).
- New client file: `<userData>/update-disabled` (kill switch) and `<userData>/logs/update.log`.
- New server commands: `archive-update.js disable|enable`.
- Status shape: `{state, version?, percent?, error?, reason?}`.
- No migration. The native update dialog is removed.

## Verification
Not run in this hand-off. No test output is recorded for `test/auto-update.test.js`, `server/test/update-routes.test.js` or `test/hardening.test.js`. No live release was made.

## Follow-ups and risks
- **Not code-signed:** the Windows installer is unsigned. Trust rests on HTTPS and sha512 from the update server. SmartScreen warnings are expected for public distribution.
- **Scope:** Windows only. No macOS or Linux update path. No certificate pinning.
- **Kill switch limit:** it does not stop an update that is already downloaded; that installs on quit or on "Restart & install". Stopping it needs a rollback and a newer release.
- Runbook order: archive the old version BEFORE uploading the new one.

## Docs updated
- Logic doc: [`logic/flows/ops/auto-update.md`](../../logic/flows/ops/auto-update.md)
- Known gaps: [`logic/status/known-gaps.md`](../../logic/status/known-gaps.md)
- ADR (if any): none
- CHANGELOG: yes
