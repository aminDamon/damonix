---
title: Provider connection (Claude Code / Codex)
area: architecture
status: current
updated: 2026-11-29
summary: Detection, selection and runtimes of the AI providers, plus cost accounting.
sources:
  - src/main/providers/
---

# Provider connection (Claude Code / Codex)
- **Provider connection (app-level, not per chat):** detection, selection and runtime of Claude Code / Codex. `src/main/providers/` (`detect.js`, `claude.js`, `codex.js`, `index.js`: `detectAll`, `resolveActive`, `buildState`, `login`, which starts the login in a terminal). Detection runs at startup and its result is cached for 20 s.
  - Runtimes: `src/main/providers/claude-runtime.js` and `src/main/providers/codex-runtime.js` run agents for the active provider. The Codex adapter is Phase 2.
  - Settings keys in `settings`: `providerChoice` (user's choice), `activeProvider` (resolved by `resolveActive`), `codexBin` (optional override of the Codex binary name). `buildState` returns `needsChoice` when the user still has to pick a provider; the UI then asks for it.
  - IPC channels (`src/shared/constants.js`): `PROVIDER_DETECT`, `PROVIDER_SET`, `PROVIDER_LOGIN`, `PROVIDER_CHANGED`. Preload: `window.damon.provider.{detect,set,login,onChanged}`.
  - UI: `ProviderPanel.jsx` (panel + `ProviderChip`), state in `src/renderer/lib/useProvider.js`, wired in `SettingsPanel.jsx`, `ChatSidebar.jsx`, `App.jsx`.
  - **Switching provider does not affect agents that are already running.** The user must **Clear context** for the new provider to apply.
  - **Codex limitations:** no cost reporting and no file diffs. The `analyze` and `testing` agents are not supported on Codex.
  - **Cost accounting (one baseline).** Only `agent-manager.js` `turnCostOf` keeps a cost baseline, per process, and only for Claude CLI (`total_cost_usd` is cumulative per process, so the per-turn delta is taken from it). The `usage` event always carries `costCumulative:false`. `token-watcher.js` and `index.js` hold no baselines. Codex emits `costKnown:false` and `costUsd:0`, so the `CODEX_PRICE` estimate is not counted as spend and Usage shows "n/a". Codex is also excluded from `goal.spentUsd` and the budget cap.
  - **Codex token usage on resume (`turnCounts`).** Codex CLI 0.172.0 reports the whole thread's total usage when a thread is resumed. `turnCounts` in `codex-runtime.js` turns that total into one turn's usage by taking the difference from the `total_token_usage` in the turn's rollout. Only `in`, `out` and `cr` of the raw records change; no IPC, setting or migration was added.
  - **Repairing inflated Codex ledger records:** `scripts/repair-codex-ledger.js` rebuilds `usageLedger` entries from the rollouts. Preview is the default. `--apply` makes a backup first and refuses while the app is open (it also refuses when a leftover lockfile exists). Options: `--apply`, `--data-dir`, `--codex-home`. Covered by `test/repair-codex-ledger.test.js`.
  - **Tests:** `test/providers.test.js` (`resolveActive`, `buildState`, login validation, claude/codex `detect()` with stubbed run, additions), `test/provider-runtime.test.js` (with fixtures; regression: after a full restart, a resumed CLI's thread total is counted per turn).

---

**Related:** [models-and-effort](models-and-effort.md)
