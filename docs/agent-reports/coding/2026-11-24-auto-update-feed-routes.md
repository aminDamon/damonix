---
agent: coding
date: 2026-11-24
task: Auto-update feed served under the server origin and /updates, with archive and rollback
flow: ops
result: done
review: unknown
---

# Auto-update feed: /updates prefix, archive and rollback

## Summary
The server's update routes now answer under both `''` and `/updates`, for both the `win` and `archive` folders. This lets `DAMON_UPDATE_URL` be either the server origin or `<origin>/updates` without a proxy rewrite. A new CLI archives releases and rolls back to one. `electron-builder` now puts the installer at `win/<ver>/`, which matches the upload path.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `server/src/update-routes.js` | Routes registered under `''` and `/updates`, for `win` and `archive`. Headers unchanged. | Feed works with either base URL. |
| `server/scripts/archive-update.js` | New CLI, plus exports `archiveVersion` and `rollbackTo`. Default feed dir `DAMON_SERVER_UPDATES_DIR`, else `server/data/updates`. | Archive old releases and roll back. |
| `server/test/update-routes.test.js` | 2 new tests: `/updates` prefix and archive route with `Range`; archive and rollback script. | Cover the new routes and script. |
| `electron-builder.yml` | `artifactName` is `win/${version}/Damonix-Setup-${version}.exe`. | `latest.yml` `path:` matches the upload folder. |
| `scripts/update-app.ps1` | Installer lookup in `dist` is `-Recurse`. | Installer is in a subfolder. |

## Behaviour / API impact
New server routes under `/updates`. Headers are unchanged: `no-cache` for `latest.yml`, immutable plus `Accept-Ranges` for exe and blockmap. No IPC channel, app setting or migration. The installer path changed to `win/<ver>/` in `electron-builder.yml`.

## Verification
Not run: `server/test/update-routes.test.js` and the archive script were not run in this hand-off. No live release was made.

## Follow-ups and risks
- Release order matters: archive the old version, upload the new files, then publish `latest.yml` last.
- Rollback: `node scripts/archive-update.js rollback <ver>`.
- A live release through the server is unverified.

## Docs updated
- Logic doc: [`logic/flows/ops/auto-update.md`](../../logic/flows/ops/auto-update.md)
- ADR (if any): none
- CHANGELOG: yes
