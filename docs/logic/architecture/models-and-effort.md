---
title: Model and effort choice per agent
area: architecture
status: current
updated: 2026-11-29
summary: Per-chat model/effort selection, aminDamon auto-pick, applying a change to a running agent, typed model-name matching.
sources:
  - src/shared/constants.js
  - src/main/agent-manager.js
  - src/main/orchestrator.js
  - src/main/index.js
  - src/renderer/components/ProviderPanel.jsx
  - test/agent-manager.test.js
  - test/goal-electron.test.js
---

# Model and effort choice per agent
- **Agent model choice (per chat, in memory).** `MODEL_CATALOG` in `src/shared/constants.js` lists the Claude Code models and Codex fallback Astra entries (`gpt-6.2-astra` / `GPT-6.2 Astra` and `gpt-6-astra` / `GPT-6 Astra`). `AgentManager.listCodexModels()` retains both Astra entries when the CLI `model/list` response omits them. `MODEL_DEFAULT_LABEL` is the label for the default. The choice is stored per `sessionId::agent` in `agent-manager.js` and lasts until the chat ends. It is not persisted, so closing the app clears it.
  - **Typed model names.** `resolveRequestedModel` in `agent-manager.js` uses `modelNameParts` and `matchModelName`. Matching ignores case, spaces, dashes, dots and a leading `claude`/`anthropic`, so a typed name such as `Claude Haiku 5.5` resolves to its model ID. On Claude, a bare family name (haiku, sonnet, opus, fable) resolves to the newest version of that family. Covered by `test/agent-manager.test.js`.
- **Agent effort choice (same pattern).** `EFFORT_LEVELS` in `src/shared/constants.js` lists the effort levels, and `EFFORT_DEFAULT_LABEL` is the label for the default. The choice is stored per `sessionId::agent` in `agent-manager.js` (`getEffortChoice`, `setEffortChoice`, `effectiveEffort`). `_spawn` applies the chosen effort to the agent profile. Like the model, it lasts until the chat ends and is not persisted.
  - **aminDamon picks model and effort per task (credit saving):** there is no user dialog any more. Each `route` decision (and each task of `route_parallel`) carries `model` and `effort`; the budget hint no longer asks for a pick on every route; aminDamon keeps the current setting unless a change is a justified upgrade. `orchestrator.js` `applyPick` (called from `sendInner` via `opts.pick`) validates them against `AUTO_PICK` in `constants.js` (Claude: haiku-5-5 / sonnet-5 / sonnet-5-5; Codex: gpt-5-mini / gpt-5-codex / gpt-5; effort low/medium/high only, never Opus, xhigh or max) and calls `setModelChoice` / `setEffortChoice`. Invalid or omitted values are ignored (the agent keeps its current setting). The mandatory `reviewer` call keeps its profile default.
  - **Applying a change to a running agent:** `_spawn` records `state.spec` (model, effort). In `_deliver`, if the wanted spec differs from the running process, `_retireForSpecChange` drops a process that never got a message, or first has it write a context summary (the compress-context path) and replaces it with a fresh process seeded with that summary. If the summary fails, the old process keeps running with its old setting. The choice maps are keyed per chat+agent, so two concurrent tasks that pick different settings for the same agent will make it switch.
  - **Display and direct selection:** `index.js` `MODELS_GET` returns effort data and each agent's model data. In Codex chats, an explicit `aminDamon` choice is used for the picker label immediately, while `actualModel` and agent status continue to report the observed running model. `ProviderPanel.jsx` `ModelChip` opens the picker for Codex and API-key providers and saves through `MODELS_SET_CHOICE`.
  - **Exemptions (`opts.skipModelAsk`):** the mandatory reviewer pass and the `auto_doc` hand-off to `docs` never ask.
  - **Serial questions:** questions go through `modelChain`, one dialog at a time. In `runParallelBatch`, every new target is asked before any task starts, in task order (not at the same time).
  - **Precedence:** Claude Code uses the chosen model over the `DAMON_MODEL_<AGENT>` env override and the profile default. Codex (`codex-runtime.js`) uses `profile.modelOverride`, then `DAMON_CODEX_MODEL_<AGENT>`, then `DAMON_CODEX_MODEL`, then the CLI default.
  - **Running agents:** a choice does not change an agent that is already running. A provider switch still needs **Clear context**.
  - **IPC and UI:** `MODELS_GET`, `MODELS_CHANGED`, and `MODELS_SET_CHOICE` (`index.js` handlers and broadcast) are exposed as `window.damon.models.{get,onChanged,setChoice}` in `preload.js`. `useModels.js` feeds `ChatSidebar.jsx`; `ProviderPanel.jsx` holds the clickable `ModelChip`.
  - **Tests:** `test/agent-manager.test.js` covers both Astra fallback IDs and resolution. `test/goal-electron.test.js` with `test-support/goal-electron.cjs` and `test-support/goal-ui/sidebar.jsx` covers opening the picker, an observed `GPT-6.2 Sol`, and selecting both Astra models through IPC.

---

**Related:** [sessions](sessions.md) · [providers](providers.md)
