---
agent: coding
date: 2026-11-24
task: Add a pinned invideo CLI installer service, with tests, without wiring it into the app
flow: ops
result: done
review: n/a
---

# Invideo CLI installer service (not wired)

## Summary
Adds `createInvideoInstaller({ baseDir })` in `src/main/invideo-installer.js`. It installs the pinned `invideo@0.1.3` only into `<userData>/invideo-cli`, never globally, and reuses `scrubbedEnv` from `installer.js`. No IPC channel, setting or `index.js` wiring was added. A second pass added `--ignore-scripts` to the npm args, which reversed the first pass's decision to omit it.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/invideo-installer.js` | New service: `getState`, `refresh`, `install`, `cancel`, `subscribe`, `isRunning`; exports `locateTools`, `CappedLog`, `INVIDEO_VERSION`, status and error constants. `npm install` runs with `--ignore-scripts`. | Pinned, isolated invideo CLI install for the `video` agent's invideo engine. The flag matches `installer.js`. |
| `test/invideo-installer.test.js` | New, 10 `node:test` cases. The success case asserts `--ignore-scripts` in the spawn args. | Covers install args and state, prerequisites, npm failure and cleanup, timeout, cancel, log cap, relative `baseDir`, wrong version. |
| `docs/logic/flows/ops/installs.md` | New section on the invideo installer; sources and `updated` set. | Owner doc for installs. |

## Behaviour / API impact
none. No IPC channel, setting, env var or migration. The service has no caller in the app yet.

## Verification
not run. The change report did not include test or lint output.

## Follow-ups and risks
- Next step: IPC for state, install and cancel, then the UI. Until then the service is dead code in the running app.
- The first plan ran npm without `--ignore-scripts`. The final state includes the flag. Older notes that say otherwise are superseded by this report.
- The invideo engine still needs the user's explicit yes before install (see [video-production](../../logic/flows/video/video-production.md)). That consent step is not enforced by the service and must be added with the IPC.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
