# 0009. We ship a free, offline build with no accounts, sharing, license or auto-update

- **Status:** accepted
- **Date:** 2026-12-16
- **Area:** architecture

## Context
The app needed the Damon server for project sharing (invites), the license and credit system, and the auto-update feed, and it showed a local login and registration screen. The goal is an open-source Windows installer that anyone can install and connect to their own Claude Code or Codex account, free, with no sign-up and no dependency on any Damon service.

## Decision
We switch those parts off by commenting them out, not deleting them. Every disabled spot carries a `[FREE-BUILD]` marker, so `grep -rn "FREE-BUILD"` lists every restore point. The app signs in the local owner account on start, and the shared-project, license and account IPC channels answer `DISABLED`.

## Alternatives considered
- **Delete the code** - this is a hard-to-reverse loss of working features that may return later.
- **Runtime feature flag (env var)** - it is easy to flip by mistake in a distributed build, and the server code paths would still ship live.

## Consequences
- Good: no network call to a Damon server; nothing to sign up for; the exe works on a clean machine with only the provider CLI installed.
- Cost / risk: new versions are installed by hand (no auto-update). Multi-user separation on one machine is gone (everyone uses the owner store). Two Electron end-to-end tests that register accounts are skipped.
- Follow-ups: to bring a feature back, uncomment its `[FREE-BUILD]` block and restore the server origin and PEM in `src/main/server-pin.js` (removed from the open-source code).

## References
- Code: `src/main/index.js`, `src/main/auth.js` (`unlockLocal`), `src/main/server-pin.js`, `src/renderer/main.jsx`, `src/renderer/App.jsx`, `electron-builder.yml`, `package.json` (`build:free`), `test/goal-electron.test.js`.
- Logic docs: [auth](../logic/architecture/auth.md), [server](../logic/server/server.md), [auto-update](../logic/flows/ops/auto-update.md).
