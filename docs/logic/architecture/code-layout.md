---
title: Code layout
area: architecture
status: current
updated: 2026-11-23
summary: Annotated tree of the main source files.
sources:
  - src/
---

# Code layout
```
src/main/index.js          Electron main: window, IPC, store
src/main/preload.js        contextBridge API exposed as window.damon
src/main/agent-manager.js  Claude Code process manager (per-task slots) + loop gating
src/main/file-lock.js      Per-task path locks for parallel writer agents
src/main/file-change.js    Changed-files tracking: extract Write/Edit/MultiEdit/NotebookEdit blocks, per-task merge, pending → done|failed
src/main/orchestrator.js   Routing loop (taskId on every emit/notify/send)
src/main/providers/        Claude Code / Codex detection, selection and runtimes (detectAll, resolveActive, buildState, login, claude-runtime, codex-runtime)
src/main/auth.js           Local users (aminDamon, emad), scrypt password hashes, login lockout
src/renderer/components/ProviderPanel.jsx   Provider panel + ProviderChip
src/renderer/components/LoginScreen.jsx     Login screen (forced password change on first login)
src/renderer/lib/useProvider.js   Renderer hook for window.damon.provider
src/main/scheduler.js      Scheduled prompts (once / interval / daily), 15 s due check
src/main/playwright-runner.js  Deterministic, no-AI local run of a generated Playwright script (ensureInstalled, runScript, parseJsonReport)
src/renderer/              React UI (Vite root)
src/renderer/components/TaskStatusBar.jsx   One row per running task of the active session (report / pause / cancel)
src/renderer/components/ChangedFilesPanel.jsx  "Changed files" sidebar panel (diff on click, Open in Files)
src/main/fs-guard.js       Sandboxed project file access (fs:list / fs:read / fs:readBinary / fs:mutate, claudemd:*)
src/renderer/components/ClaudeMdEditor.jsx  Per-project CLAUDE.md editor
src/renderer/components/FileViewer.jsx      Shared read-only file viewer
src/renderer/components/FileManager.jsx     Lazy file tree + viewer + create/rename/move/delete (Files button, initialFile)
src/main/cabinet-store.js  Cabinet documents, item sanitizing, proposal validation/apply
src/renderer/components/CompanyFloor.jsx   3D office floor (three.js), lazy-loaded via React.lazy in App.jsx
src/renderer/components/CompanyFloor2D.jsx 2D office floor (DOM + SVG + CSS), same props; picked by the 2D/3D pill (localStorage damon.floorMode '2d'|'3d', default '3d'). Layout is role-based zones on CSS Grid (Engineering / Content & Growth / Quality & Security / Ops; unknown agents go to Ops); flow lines use pixel coordinates from refs + ResizeObserver; Framer Motion for entrance, status and menu, all respecting prefers-reduced-motion
src/renderer/components/CabinetStation.jsx  3D filing cabinet + whiteboard (open-item summary)
src/renderer/components/CabinetPanel.jsx    Cabinet editor (items: priority, tags, description)
src/renderer/components/CabinetProposalModal.jsx  Approval dialog for agent cabinet proposals
src/renderer/lib/cabinetStub.js            Browser-only demo stub for the cabinet
src/shared/constants.js    AGENTS, LOOP, IPC channel names (CommonJS)
src/shared/blog-schema.js  Blog agent JSON format v1: validateBlogInput / validateBlogOutput / formatBlogErrors / BLOG_LIMITS / BLOG_MODES / BLOG_SCHEMA_VERSION (CommonJS, no deps)
src/main/resource-monitor.js  Resource monitor: app CPU/memory (app.getAppMetrics), agent process-tree sampling, 90-sample ring buffer, token stats
src/renderer/components/ResourcePanel.jsx  Activity panel (CPU/memory cards + sparklines, per-chat agent table, per-agent tokens, RTL Persian); Activity button in ChatSidebar
src/renderer/lib/resourceStub.js  Browser-only demo stub for the resource monitor (wired in App.jsx)
test/*.test.js             node:test suites: fs-guard, file-lock, agent-manager, orchestrator, cabinet-store, scheduler, providers, blog-schema, resource-monitor (run with npm test)
```

---

**Related:** [overview](overview.md)
