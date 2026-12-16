# server/ (phase 1 skeleton)

> **Free build (2026-12-16, [ADR 0009](../../decisions/0009-free-offline-build.md)):** the app does not use this server. The `server:*` IPC channels answer `DISABLED`, the live sync timer and the license client are off, and the invite UI is hidden. The real origin and its pinned certificate were removed from `src/main/server-pin.js` (placeholder `https://damon-server.invalid:4180`). The server code and the deploy notes below stay for a self-hosted setup.

A standalone Node service in `server/` for shared projects (users, projects, members, invites and cabinet). Phase 1 is a skeleton: the files are `src/app.js`, `src/db.js`, `src/auth.js`, `src/config.js`, `src/index.js`, `src/maintenance.js`, `test/api.test.js`, `test/migrate.test.js` and `package.json`. The Electron app uses it for shared projects: a folder opened in the app is a project; the invite icon next to a project's **+** in the sidebar asks for a username only. The first invite creates the server project (the inviter is owner), binds the folder and copies up the folder's existing local cabinet (user-only QA stays local); the invitee gets a pushed notification, accepts, and picks a folder on their own computer. Both people then read and write the same cabinet through the server, each with their own folder path (`src/main/server-link.js`, `src/main/server-sync.js`, `InviteModal.jsx`, `InvitesInbox.jsx`). A failed first invite (e.g. unknown username) rolls the new project back.

## Run

```bash
cd server
nvm use          # reads server/.nvmrc (Node 22.23.5)
npm install
npm start      # run the service
npm test       # run the API tests
```

## Config (environment variables)

| Variable | Purpose |
|---|---|
| `DAMON_SERVER_HOST` | Bind address |
| `DAMON_SERVER_PORT` | Listen port |
| `DAMON_SERVER_DB` | Database file path |
| `DAMON_SERVER_SESSION_DAYS` | Session token lifetime in days |
| `DAMON_SERVER_INVITE_DAYS` | Invite lifetime in days |
| `DAMON_SERVER_MIGRATION_TOKEN_MINUTES` | Migration token lifetime in minutes (default 60) |
| `DAMON_SERVER_OPEN_REGISTRATION=0` | Disables open registration (invite-only sign-up). Default is on, see Design decisions |
| `DAMON_SERVER_WS_AUTH_MS` | WebSocket auth deadline in ms (default 5000) |
| `DAMON_SERVER_WS_SWEEP_MS` | How often open sockets are re-checked for expired sessions and revoked membership, in ms (default 30000) |
| `DAMON_SERVER_TLS_KEY` | Path to the TLS private key PEM. With `DAMON_SERVER_TLS_CERT`, the server serves https/wss |
| `DAMON_SERVER_TLS_CERT` | Path to the TLS certificate PEM |
| `DAMON_SERVER_ALLOW_PLAINTEXT=1` | Allows a non-loopback bind without TLS. Off by default |
| `DAMON_SERVER_TRUST_PROXY` | Reverse-proxy trust for client IP (default `false`). Accepts a hop count (e.g. `1`) or a CIDR list. The value `true` is rejected at startup, because it would trust any spoofed `X-Forwarded-For` |
| `DAMON_SERVER_MAINTENANCE_MINUTES` | Interval of the periodic maintenance job (expired session/migration token purge and WAL checkpoint). Default 60; `0` disables it |
| `DAMON_SERVER_BACKUP_DIR` | Output directory for `scripts/backup-db.js` (see Backup) |
| `DAMON_SERVER_BACKUP_KEEP` | Number of backups kept by `scripts/backup-db.js` (default 14) |
| `DAMON_SERVER_ADMIN_SECRET` | Secret for `POST /admin/license/grant` (sent in `x-admin-secret`). Ignored when shorter than 16 chars. Unset means the route returns 404 |
| `DAMON_SERVER_LICENSE_USAGE_MAX_MC` | Per-request cap on license usage cost, in milli-credits (default 100000) |
| `DAMON_SERVER_LICENSE_USAGE_HOURLY_MAX_MC` | Rolling one-hour cap on license usage per user, in milli-credits (default 500000). Exceeding it returns 429 on `/license/usage` |
| `DAMON_SERVER_LICENSE_USAGE_DAILY_MAX_MC` | Rolling one-day cap on license usage per user, in milli-credits (default 3000000). Exceeding it returns 429 on `/license/usage` |

## TLS and deploy

