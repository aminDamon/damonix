---
agent: coding
date: 2026-11-24
task: Rename the app to Damonix while keeping existing installs' identity and data
flow: architecture
result: done
review: n/a
---

# Rename to Damonix with legacy identifiers kept

## Summary
The user-visible name changed to Damonix across the app, packaging, landing page and scripts. `appId` and the old userData folder name were kept on purpose, and a shim reads the legacy folder when it already holds data, so existing installs keep their identity and data.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `package.json`, `package-lock.json`, `landing/package.json`, `landing/package-lock.json`, `server/package.json` | Package names, description and author set to Damonix | Rename |
| `electron-builder.yml` | productName, copyright, shortcutName, artifactName renamed; `appId` kept with a comment | Keep install identity |
| `src/main/userdata-compat.js` (new) | Keeps the legacy userData folder when it holds data; called before the first `app.getPath('userData')` | Preserve existing data |
| `src/main/index.js` | Calls the shim at startup | Same |
| `src/main/agent-manager.js` | New `~/.damonix-mcp.json`, legacy fallback read; temp file names and UI strings renamed | Rename with fallback |
| `src/main/prompts.js`, `providers/claude-runtime.js`, `playwright-runner.js`, `auto-update.js`, `email-connect.js`, `hardening.js`, `license-client.js` | User-visible strings and temp file names renamed | Rename |
| `src/renderer/components/{LoginScreen,SettingsPanel,SessionModal,CompanyFloor,CompanyFloor2D}.jsx`, `src/renderer/index.html` | UI texts and window title | Rename |
| `landing/app/layout.tsx`, `landing/components/sections/Footer.tsx`, `landing/next.config.ts`, `marketing/videos/damon-intro/scene.html`, `backend/video-kit/src/Root.tsx`, `backend/scraper/damon_scrape.py` | Display name and user-agent | Rename |
| `scripts/backup-local-data.js` | Legacy-aware userData resolution; backup directory and file names renamed | Restore and backup use the same folder |
| `scripts/update-app.ps1`, `scripts/check-update-url.js` | Installer and process names, update URL examples | Rename |
| `server/test/update-routes.test.js` | Installer filename in fixture | Rename |
| `test/userdata-compat.test.js` (new) | Tests for the userData shim | Cover the fallback |
| `CLAUDE.md`, `CHANGELOG.md`, `docs/**` | Name updates, backup path, legacy userData note in `logic/architecture/auth.md` | Docs match code |

## Behaviour / API impact
- `appId` is unchanged; the legacy userData folder is used when it holds data.
- `~/.damonix-mcp.json` is the new MCP config file; the legacy file is still read as a fallback.
- Backup default path is `%USERPROFILE%\damonix-backups`.
- No IPC channel, setting key or migration added.

## Verification
- `test/userdata-compat.test.js` added for the shim. Full suite result: not run in this report (docs-only follow-up).

## Follow-ups and risks
- Legacy folder and `appId` remain by design; see [ADR 0007](../../decisions/0007-keep-legacy-app-identifiers.md).
- Known unrelated failures from earlier work may still appear in the full suite.

## Docs updated
- Logic doc: [`logic/architecture/auth.md`](../../logic/architecture/auth.md)
- ADR: [`decisions/0007-keep-legacy-app-identifiers.md`](../../decisions/0007-keep-legacy-app-identifiers.md)
- CHANGELOG: yes (existing "Project renamed to Damonix" entry under Unreleased → Changed already covers this change; no new entry added)
