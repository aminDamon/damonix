---
title: Auto-update: client, feed, runbook and risks
area: flow
status: draft
updated: 2026-12-16
summary: The Electron app checks an HTTPS update feed (electron-builder latest.yml) on Windows and installs only when the user asks. The server serves the feed, keeps archived releases for rollback, and has a kill switch. Release scripts build, verify and upload safely. Installers are not code-signed.
sources:
  - src/main/auto-update.js
  - src/main/index.js
  - src/main/preload.js
  - src/shared/constants.js
  - src/renderer/components/UpdateBanner.jsx
  - src/renderer/components/SettingsPanel.jsx
  - server/src/update-routes.js
  - server/scripts/archive-update.js
  - server/test/update-routes.test.js
  - test/auto-update.test.js
  - electron-builder.yml
  - package.json
  - scripts/update-app.ps1
  - scripts/publish-update.sh
  - scripts/verify-release.js
  - scripts/fix-latest-yml.js
  - test/verify-release.test.js
  - test/fix-latest-yml.test.js
---

# Auto-update: client, feed, runbook and risks

> **Free build (2026-12-16, [ADR 0009](../../decisions/0009-free-offline-build.md)):** auto-update is off. `setupAutoUpdate` is not called, and the `publish` block in `electron-builder.yml` is commented out. Build with `npm run build:free` (no `DAMON_UPDATE_URL` needed). New versions are installed by hand from the GitHub release.

## Client (`src/main/auto-update.js`)
- **Controller:** `{check, install, getStatus, stop}`, created by `setupAutoUpdate(send)` in `src/main/index.js`. The native dialog is gone; the renderer shows state.
- **Status:** `{state, version?, percent?, error?, reason?}`, where `state` is `idle | checking | downloading | downloaded | not-available | error | disabled`.
- **IPC:** `update:status` (`UPDATE_STATUS`, push), `update:check` (`UPDATE_CHECK`) and `update:install` (`UPDATE_INSTALL`). Exposed as `window.damon.update.{status, check, install, onStatus}` in `src/main/preload.js`.
- **UI:** `UpdateBanner.jsx` shows progress, "Restart & install" when downloaded, and dismiss per state and version. `SettingsPanel.jsx` has an Updates section with status text and a "Check for updates" button.
- **Policy:**
  - HTTPS feed only. Plain `http` is allowed only for loopback, and only with `DAMON_UPDATE_DEV=1`.
  - Windows only. No macOS or Linux auto-update.
  - Kill switch on the client: `DAMON_UPDATE_DISABLED=1`, or the file `<userData>/update-disabled`. Status is then `disabled`.
  - No certificate pinning.
  - `allowDowngrade = true`, so a rollback feed can move the client back.
  - Startup delay and jitter, then a check every 6 h with jitter.
  - Automatic check failures are silent. Manual check errors are shown.
  - `quitAndInstall(true, true)` runs only from `install()`, never on a timer.
  - Log file: `<userData>/logs/update.log`.
- **Tests:** `test/auto-update.test.js` covers URL policy, platform, kill switch, flags, silent failure, manual error, the install flow and the log file.

## Feed (server)
**Layout (server disk, `config.updatesDir`, default `server/data/updates`, override `DAMON_SERVER_UPDATES_DIR`)**
- `latest.yml` at the root: the current feed.
- `win/<ver>/Damonix-Setup-<ver>.exe` and its blockmap: the current release.
- `archive/<ver>/*`: previous releases (installer, blockmap, `latest.yml` snapshot), kept for rollback.
- File `UPDATES_DISABLED` in the same folder: the server kill switch (see below).

**Routes (`server/src/update-routes.js`)**
- Each route is mounted at `''` and at `/updates`, so `DAMON_UPDATE_URL` can be the origin or `<origin>/updates`, with no proxy rewrite.
- Both `win` and `archive` are served.
- Headers: `latest.yml` is `no-cache`. The exe and blockmap are immutable and send `Accept-Ranges`.
- **Kill switch:** when `UPDATES_DISABLED` exists, `latest.yml` and `win/*` return 404 with `x-damon-updates: disabled`, on both mounts. `archive/*` is not affected, so rollback still works.