- **TLS guard:** `src/index.js` `loadTls()` serves https/wss when both key and cert are set (`buildApp` takes `https: {key, cert}`). A non-loopback bind without TLS is refused unless `DAMON_SERVER_ALLOW_PLAINTEXT=1`. Tests: `server/test/tls.test.js`.
- **Client pin:** `src/main/server-pin.js` holds the pinned cert PEM and origin. It exports a pinned `fetch` and `PinnedWebSocket` that trust only that cert for that origin. `server-link.js` uses `PUBLIC_SERVER_URL` (the pinned URL); packaged builds use only that origin and ignore the two env overrides. `server-sync.js` uses `PinnedWebSocket` by default.
- **Verify the live cert:** from the repo root, run `node scripts/verify-server-tls.js [host] [port]`. With no arguments it uses the host and port from `server-pin.js`. It makes a CA-only handshake and checks the SAN match, the SHA-256 equality with the pin, the validity dates, and two negative controls. It exits non-zero on any failure. The 2026-11-21 run and its openssl cross-check are in `server/deploy/tls-verification.log`.
- **Current deploy:** port **4180**. Env file: `/etc/damon-server/env`. Runs under a private **Node 22.23.5** (pinned in `server/.nvmrc`; the system Node is not used) and systemd unit `damon-server`. The unit's `RestrictAddressFamilies` must include **`AF_NETLINK`**, which Node needs; without it the service fails to start.
- **Process hardening:** the DB, `-wal` and `-shm` files are set to mode **0600** at startup (`server/src/db.js` `restrictDbFiles`; not applied on Windows). The unit sets **`UMask=0077`** through the drop-in `/etc/systemd/system/damon-server.service.d/umask.conf`, so new files are private too.
- **Security headers:** an `onSend` hook in `src/app.js` adds security headers to every response.
- **Log redaction:** with `logger: true`, `LOGGER_OPTIONS` in `src/app.js` redacts sensitive values such as the `Authorization` header before they are logged.
- **Maintenance job:** `src/maintenance.js` runs at startup and then every `DAMON_SERVER_MAINTENANCE_MINUTES`. It purges expired sessions and migration tokens and runs a WAL checkpoint. `src/index.js` stops it on shutdown.
- **Body limits:** 1 MB by default; **16 MB** for `/import`; **100 KB** for cabinet routes. Larger requests are rejected.
- **Update:** upload the code, run `npm ci --omit=dev` with the Node 22 binary first on `PATH`, then `systemctl restart damon-server`. Before the update, keep the current code as `src.prev` so it can be rolled back.
- **Rollback:** restore the previous code from `src.prev` (the copy made before the update), run the same install step, then restart.
- **Cert renewal:** the pinned cert is compiled into the app. Renewal means a new PEM in `server-pin.js` and a new app build. Old builds stop connecting when the cert changes.
- **Planned:** move to a real domain. Then set `PUBLIC_SERVER_URL` to that domain, drop the pin, and use a publicly trusted cert.

### Backup and restore

- **Script:** `server/scripts/backup-db.js` makes an online backup of the DB, runs an integrity check on the copy, and prunes old backups. Flags: `--db`, `--dir`, `--keep`. Environment fallbacks: `DAMON_SERVER_DB`, `DAMON_SERVER_BACKUP_DIR`, `DAMON_SERVER_BACKUP_KEEP`.
- **Timer:** `server/deploy/damon-server-backup.service` and `.timer` run the backup every night at **03:00 UTC**, keep **14** backups, and write to **`/var/backups/damon-server`**. Backups stay **local only**; nothing is copied off the host.
- **Restore:**
  1. Stop the service: `systemctl stop damon-server`.
  2. Copy the chosen backup over the DB file.
  3. Delete the `-wal` and `-shm` files next to the DB.
  4. Set the owner of the restored DB to the service user.
  5. Start the service: `systemctl start damon-server`.
- Tests: `server/test/backup.test.js`, `server/test/hardening.test.js`.

## Endpoints

| Route | Notes |
|---|---|
| `/auth/*` | Register, login, logout |
| `/me` | Current user |
| `/projects`, `/projects/:pid` | Project list and detail |
| `/projects/:pid/members` | Project members |
| `/projects/:pid/invites` | Create invites by username (404 unknown user, 409 already a member or invited; rate-limited by `inviteRate`, 20 creates per minute) |
| `/me/invites` | Pending invites for the caller (the inbox) |
| `/invites/:code/accept` | Accept an invite by code or id |
| `/invites/:code/decline` | Decline an invite |
| `/projects/:pid/cabinet` | Project cabinet (shared documents; output includes `meta` and `legacyId`) |
| `POST /migrate/account` | Create the account used for migration and return a migration token |
| `GET /migrate/summary` | Summary of the local data that can be imported |
| `POST /import` | Import one local project (see Migration) |

