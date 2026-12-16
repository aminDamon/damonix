---
agent: coding
date: 2026-11-24
task: Finish the Damonix rename in package names, promo byline, demo domain and comments; keep legacy identifiers
flow: none
result: done
review: n/a
---

# Damonix names in packages, promo byline and comments

## Summary
The remaining "damon" naming in package names, the promo video byline, the intro demo domain and several comments now says Damonix. Legacy identifiers were kept on purpose so existing installs and data keep working. The decision follows [ADR 0007](../../decisions/0007-keep-legacy-app-identifiers.md).

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `marketing/videos/damonix-promo/src/Promo.tsx` | Byline changed to "by Damonix" | Brand name in the promo |
| `marketing/videos/damon-intro/scene.html` | Demo domain changed to damonix.com | Brand name in the intro |
| `backend/video-kit/package.json`, `package-lock.json` | Package name changed to `damonix-video-kit` | Brand name in the kit package |
| `src/main/prompts.js` | Kit name in the video prompt changed to `damonix-video-kit` | Matches the package name |
| `server/package.json`, `server/package-lock.json` | Package name changed to `damonix-server` | Brand name in the server package |
| `backend/email/damon-email-mcp.js`, `backend/scraper/damon_scrape.py`, `backend/video-kit/scripts/quality-lib.js`, `scripts/update-app.ps1` | Comments and descriptions only | Brand name in comments |

Kept as they were: `appId`, legacy userData paths, the `DAMON_` env prefix, `window.damon`, and `damon-*` file names.

## Behaviour / API impact
- Package names changed: `damonix-video-kit`, `damonix-server`. No runtime behaviour, IPC or env var changed.
- Unchanged on purpose: `appId`, userData paths, `DAMON_` env prefix, `window.damon`, `damon-*` file names.

## Verification
Not run. The change summary did not list any test, build or `check:quality` run.

## Follow-ups and risks
- Check that nothing depends on the old package names, for example a lock file or an install script that uses `damon-video-kit` or `damon-server` by name. Not checked here.
- `server/` package name is not described in the server doc; no doc change was made there.

## Docs updated
- Logic doc: [`logic/flows/video/video-production.md`](../../logic/flows/video/video-production.md)
- ADR (if any): none (existing [ADR 0007](../../decisions/0007-keep-legacy-app-identifiers.md) applies)
- CHANGELOG: yes
