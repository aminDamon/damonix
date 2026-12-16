# Goal mode

Goal mode lets a chat run toward a goal over several iterations, with a spending cap and a per-run iteration limit.

## Decisions

- **UI-gated, off by default.** Goal mode is controlled by a per-computer Target toggle in the main chat textbox (`src/renderer/components/ChatSidebar.jsx`, with `useGoalToggle` / `useGoal` / `GoalStatusBar` in `src/renderer/components/GoalControls.jsx`). It is off until the user turns it on on that computer. When the license system locks `goal`, `ChatSidebar.jsx` shows a lock badge on the Target toggle; this display is hidden while the license system is dormant (`DAMON_LICENSE` off). Sending a prompt with the toggle on starts the goal; the text comes from the textbox. "Max budget" is required on API-key providers and optional on CLI providers.
- **Status bar controls.** `GoalStatusBar` offers pause, resume, cancel, set cap (`GOAL_RAISE_BUDGET`) and answering a pending agent question (`GOAL_ANSWER`).
- **Fresh team per goal.** Lifecycle: on `GOAL_START`, leftover goal-team agents of the chat are cleared first (`manager.resetAgent`, then `registry.clearSession` in `src/main/index.js`), so every goal starts with a fresh team. Iteration 0 then builds the team before any routing, unless `goal.agents` is already set (resume), in which case the team step is skipped.
- **Team first.** Iteration 0 builds the goal team before any routing. The team step (`requireTeam` option) gets one retry. Events: `team`, `team_ready`, `team_failed`. If the team still fails, the run pauses with reason `team`.
- **Team-only routing.** After the team exists, the orchestrator routes only to team agents plus reviewer and docs. If the model does not route, it is asked again twice, then forced to give a final answer. There is no `asking` fallback and no fast-route timeout in goal mode.
- **Cabinet grant per agent.** Dynamic agents get a validated `cabinet` grant from `src/main/goal-cabinet.js` (`normalizeCabinetPerms`: four strict booleans `cabinet:{read,edit,tick,add}`; delete and QA are never grantable). `filterCabinetProposal` drops what the grant does not allow, and `describeCabinetProposal` gives the human-readable summary. `cabinetPerms(sessionId, id)` in `src/main/agent-registry.js` returns the stored grant. The agent prompt gets the grant through `cabinetGrantPrompt`.
- **Cabinet auto-apply or refuse.** In `handleCabinet` (`orchestrator.js`), allowed proposals are applied automatically and denied ones are refused. Each cabinet action is recorded in `goal.history` with type `cabinet` and fields `agent`, `summary`, `ok`, `perms`, `dropped`. `auditCabinet` in `goal-store.js` writes these entries.
- **Pause reason `team`.** A goal paused because the team could not be built has `pauseReason: 'team'`, alongside the existing reasons.
- **Agent notes are in memory.** `setAgentNotes` / `takeAgentNotes` in `goal-store.js` hold notes reported by the agent registrar. They are not persisted.
- **Not sent with a goal start.** Attached rules and temporary skills are not included in a goal start.
- **Not shown in the 3D floor.** Goal agents appear in the 2D floor (`CompanyFloor2D.jsx`, "Goal team" zone, dashed cards with no enable/disable menu) and in `TeamControls` after the built-in agents. The 3D floor does not show them.
- **Spending cap required for API-key providers.** A run that uses an API-key provider needs a goal spending cap before it can start. The cap is raised through `GOAL_RAISE_BUDGET`.
- **Iteration limit per run.** `GOAL_LIMITS.MAX_ITERATIONS` still applies to every run, regardless of budget.
- **Feature gate (dormant).** Goal mode, Gmail (`EMAIL_CONNECT`, `EMAIL_SET_READ`) and the blog agent are checked by a feature gate in `src/main/license-features.js` (`createFeatureGate`, `FEATURES`). The gate is enforced only when `DAMON_LICENSE=1`; otherwise it is dormant and nothing is locked. The feature ids (`goal`, `gmail`, `blog`) match `server/src/plans.js`. A locked call returns `{ ok:false, code:'FEATURE_LOCKED', error }`. No new IPC channel or setting was added. The renderer does not yet handle `FEATURE_LOCKED` specially, so it only shows the error text.

## Implementation notes

- **IPC:** `GOAL_GET`, `GOAL_START`, `GOAL_PAUSE`, `GOAL_RESUME`, `GOAL_CANCEL`, `GOAL_RAISE_BUDGET`, `GOAL_ANSWER` (requests from the renderer), and `GOAL_UPDATE`, `GOAL_BUDGET_REACHED` (events from main to renderer). Defined in `src/shared/constants.js`. The `GOAL_START` payload is unchanged.
- **Preload:** `window.damon.goal` exposes get, start, pause, resume, cancel, raiseBudget, answer, onUpdate and onBudgetReached (`src/main/preload.js`).
- **Main process:** `src/main/index.js` creates a `GoalStore` (key `goals` in the per-user store) and a `goalRuns` map. Each chat runs `runGoal` through `sendPromptImpl` with a `goalHook(projectPath, …)` that merges `goalPromptOptions` into `runPrompt`. `goalPromptOptions` takes a `cabinet` dependency (`cabinetStore.apply` and `index`, with a `cabinet:changed` broadcast) and returns `restrictBuiltins`, `cabinetGrant`, `cabinetIndex`, `applyCabinetAuto` and `auditCabinetDenied`.
- **Prompts:** `GOAL_MODE_RULES` and `GOAL_MODE_REMINDER` in `src/main/prompts.js` cover team-only routing and the `cabinet` field; `GOAL_TEAM_RULES` covers the team step.
- **Cost:** the real per-task cost is tracked as `control.costUsd` and returned as `costUsd`.
- **Deletion:** `SESSION_DELETE` also removes the chat's goals.
- **Tests:** `test/goal-team.test.js` (team step, cabinet grants and filtering, pause reason `team`).