## Migration (local app to server)

Flow: account → migration token → `/import`, one project per call. Each call is idempotent through `legacy_id`, so re-running an import does not duplicate rows.

- **Migration token:** a token from `/migrate/account`, not a session token. It is scoped to migration routes and expires after `DAMON_SERVER_MIGRATION_TOKEN_MINUTES`. Expired tokens are purged by the maintenance job.
- **Password hashes:** `verifyPassword` accepts both the server format (`scrypt$hexSalt$hexHash`) and the local app format (`scrypt$N$r$p$b64salt$b64key`). `parseHash` enforces ceilings: N ≤ 65536 and a power of 2, r ≤ 16, p ≤ 4, keylen 16–128.
- **Attachments are not migrated.** They are only counted in `attachmentsSkipped`.
- **Authorship:** `created_by` is the migrating owner. The original local author is kept in `meta.createdByLocal`.
- **Article metadata:** `articleMeta` is stored in `meta.articleMeta` on the cabinet document.
- **`/import` response:** `project`, `imported`, `existing`, `skipped[]` and `attachmentsSkipped`.
- **Limits:** `/import` has its own body limit of 16 MB and accepts at most 2000 docs per list.
- **Rate limits:** per process and in memory, configured by `migrateRate` (`windowMs`, `accountMax`, `importMax`). A 429 response carries `Retry-After`. Limits reset on restart and are not shared across processes.

Schema v2 adds `legacy_id` to `projects`, `cabinet` and `test_suites` (unique on `(owner_id, legacy_id)` and `(project_id, legacy_id)`), `meta` JSON on `cabinet`, and the `migration_tokens` table. Existing v1 databases are upgraded on start.

Schema v4 rebuilds `cabinet` so that `qa` is an allowed `kind`. On create, the client may supply `id`; if it is already taken the server returns 409. `meta` is writable; `id` is ignored on patch. The cabinet body limit is 100 KB per request, which is smaller than the 200 KB local article limit, so large articles cannot be bound to a server project yet. The Electron client keeps one WebSocket (`server-sync.js`, reconnects with backoff, re-subscribes and re-fetches on every connect) so other members' changes reload the panels live. Tests: `server/test/phase4.test.js`.

Schema v5 (`SCHEMA_V5` in `server/src/db.js`, appended to `MIGRATIONS`) adds the credit and license tables. `licenses` holds the plan (default `free`), `status` (default `active`) and `max_devices` (default 1). `credit_ledger` stores balance changes in integer milli-credits (1 credit = 1000 mc) and is unique on `(user_id, ref)`, so `ref` is the per-user idempotency key for a repeated entry. `license_devices` tracks the devices bound to a license. `balance_milli` has no non-negative CHECK at the DB level, so the logic in `credits.js` must enforce it. Existing v4 databases upgrade without data loss. Tests: `server/test/license-schema.test.js`.

## Login rate limiting

`POST /auth/login` has two in-memory failed-attempt limits, configured by `config.loginRate` (`windowMs` 60000, `ipMax` 20, `userMax` 5):

- **Per IP:** at most `ipMax` failed attempts per window from one client IP.
- **Per username:** at most `userMax` failed attempts per window for one username.
- **Failed attempts only:** only wrong-password responses count. A successful login does not add to either bucket.
- **Reset:** a successful login clears the username bucket. The IP bucket is not reset, so one client cannot clear its own IP count by logging in to an account it controls.
- **Response:** when a bucket is full, the server returns **429** with a `Retry-After` header (seconds until the window clears) before checking the password.
- **Reverse proxy:** the per-IP limit uses the client address seen by Node, as set by `DAMON_SERVER_TRUST_PROXY` (default `false`). Behind a reverse proxy, set it to the proxy's hop count or CIDR list. If it is wrong, all users share the proxy's IP and hit the IP limit together, or the limit is bypassed by spoofed forwarding headers.
- **Restart:** counters are in memory, so they reset on restart and are not shared across processes.

## WebSocket (`GET /ws`)

Live sync: the server pushes a notification when a project's data changes, and the client re-fetches over REST. Messages are JSON text frames.

