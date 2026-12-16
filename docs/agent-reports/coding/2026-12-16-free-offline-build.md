---
agent: coding
date: 2026-12-16
task: Free offline build with no login, sharing, subscription or auto-update, published as open source
flow: architecture
result: done
review: n/a
---

# Free offline build

Decision and restore notes: [ADR 0009](../../decisions/0009-free-offline-build.md). Every change is marked `[FREE-BUILD]`.

| File | Change |
|---|---|
| `src/main/index.js` | `licenseEnforcedNow` returns `false`. `server:*` handlers are replaced by `DISABLED` stubs, and the live-sync timer is commented out. Account handlers are replaced by stubs, with `authz.unlockLocal('aminDamon')` on start. `setupAutoUpdate` is not called. |
| `src/main/auth.js` | New `unlockLocal(username)`: passwordless sign-in, main process only. |
| `src/main/server-pin.js` | The real origin and pinned PEM are replaced by a placeholder (open-source release). |
| `src/renderer/main.jsx` | `AuthGate` is not rendered. |
| `src/renderer/App.jsx` | The invite effect, `InviteModal`, `InvitesInbox` and the sidebar invite buttons are off. `license` is `null`, and the credits banner is commented out. |
| `electron-builder.yml`, `package.json` | The `publish` feed is commented out. New `build:free` script. |
| `test/goal-electron.test.js`, `test/server-link.test.js` | Two account-based runs skipped. The IP is replaced by a placeholder. |

## Verification
- `npm test`: 915 pass, 0 fail, 2 skipped.
- The packaged app opens without a login form. `server.inbox` returns `DISABLED`, and `license.status` returns `{ enforced: false }`.
- Packaging note: the configured `ELECTRON_MIRROR` returns 404 for Electron 41.7.1. The build uses `-c.electronDist=node_modules/electron/dist`.
