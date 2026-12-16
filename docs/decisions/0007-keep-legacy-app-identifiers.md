# 0007. Keep the legacy appId and the old userData folder as legacy identifiers

- **Status:** accepted
- **Date:** 2026-11-24
- **Area:** architecture

## Context
The product was renamed from `damon-agent` to Damonix. Existing installs hold user data (config, users, attachments, chats) in the old userData folder, and the installed app is identified by its `appId` in `electron-builder.yml`. Changing either would make an upgraded install look like a new app and hide the user's existing data.

## Decision
We keep `appId` unchanged, with a comment in `electron-builder.yml`, and we rename only user-visible names (productName, copyright, shortcutName, artifactName, package names, UI strings). On start, `src/main/userdata-compat.js` keeps using the legacy userData folder when it already holds data, and only then falls back to the new `damonix` folder. Legacy-aware resolution is also used by `scripts/backup-local-data.js`.

## Alternatives considered
- **Change `appId` to the Damonix id** - why not: an upgraded install would not be recognised as the same app, which breaks upgrade and update continuity.
- **Migrate (copy or move) the legacy folder to the new name on start** - why not: it touches user data without consent and can fail halfway. Reading the legacy folder in place is reversible.
- **Rename the folder and leave data behind** - why not: users would lose access to their existing data.

## Consequences
- Good: existing installs keep their data and identity; the rename is visible only in the UI and artifacts.
- Cost / risk: two identifiers stay in the codebase (`appId`, legacy folder name), and new contributors may read them as leftovers. The compat shim must run before the first `app.getPath('userData')` call.
- Follow-ups: when the legacy folder is no longer expected on user machines, a new ADR can supersede this one and remove the fallback.

## References
- [`logic/architecture/auth.md`](../logic/architecture/auth.md) (per-user stores and the legacy folder)
- `src/main/userdata-compat.js`, `scripts/backup-local-data.js`, `electron-builder.yml`
- Test: `test/userdata-compat.test.js`
- Report: [`agent-reports/coding/2026-11-24-legacy-identifiers-compat.md`](../agent-reports/coding/2026-11-24-legacy-identifiers-compat.md)