- **Auth:** the first message must be `{"type":"auth","token":"<session token>"}`. The server replies `{"type":"authed","userId"}`. Any other first message, a bad token, or no auth within `DAMON_SERVER_WS_AUTH_MS` (default 5 s) closes the socket with code **4401**.
- **Client messages:** `subscribe` (`projectId`), `unsubscribe` (`projectId`), `ping`. Replies: `subscribed` (`projectId`, `role`), `unsubscribed`, `pong`, or `error` (`invalid projectId`, `project not found`, `too many subscriptions`, `unknown message type`, `invalid message`).
- **Limits:** payloads over 64 KB are rejected. A socket may hold at most 50 subscriptions.
- **Subscribe gating:** only project members can subscribe; a non-member gets `project not found`, the same as the REST 404 rule.
- **Server messages:**
  - `event`: `{type:"event",projectId,resource,op,id,version,by[,sub]}`. `resource` is `cabinet|tests|members|project`. The event carries no document body; re-fetch via REST.
  - `role`: the caller's role in the project changed.
  - `revoked`: the caller lost access to the project. The server has already unsubscribed the socket.
  - `project-deleted`: the project was deleted. The server has already unsubscribed the socket.
  - `invite`: `{type:"invite",op:"create"|"revoke",inviteId,projectId}` pushed to the invitee on every authed socket (no subscribe needed; `hub.notifyUser`).
- **Close code 4401:** unauthenticated, auth timeout, logged out, or session expired. Logout closes every socket that used that token. A background sweep (`DAMON_SERVER_WS_SWEEP_MS`, default 30 s) closes sockets whose session expired and removes subscriptions whose membership was revoked.
- **Send-time checks:** events are re-checked against membership and session before they are sent.
- **Single process only:** the hub is in memory. Events are not broadcast across processes, so run one server process. Shutdown closes all sockets.

## Design decisions

- **Bearer-token sessions:** the client sends `Authorization: Bearer <token>`.
- **Soft delete:** deleted rows are marked, not removed.
- **`version` concurrency:** writes carry the current `version`; a stale write returns 409.
- **404 for non-members:** a project the caller cannot see looks the same as one that does not exist.
- **Open registration is a permanent, accepted risk** (not a fixed issue). It stays on by default, as the owner decided. Set `DAMON_SERVER_OPEN_REGISTRATION=0` to turn it off.
- **No password recovery and no email verification in v1.** A lost password is reset manually by the admin.
- **No CORS.** The client is the native Electron app, not a browser origin.
- **Rate limits are in memory, so the server runs as a single instance.** Multiple instances would each keep their own counters and WebSocket hub.
- **Credits are integer milli-credits (`mc`), pure logic for now.** `server/src/plans.js` is the single source for plans and packs (`CREDITS_PER_USD = 10`, `MC_PER_CREDIT = 1000`). `server/src/credits.js` holds the balance `{monthlyMc, purchasedMc, monthlyPeriod}`: deduction takes monthly credits first, then purchased, and reports any shortfall. The monthly period is the UTC calendar month and resets lazily on read; the free plan has 0 monthly credits. No DB, API or IPC wiring yet.

## License tokens (`server/src/license-token.js`)

- **Pure logic:** `createLicenseTokens(env)` returns `sign`, `verify`, `canSign`, `signingKid`, `kids` and `publicKeysPem()`. It has no DB or clock dependency; `now` is injectable. Tests: `server/test/license-token.test.js` (16 tests).
- **Claim `tv`:** maps to the `token_version` DB value. The caller passes the current stored version. A mismatch means the license is **revoked**.
- **Env vars (server only):** set them in `/etc/damon-server/env` and never commit them.

| Variable | Purpose |
| --- | --- |
| `DAMON_LICENSE_SIGNING_KID` | Kid used to sign new tokens |
| `DAMON_LICENSE_KEY_K1` / `DAMON_LICENSE_KEY_K2` | Signing key for kid K1 / K2 |
| `DAMON_LICENSE_PUBKEY_K1` / `DAMON_LICENSE_PUBKEY_K2` | Public key for kid K1 / K2 (used by `verify` and `publicKeysPem()`) |

- **Key rotation:** (1) add the new key under the other kid (`DAMON_LICENSE_KEY_*` and `DAMON_LICENSE_PUBKEY_*`); (2) switch `DAMON_LICENSE_SIGNING_KID` to that kid; (3) keep the old key for **1 hour** so tokens already issued still verify, then remove it.
- **Not yet:** the `token_version` column is left to Chat 6's schema migration. Until it lands, `token_version` falls back to 0.

