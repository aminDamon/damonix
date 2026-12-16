---
title: Known gaps
area: status
status: current
updated: 2026-12-16
summary: Open gaps and limitations collected from the technical reference.
sources: []
---

# Known gaps

> Consolidated list. Each entry should also live in the flow doc it belongs to; delete a line here when the gap is closed. Gmail MCP server (`backend/email/damon-email-mcp.js`) bundling by `electron-builder.yml` is tracked in `CLAUDE.md`.

- Free build ([ADR 0009](../../decisions/0009-free-offline-build.md)): login, project sharing, license/credits and auto-update are off (`[FREE-BUILD]` markers). Every user on one machine shares the owner store. New versions are installed by hand. Two account-based Electron end-to-end tests in `test/goal-electron.test.js` are skipped.
- [Autopilot on Codex](../flows/autopilot/autopilot-mode.md) uses the quota windows the account exposes. A missing window disables its guard. The process guard requires Codex CLI support for trusted session hooks and checks shell commands. OS-wide isolation of arbitrary programs is outside its coverage.

- Blog agent: the reply is parsed by `src/main/blog-parse.js`; the orchestrator validates it and runs a quality gate with one retry. Format mode has no per-article limit beyond `FORMAT_MAX_CHARS`.
- Reviewer: UI for the mandatory review (roadmap step 5) and the combination with `idea_1` are **not implemented** (see "Mandatory review" in `CLAUDE.md`).
- Test proposals and tick reset: path-based only (no import graph), renames and deletes not tracked, reset clears all ticks of a matched flow (see "Test scenario proposals").
- Playwright MCP (`testing`, generation only): the first npx run downloads the package, so the `damon_playwright` server can miss the startup wait (120 s) and the agent's first turn then runs without browser tools; a later run works once the package is cached. Separately, the first local script RUN downloads `@playwright/test` and Chromium into the project (up to `INSTALL_TIMEOUT_MS`), which can also be slow once (see "Scripted browser tests").
- Video kit (`backend/video-kit/`): `electron-builder.yml` now bundles its `.ts`/`.tsx` sources, and the `video` prompt copies the kit from `DAMON_VIDEO_KIT` into `marketing/videos/_kit/` on first use (step B0). **Not verified:** a real packaged build has not been run to confirm `resources/backend/video-kit` contents. Manual follow-up needed (see "Video production").
- [ ] Video on Codex: the CLI model responds, but invideo is unregistered. Verify invideo auth and tool discovery, then run the video agent with its installed Remotion skill and a fresh local render.
- [ ] Video on Claude Code: Anthropic rejected the model request pending account verification. invideo is registered and needs separate authorization. Verify the installed skill, MCP tools and a fresh local render through Damonix.
- [ ] Video prompt: update A4 to match the provider-aware invideo registration and authorization panel.
- [ ] Video kit readiness: the current workspace kit is missing `.kit-version` and a valid `.kit-ready`. Verify bootstrap, Chrome and a fresh render.
- [ ] Video quality gate: the existing promo passed a direct call to the app gate. Verify orchestrator routing in live video turns, including failure handling and invideo/FFmpeg-only deliveries. See the [video acceptance checklist](../flows/video/video-production.md#video-agent-acceptance-checklist-2026-11-27).
- Video spike: Tailwind is not a kit dependency (solution B, pre-render CSS). `reference.json` needs `approved: true` before use. The spike location may change if it becomes official (see "Video production").
- Video 3D fallback (PART I): covered by prompt tests only; no real 3D render is recorded (see "Video production").
- Video kit Chromium: the Chrome handling (`chrome-lib.js`, `ensure-chrome.js`) is not verified on a clean machine (see "Video production").
- Video kit packaging: `electron-builder.yml` bundles `.kit-version`, but a packaged build has not been checked to include it (see "Video production").
- Auto-update: the Windows installer is **not code-signed** (SmartScreen warnings; trust rests on HTTPS and sha512 from the update server). No macOS or Linux auto-update, no certificate pinning, and the kill switch does not stop an already-downloaded update from installing. A live release has not been run through the server (see "Auto-update").

The per-call agent timeout is forwarded by `trackedManager.sendToAgent` in `src/main/index.js`, so the orchestrator's 60s routing timeout applies to tracked calls.
