---
title: Disable agents (right-click)
area: flow
status: current
updated: 2026-11-23
summary: Per-desk enable/disable and how the orchestrator treats disabled agents.
sources:
  - src/main/agent-manager.js
  - src/main/orchestrator.js
---

# Disable agents (right-click)
Right-click an agent's desk to disable or enable it. The state is saved in `settings.disabledAgents`.
- **Flow:** `AgentDesk.jsx` (context menu, dimmed when disabled) → `CompanyFloor.jsx` / `App.jsx` → `window.damon.setAgentDisabled` (`src/main/preload.js`) → IPC `AGENT_SET_DISABLED` (`src/shared/constants.js`) → handler in `src/main/index.js`, which passes `disabledAgents` to `runPrompt` → `AgentManager.disableAgent` (`agent-manager.js`).
- **Orchestrator (`orchestrator.js`, `disabledAgents` option):** disabled agents are skipped in routing. If `aminDamon` is disabled, the prompt errors instead of running.
- **Tests:** `test/agent-manager.test.js`, `test/orchestrator.test.js`.

---

**Related:** [orchestration](../../architecture/orchestration.md)
