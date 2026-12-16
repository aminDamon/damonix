---
agent: coding
date: 2026-11-24
task: Safe release publishing for the update feed, latest.yml path fix and production license keys
flow: ops
result: partial
review: n/a
---

# Release publish script, latest.yml prefix and verify

## Summary
Adds a release pipeline for the update feed: `scripts/publish-update.sh` (build, check, safe upload, archive, public check), `scripts/verify-release.js` (cross-check of version/path/url/size/sha512) and `scripts/fix-latest-yml.js` (adds the `win/<ver>/` prefix that electron-builder does not write). The server license signing keys were also generated and set on production, and the old root `dist/` artifacts were removed.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `scripts/publish-update.sh` | New. Build, checks, safe upload (temp names, checksum, atomic rename, `latest.yml` last), archives the previous version, checks the public feed. | One safe path for releases |
| `scripts/verify-release.js` | New. Checks version, path, url, size and sha512 across `package.json`, `latest.yml` and the exe. | Catch mismatches before publishing |
| `scripts/fix-latest-yml.js` | New (earlier work). Adds `win/<ver>/` to `url:` and `path:`. | electron-builder writes only the basename |
| `package.json` | `build` script runs `fix-latest-yml.js` after electron-builder. | Feed paths match the upload folder |
| `electron-builder.yml`, `server/src/update-routes.js` | Comments only: electron-builder writes only the basename in `latest.yml`. | Comments were wrong |
| `src/main/license-keys.js` | Public keys `k1`/`k2` set. Generated on production with `gen-license-keys.js`; `DAMON_LICENSE_SIGNING_KID=k1` and private keys added to `/etc/damon-server/env` (backup `env.bak-prelicense-*`). Service restarted and active. | Server signs license tokens. Needs a client rebuild. |
| `dist/` | Old root exe and blockmap removed. Only `dist/win/1.0.0/` remains. | Avoid publishing stale files |

## Behaviour / API impact
- New env vars for `scripts/publish-update.sh`: `HOST`, `UPDATES_DIR`, `DAMON_UPDATE_URL`, `SKIP_BUILD`, `DRY_RUN`, `FORCE`.
- `npm run build` now also edits `latest.yml`.
- Production: `DAMON_LICENSE_SIGNING_KID=k1` and the license private keys are in `/etc/damon-server/env`. No API change.
- Default server updates folder `/opt/damon-server/data/updates` is configured but not yet created.

## Verification
- Test files for the two scripts: see `docs/agent-reports/coding/2026-11-24-release-script-tests.md`.
- Live release (test update 1.0.1): not run.
- Production license service restart: reported active by the coding agent; not re-checked here.
- `publish-update.sh` end-to-end run: not run.

## Follow-ups and risks
- Run a test update 1.0.1 through the feed before any real release.
- Commit and tag: not done. Hand to the github agent.
- Client must be rebuilt for the new license public keys to take effect.
- `OLD_VER` extraction in `publish-update.sh` was changed to `node -e` (readability only), see the test report.

## Docs updated
- Logic doc: [`logic/flows/ops/auto-update.md`](../../logic/flows/ops/auto-update.md)
- ADR (if any): none
- CHANGELOG: yes