## License endpoints (`server/src/license-routes.js`)

Mounted in `app.js` after `migAuth`. Rate limits (per 60 s): session 20, usage 120, status 60, admin 10 (`config.licenseRate`).

| Method and path | Purpose | Status codes |
| --- | --- | --- |
| `POST /license/session` | Registers a device and issues a signed license token | 201/200 on success; 409 device limit reached; 403 device revoked; 503 signing not configured |
| `POST /license/refresh` | Re-issues a token for a registered device | 403 device not registered or revoked; 503 signing unavailable |
| `GET /license/status` | Returns the license state | 200 |
| `POST /license/usage` | Spends credits for a `ref` (idempotent) | 402 insufficient credits; 409 same `ref` used with a different amount or kind; 403 device not registered or revoked; 413 body too large; 400 bad input |
| `POST /admin/license/grant` | Grants credits or sets a plan | 401 secret missing; 403 wrong secret; 404 not configured; 400 `ref` missing when granting credits; 409 `ref` reused for a different grant |

- **Common:** 401 when unauthenticated; 429 when the rate limit is hit.
- **Idempotency:** `ref` makes `usage` and `grant` safe to retry. Same `ref` and same amount returns the stored result.
- **Admin grant is a stopgap** until the payment gateway is connected. Credits must not be sold through it.
- **Device limit:** `withinDeviceLimit` is checked on session, refresh and usage. An over-limit device gets 403 `device limit exceeded`. The `max_devices` value can be lowered per user.
- **Spend caps:** `/license/usage` enforces rolling hourly and daily caps per user (`DAMON_SERVER_LICENSE_USAGE_HOURLY_MAX_MC`, `DAMON_SERVER_LICENSE_USAGE_DAILY_MAX_MC`), returning 429 when exceeded. The caps are per user and use the server clock. The daily window sums the ledger without a dedicated index.
- **Anomaly flags:** `hourly_spend_high` and `stale_device` are written to the server log and to ledger `meta.flags`. They are log and ledger metadata only, with no alerting and no automatic suspension.
- **Client enforcement:** the packaged Electron build always enforces the license gates. Unpackaged builds enforce only with `DAMON_LICENSE_ENFORCE=1` (legacy `DAMON_LICENSE=1`). Packaged builds fail closed until the public keys are embedded. **Owner local mode:** in a packaged build the license system is dormant (as in dev) when the signed-in local user is `aminDamon` AND `<userData>/owner.key` exists and its SHA-256 equals `OWNER_KEY_SHA256` in `src/main/license-enforce.js`; the username alone is not enough because `aminDamon` is a seeded account on every install. The key file lives only on the owner's machine and is never shipped; the license client is started/stopped on every user switch (`onUserChange` in `index.js`). Tests: `test/license-enforce.test.js`.
- **Known gaps:** the Electron client cannot be fully secured. Whoever runs it can patch the code, replace the license-keys module, or skip the gates. Client checks (clock rollback, device binding, the enforce flag) only raise the effort needed to bypass them. The server is the only source of truth for balance, plan, device limit, usage, caps and flags.
- **Deploy:** add `DAMON_SERVER_ADMIN_SECRET` to `/etc/damon-server/env`. Never commit it.
- Tests: `server/test/license-routes.test.js` (20 tests: 401, 403, 409, 429, 402, 400, 413, 503, idempotency, concurrency, admin guard; plus hourly and daily caps, stale-device flag, `max_devices` lowering and config defaults).
- Consolidated suite: `server/test/license.test.js` (96 tests) covers conversion, deduction, overage, monthly reset, idempotency, tokens, revocation, rate limits, device limit, admin auth and DB migrations.
- **Known gap:** on the admin routes, the auth check runs after request validation. It is recorded as two `todo` tests in `license.test.js` and stays open until the check moves to `onRequest` or `preValidation`.

## Not done yet

- Packaging `server/` in `electron-builder`.
- `token_version` column (license revocation), via Chat 6's schema migration. The fallback to 0 is in place until then. Revocation tests cover only the forward-compatible route behaviour.
- Monthly credit reset is not wired into any route yet; only the pure logic in `credits.js` is tested.
- Payment gateway. Until it is connected, credits come only from the admin grant.
- Deploy-doc, migration-rollback test, monitoring and load/e2e test items (tracked in the cabinet checklists).
