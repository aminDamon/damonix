---
title: Local users, registration and login
area: architecture
status: current
updated: 2026-12-16
summary: Local accounts, scrypt hashes, lockout and per-user data stores.
sources:
  - src/main/auth.js
  - src/main/user-store.js
  - src/main/userdata-compat.js
---

# Local users, registration and login

> **Free build (2026-12-16, [ADR 0009](../../decisions/0009-free-offline-build.md)):** login and registration are off. On start `index.js` calls `authz.unlockLocal('aminDamon')` (new in `auth.js`), so the app opens on the owner store (root `config.json`) with no login screen. `AuthGate` is no longer rendered (`src/renderer/main.jsx`), and `auth:login`, `auth:register`, `auth:setup`, `auth:change` and `auth:logout` answer `{ ok: false, code: 'DISABLED' }`. The rest of this page describes the code kept behind the `[FREE-BUILD]` comments.
- **Local users, registration and login (`src/main/auth.js`, `src/main/user-store.js`, `src/renderer/components/LoginScreen.jsx`):** shared auth lives at the root. Users are `aminDamon`, `emad` (predefined; no password yet, so it must set one on first login) and anyone who registers.
  - Registration (`auth:register`, Register tab) takes username, email and password. Login accepts a username or an email. Passwords are stored as scrypt hashes. Minimum length: 8 characters.
  - Per-user data (`src/main/user-store.js`): `aminDamon` keeps the existing root `config.json` / rootStore data (projects, cabinet, rules, chats). Other users get isolated files at `%APPDATA%\damonix\users\u-<username>.json` (or the legacy `damon-agent` folder when it already holds data; see `src/main/userdata-compat.js`). On user change, `index.js` (`onUserChange`) flushes, reloads and stops running work for the previous user. Logout is refused while tasks run. The scheduler runs only for the logged-in user.
  - Known limitations: the claude/codex binary paths and the attachments folder are shared across users; there is no in-app password change yet.
  - Lockout defaults: 5 failed attempts trigger a 5-minute lockout. Each further lockout doubles the duration, up to 24 hours.
  - IPC channels: `auth:*`, including `auth:register` (see `src/shared/constants.js`).
  - Tests: `test/auth.test.js`, `test/user-store.test.js`.

---

**Related:** [sessions](sessions.md)
