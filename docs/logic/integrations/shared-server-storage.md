---
title: Storage backends (local and shared server)
area: integration
status: current
updated: 2026-11-23
summary: Local electron-store vs. the shared server backend for cabinet data.
sources:
  - src/main/storage/
  - test/storage.test.js
---

# Storage backends (local and shared server)
`src/main/storage/` lets cabinet data live either in electron-store (local) or on the `server/` service (shared project).
- **Binding registry (`bindings.js`):** setting `sharedProjects` = `{ [projectPath]: { serverUrl, projectId, role } }`. `resolve/bind/unbind/paths` are the API. A project path with no entry is local. There is no UI or IPC to bind a project yet, so the setting is only set by hand or by tests.
- **Backends (`backends.js`):** the local and server backends plus their mappers. Server docs and suites carry `remoteVersion`; cabinet extras go in the server `meta`, suite extras in `data`. QA docs are local-only and are never sent to the server.
- **HTTP client (`server-client.js`):** `ServerError`, and `ConflictError` with `code: 'CONFLICT'` on a 409.
- **Credentials (`credentials.js`):** stub `MemoryCredentials`. The real Electron-side login is a later phase.
- **Retry and locking (`retry.js`, `index.js`):** a per-project lock serialises writes. A 409 retries the whole operation, not just the failing request. `createRuntime` and `transaction` are the shared entry points.
- **Store:** `cabinet-store.js` takes `(store, opts)`. Storage operations resolve the project binding.
- **Known limits and gaps:**
  - Body size: the server limit is 100 KB per body, while local articles allow 200 KB. A bound article between 100 and 200 KB saves locally but the server rejects it.
  - Binding does not migrate existing local data. Local copies stay where they are.
  - No live sync. Members see stale views until they reload, which is expected for now.
- **Tests:** `test/storage.test.js` (bindings, mapper round-trips, remote backend against a real server, 409 retry, viewer 403, QA local-only, no cross-leak, local concurrency); `server/test/phase4.test.js`.

---

**Related:** [server](../server/server.md)
