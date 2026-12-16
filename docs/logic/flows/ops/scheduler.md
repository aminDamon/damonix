---
title: Scheduled tasks
area: flow
status: current
updated: 2026-11-23
summary: Backend scheduler for once/interval/daily prompts (no UI yet).
sources:
  - src/main/scheduler.js
  - test/scheduler.test.js
---

# Scheduled tasks
- **Module:** `src/main/scheduler.js` (`Scheduler` class). Schedules are stored in electron-store under `schedules`. The main process checks due schedules every 15 s.
- **Types:** `once`; `interval` (1–43200 minutes); `daily` (`HH:MM`). A `once` schedule disables itself after it fires.
- **Limits:** prompt ≤ 4000 chars; ≤ 50 schedules per app; ≤ 2 running per chat and ≤ 4 app-wide. No stacking. Missed runs fire once on startup (no replay of all misses).
- **Status fields:** `lastRunAt`, `lastStatus` (`running` | `ok` | `error` | `interrupted`), `lastError`.
- **Wiring (`src/main/index.js`):** started in `whenReady`, stopped on `before-quit`. The `SEND_PROMPT` body lives in `sendPromptImpl`. IPC: `schedule:list`, `schedule:create`, `schedule:update`, `schedule:delete`; event `schedule:changed`. `SESSION_DELETE` removes that chat's schedules.
- **Renderer:** `window.damon.schedule.{list,create,update,remove,onChanged}` (`src/main/preload.js`). No panel or buttons yet.
- **Tests:** `test/scheduler.test.js`.

---

**Related:** [sessions](../../architecture/sessions.md)
