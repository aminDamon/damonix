---
title: Resource monitor (Activity panel)
area: flow
status: current
updated: 2026-11-23
summary: Read-only CPU/memory/token panel for the app and its agents.
sources:
  - src/main/resource-monitor.js
  - src/renderer/components/ResourcePanel.jsx
---

# Resource monitor (Activity panel)
A read-only panel that shows how much CPU and memory the app and its agents use.
- **Backend:** `src/main/resource-monitor.js` reads the app's own CPU and memory with `app.getAppMetrics()`. For each running agent it samples the agent's process tree. `AgentManager.listProcesses()` in `src/main/agent-manager.js` lists the agent processes per chat.
- **History:** a 90-sample ring buffer per metric. Token counts are collected alongside the samples.
- **IPC** (`src/shared/constants.js`): `RESOURCE_SUBSCRIBE`, `RESOURCE_UNSUBSCRIBE`, `RESOURCE_SAMPLE`, `RESOURCE_HISTORY`. Handlers are in `src/main/index.js`. The renderer uses `window.damon.resource` (`src/main/preload.js`).
- **UI:** `ResourcePanel.jsx` shows CPU and memory cards with sparklines, a per-chat agent table, and a per-agent token section. The labels are in Persian and the layout is RTL. It is opened with the Activity button in `ChatSidebar.jsx`, next to Files. `App.jsx` keeps `resourcesOpen` mutually exclusive with the other side panels.
- **Demo stub:** `src/renderer/lib/resourceStub.js` provides the data for the browser-only preview.
- **Tests:** `test/resource-monitor.test.js`, plus a `listProcesses` test in `test/agent-manager.test.js`.