**Upload path**
- `electron-builder.yml` sets `artifactName` to `win/${version}/Damonix-Setup-${version}.exe`, so the file is built into `dist/win/<ver>/`.
- electron-builder writes only the basename in `latest.yml`. `scripts/fix-latest-yml.js` (run by `npm run build` after electron-builder) adds the `win/<ver>/` prefix to `url:` and `path:`.
- Upload to `<DAMON_UPDATE_URL>/win/<ver>/`. With `DAMON_UPDATE_URL=<origin>/updates`, that is `/updates/win/<ver>/`.
- `scripts/update-app.ps1` finds the installer under `dist` with `-Recurse`.

## Release scripts (`scripts/`)
- **`scripts/publish-update.sh`:** build, check and upload in one run. It uploads under temporary names, checks the checksum, renames atomically, publishes `latest.yml` last, archives the previous version and checks the public feed.
  - Env: `HOST`, `UPDATES_DIR`, `DAMON_UPDATE_URL`, `SKIP_BUILD`, `DRY_RUN`, `FORCE`, `REMOTION_PLAN_CONFIRMED`.
  - **Remotion release gate:** `scripts/check-remotion-plan.js` runs before publishing and blocks the release unless `REMOTION_PLAN_CONFIRMED=<plan>` is set. With `DRY_RUN=1` it only warns. Tests: `test/remotion-plan-gate.test.js`. See [ADR 0008](../../../decisions/0008-remotion-license-gate-before-publish.md) for why this gate exists.
- **`scripts/verify-release.js`:** checks that `version`, `path`, `url`, `size` and `sha512` match between `package.json`, `latest.yml` and the exe.
- **`scripts/fix-latest-yml.js`:** adds the `win/<ver>/` prefix (idempotent; quotes and CRLF handled).

## Runbook (server, `server/scripts/archive-update.js`)
**Release** (`scripts/publish-update.sh` does these steps; manual order shown)
1. **Archive the current release first:** copy it to `archive/<old-ver>/`. Do this BEFORE uploading anything, or the old version cannot be rolled back.
2. Upload the new installer and blockmap to `win/<ver>/`.
3. Publish `latest.yml` last. Clients see the new version only once its files are in place.

**Rollback**
- `node scripts/archive-update.js rollback <ver>` (run from `server/`) restores the archived `latest.yml` and files. The script exports `archiveVersion` and `rollbackTo` for reuse.
- Clients can move back because the client sets `allowDowngrade`.

**Kill switch**
- `node scripts/archive-update.js disable` creates `UPDATES_DISABLED`, so the feed returns 404 and clients stop seeing updates.
- `node scripts/archive-update.js enable` removes it.
- Limit: the kill switch does **not** stop an update that is already downloaded. It installs when the user quits or chooses "Restart & install". To stop that, the release must be rolled back and clients must get a newer version.

**Client-side kill switch:** set `DAMON_UPDATE_DISABLED=1`, or create `<userData>/update-disabled`.

## Risks and decisions
- **Unsigned installers (decision):** the Windows installer is not code-signed. The only trust checks are HTTPS and the sha512 in `latest.yml`, and the update server is the trust anchor. Public unsigned distribution shows SmartScreen warnings. Signing is not done yet; it is a known gap.
- **Platform scope:** Windows only. macOS and Linux have no auto-update.
- **Cert pinning:** none.

## Environment variables
- `DAMON_UPDATE_URL`: feed origin (server) or `<origin>/updates`.
- `DAMON_UPDATE_DEV=1`: allows loopback `http` feeds. Development only.
- `DAMON_UPDATE_DISABLED=1`: client kill switch.
- `DAMON_SERVER_UPDATES_DIR`: server feed folder.
- `HOST`, `UPDATES_DIR`, `SKIP_BUILD`, `DRY_RUN`, `FORCE`: used by `scripts/publish-update.sh` only.

## IPC channels
`update:status`, `update:check`, `update:install`, with the constants `UPDATE_STATUS`, `UPDATE_CHECK`, `UPDATE_INSTALL` in `src/shared/constants.js`.

## Tests
- `test/auto-update.test.js` (client).
- `server/test/update-routes.test.js` (feed routes).
- `test/verify-release.test.js` (version, path/url regex, size, sha512, blockmap).
- `test/fix-latest-yml.test.js` (prefixing, idempotency, missing version, quotes, CRLF).
- Not run at the time of this update, unless stated in the report.

## Known limitations
- **Not verified:** a live release through the server has not been run. The steps above come from the code and tests.
- **Production state:** the default server folder `/opt/damon-server/data/updates` was not yet created. A test update (1.0.1) and the release commit/tag were not done.
- Code signing and macOS/Linux are not implemented.
