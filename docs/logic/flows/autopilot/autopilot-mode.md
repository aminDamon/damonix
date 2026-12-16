---
title: Autopilot mode (aminDamon runs one mission end to end)
area: flow
status: current
updated: 2026-12-07
summary: A third per-project mode next to Team and Founder. The user gives aminDamon one Markdown brief, a token budget for the whole mission, a time (1 hour to 90 days) and a power level. He first checks whether time and tokens fit (the user decides when they do not); then he plans like a senior team, decides the staff, spreads his work sessions over the time paced to the budget, and reports live. Nothing else waits for the user.
sources:
  - src/main/autopilot-store.js
  - src/main/autopilot-main.js
  - src/main/autopilot-runner.js
  - src/main/autopilot-prompts.js
  - src/main/autopilot-advisor.js
  - src/main/providers/autopilot-policy.js
  - src/main/providers/autopilot-quota.js
  - src/main/providers/account-limits.js
  - src/main/providers/codex-runtime.js
  - src/main/founder-store.js
  - src/main/agent-manager.js
  - src/main/process-guard-hook.js
  - src/main/power-level.js
  - src/main/founder-runtime.js
  - src/main/founder-prompts.js
  - src/main/installer.js
  - src/main/usage-calibration.js
  - test/autopilot-codex.test.js
  - src/renderer/components/AutopilotAdvisor.jsx
  - test/autopilot-limits.test.js
  - test/usage-calibration.test.js
  - src/main/orchestrator.js
  - src/main/index.js
  - src/main/preload.js
  - src/shared/constants.js
  - src/renderer/App.jsx
  - src/renderer/lib/useAutopilot.js
  - src/renderer/lib/autopilotStub.js
  - src/renderer/components/AutopilotFloor.jsx
  - test/autopilot.test.js
---

# Autopilot mode

Each project runs in one of three modes, switched with the **Team | Founder | Autopilot** toggle at the top of the office floor:

- **Team**: the built-in team of specialists.
- **Founder** ([founder-mode](../founder/founder-mode.md)): aminDamon builds and runs his own company; the user approves auto tasks, installs, cabinet and rules changes, and extra hand-offs.
- **Autopilot**: Founder mode with the user out of the loop. The user hands aminDamon **one mission** and comes back for the results.

Autopilot is built on the Founder engine (`founders.isEnabled` is true in both modes). The company, memory, skills, MCP grants, health flags, cost policy and review rules all apply unchanged. Switching between Founder and Autopilot keeps the company. Leaving Autopilot pauses a live mission; it resumes only when the user presses Resume back in Autopilot mode.

After an app update the main process must be restarted. An older main process ignores the `autopilot` mode, and the renderer then shows an error instead of claiming Autopilot is on.

## Provider selection

Each run uses the selected Claude Code or Codex account. Changing provider during a run takes effect on the next run. The first run on the new provider records the switch in the journal. Both providers use the same project tier, scheduling safety net, budget release, caps and final reserve.

On Codex, model IDs come from the CLI catalog and the bundled fallback list. Luna or mini models cover inexpensive tasks, Sol covers routine work and Astra is a premium route upgrade. Effort ranges from low to high. When discovery supplies only premium IDs, routine hires use the account default. An employee's stored model is checked against the new provider. A premium or high-effort route requires `upgrade_reason` and expires at the end of the prompt. Employees use installed skill files by path and produce local designs when hosted design tools are unavailable. Shared Codex skills install under `.agents/skills`. Employee-specific skills keep their project or account scope.

Codex runs with approval policy `never`. The director and advisor have read-only sandboxes and external MCP tools disabled. Writing employees have workspace-write sandboxes. Damonix supplies its process guard as a session-scoped Codex `PreToolUse` hook and grants trust to that hook's exact definition for the invocation. This requires a CLI supporting `hooks/list` and per-hook trust. The guard checks shell commands for protected process names, PIDs and the dev port. The hook can reject recognizable shell commands. If OS process enumeration fails, PID checks can miss their target. Arbitrary programs and external MCP tools require OS-level isolation for a stronger guarantee.

## The mission

The user fills in the mission form on the **Mission** view (`AutopilotFloor.jsx`):

| field | rule |
|-------|------|
| Mission file | a `.md`/`.txt` file (drop, choose or paste), 20 to 120 000 characters. It says what to build from zero, or what to improve in an existing project. |
| Title | first Markdown heading of the file, editable. |
| Token budget | for the **whole mission**, 100K to 1000M (presets 300K … 20M, or a custom value like `3.5M`). |
| Time | 1 hour to 90 days: presets 1 h, 3 h, 6 h, 12 h, 1 day, 3 days, 1 week, 2 weeks, 1 month, or a custom number of hours/days. |
| Power | `low` / `medium` (default) / `high`: the models and review strictness of every task of the mission. |

`AutopilotStore.start` creates the mission with status `assessing`. The clock (`startedAt`/`endsAt`) has **not** started yet. One live mission per project; a new one moves the finished one to `archive` (last 5, brief shortened).

### Statuses

`assessing` → (`review`, waiting for the user) → `kickoff` → `running` → `finishing` (final report) → `completed`.

- The user can `pause`/`resume` at any time, **Finish now** (`finishing`, only after the start), or **Stop** (`stopped`, no final report; the running mission run is cancelled).
- In `review` the user can `accept` (start with the current values), change the values (Edit) and then `accept`, or `reassess`.
- The work time running out, or the work budget being used up, moves `kickoff`/`running` to `finishing`.
- A paused mission keeps its deadline.

### Runs

Every unit of work is a **run** with its own new chat, shown in the sidebar and titled `🔎 Assessment · …`, `🚀 Kickoff · …`, `🧭 Check-in · …`, `🏁 Final report · …`, or `⏰ <session> · …` for auto tasks. One mission run at a time per project. Every mission chat runs at the mission's power level (`setChatPower`, and `power` passed to `runPrompt`).

| kind | started by | what aminDamon does |
|------|-----------|---------------------|
| `assess` | the runner, right after start | Reads the brief and glances at the project, with no routing, hiring or file changes (`assessPrompt`). He judges `time` and `tokens` separately (`ok` / `too_little` / `too_much`), gives an estimate and a suggestion, and writes a short summary plus his intended approach. Both `ok` start the clock (status `kickoff`); anything else waits in `review`. A run with no usable assessment is retried once after 5 min, then the user decides. |
| `kickoff` | the runner, when the clock starts | Studies the project and writes a plan in best-practice order with 3-12 milestones. He splits the work budget and the time into a schedule of sessions (`auto_task` + `autopilot.schedule`), decides the staff and starts the first work (`kickoffPrompt`). A failed kickoff is retried after 10 min, at most 3 times. A kickoff cut off by its cap counts as done. |
| `auto` | his own auto tasks (`AutoTaskRunner`) | The work session he scheduled. It is recorded by the runner's `began`/`finished` hooks (`autoTaskBegan`/`autoTaskFinished`). |
| `checkin` | the runner | Runs when nothing of his is scheduled within the schedule window (a quarter of the duration, 30 min to 12 h), the last run ended at least `checkinGap` ago (duration/8, 15 min to 6 h), and the pace allows it. Also runs right after the user replaced the brief. He does the next most valuable work and makes sure the rest is scheduled (`checkinPrompt`). |
| `final` | the runner, in `finishing` | No routing or new work. He writes the final report from all run reports (`finalPrompt`), including his estimate versus the actual use. Its answer becomes `mission.final.report` and the mission is `completed`. |

A run ends with its task (`promptHooks().ended`, from the `finally` of `sendPromptImpl`). If the prompt never started (task limit, license gate), the runner's own `done` closes it. Runs still `running` at startup become `interrupted`; an interrupted assessment is tried again. Five seconds after a run ends, the chat's idle agent processes are stopped (`releaseSession`). The chat history stays.

## Pacing: budget and time (`paceOf`)

Tokens are input + output + cache writes of every agent turn in a mission chat (same definition as the Usage panel; cache reads are not counted).

| value | rule |
|-------|------|
| `target` | 93% of the budget (`TARGET_SHARE`): the whole mission, final report included, is planned to end around here. For 2M that is 1.86M. |
| `finalReserve` | 4% of the budget, 12K to 150K: kept for the final report. |
| `workCap` | `target − finalReserve`: the work budget. When the mission's use reaches it, the run is stopped and the mission goes to `finishing`. |
| `finalMargin` | 6% of the duration, 10 min to 3 h: the work ends (`workEnd`) this long before the deadline, so the final report is ready in time. |
| `released` | The share of the work budget released by now: `workCap × (front + (1 − front) × elapsed / workSpan)`. `front` is 0.5 for ≤ 3 h, 0.3 for ≤ 1 day, 0.2 for ≤ 1 week, 0.12 beyond. |
| `ahead` | `used + minStart > released`: no new session (auto task or check-in) starts until `nextAt`, when the release catches up. `minStart` = 2% of the budget, 8K to 100K. |
| run cap | Set when a run starts. Work runs get `released + 8% slack − used`, at most 45% of the work budget and at least `minStart`. The assessment gets 5% of the budget (15K to 120K). The final run gets up to twice the reserve, within the budget. |

When a cap is hit, `onUsage` calls `stopTask(…, 'budget')`, once per run. A run still going `grace` (min(20 min, margin/2)) after the work end, or a final run 15 min after the deadline, is stopped by the runner's `sweep` (`overdueRuns`, `stopTask(…, 'time')`). A stopped run is recorded as `stopped`, with aminDamon's cancellation summary as its report.

In an Autopilot project every auto task follows the mission. It runs only while the mission is `running`, before the work end, not ahead of the pace, and with no other mission run going (`holdsAutoTask` → the `AutoTaskRunner` `list` filter). A held slot runs at the next possible tick. Back in Founder mode, the mission's own tasks keep waiting for the mission. When a mission ends, its active tasks are paused (`sweep`).

## No approvals (what "autonomous" changes)

For every task of a project in Autopilot mode, `sendPromptImpl` gets `autopilotMain.promptHooks(...)` (null for other projects). It passes:

- **`autonomous: true` to `runPrompt`** (`orchestrator.js`).
  - Hand-offs get `LOOP.AUTOPILOT_FREE_PASSES` (8) free passes, then `EXTRA_PASSES_AFTER_CONFIRM` (2) are confirmed automatically.
  - An agent's `WHY_QUESTION` gets `AUTONOMOUS_ANSWER` once ("decide, state the assumption, continue"), and the user is never asked.
  - When the founder review limit closes, he records the open findings and schedules the fix.
- **`power`**: the mission's power level replaces the chat's own.
- **Cabinet and Rules** proposals are applied at once and journaled.
- **Installs** (skills, MCP servers, the post-answer summary installs and founder `mcp_add`): `proposeInstallChanges(..., { autoApprove: true })`. An allowlisted source is preferred; a new source is added to the allowlist. Every result is journaled. Catalog skills (`skill_add`) and self-written skills (`skill_write`) install without a dialog, as in Founder mode.
- **Auto tasks**: every proposed task or change is approved through `founders.decideAutoTask(…, 'approve')` (`approvePendingAutoTasks`) and stored in `mission.autoTaskIds`.
- **Idea proposals** are off (`proposeIdeas: null`).
- **Live feed**: every orchestrator progress event goes to `activity(ev)`, which adds a line to the running run's `live` list (newest first, at most 30).
- `ask_user` still records a "Needs you" item; aminDamon works around it.

The only decision left to the user is the assessment `review`.

## What aminDamon is told

His director prompt is the Founder one. Every task of an Autopilot project adds the **mission block** (`missionBlock`, via `wrapFounder(...).context`). It contains:
- status, progress and the **POWER** guide (which models per kind of work)
- **TIME** (now, start, work end, deadline)
- **BUDGET** (total, used, target, final reserve, work budget left) and **PACE** (released, ahead/next start, typical run size)
- **THIS RUN** (its cap)
- `AUTOPILOT_RULES`
- the brief (cut to 8 000 chars; the assessment and kickoff get it whole), his assessment approach, plan, milestones, schedule, additions and the last 3 run reports

`AUTOPILOT_RULES` cover:
- No approvals: he owns the result, never waits, and uses `ask_user` and works around it.
- **WORK LIKE A SENIOR TEAM**: understand → foundation (structure, tooling, scripts, README) → design system before screens (tokens, base components, dark mode, RTL) → data/API → features as thin vertical slices, each checked → hardening → handover. In an existing project he keeps its conventions.
- **The brief**: deliver what it asks first. He may add clearly valuable things that fit scope, time and budget, listed in `autopilot.additions`.
- **Staff**: lean, and he equips people instead of hiring more.
- **Models**: `model`/`effort` per route, switching between hand-offs. Upgrades to Opus need an `upgrade_reason` (founder cost policy).
- **Training**: he trains himself (`learn`/`coach`).
- **Pacing**: a budget for the whole mission, ending at about 93%, with sessions spread over the time, each with a goal and a token allocation.
- **Scheduling**: `auto_task` sessions that all end before the work end, often dated `once` (`"at":"YYYY-MM-DD HH:MM"`) or `interval` sessions for short missions.
- **Quality**: no commits unless the brief asks.
- **Report**: every run ends with `"autopilot": { report, plan, milestones, schedule: [{ at, title, goal, tokens, milestone }], additions, progress, complete }`.

`POWER_GUIDE`:
- **low**: Haiku/Sonnet, low effort.
- **medium**: Sonnet, with Opus (high effort, `upgrade_reason`) for architecture, design system, complex logic and stubborn bugs.
- **high**: Opus with high effort for planning, architecture, design system, core features and reviews; Sonnet for routine work.

The orchestrator's own power note (`power-level.js`, founder variant) and review strictness follow the same level.

`AutopilotStore.applyDecision`:
- The assessment is accepted only before the start or in the assess run.
- It saves the plan (max 6 000 chars) and merges the milestones by id or title (newly done ones are journaled).
- `schedule` replaces the list, sorted, with unreadable dates dropped. It warns him when the planned tokens exceed the work budget left, or when sessions fall after the work end.
- It stores `additions` (max 20), clamps `progress`, and stores the report on the chat's run. A chat the user opened himself gets a journal entry instead.
- `complete: true` moves the mission to `finishing`.

## Project tier (how much expertise the mission buys)
aminDamon judges a **project tier** at the assessment (`assessment.tier`, `tier_why`) or, for older missions, in the next run (`autopilot.tier`). It is stored on the mission (`tier`, `tierWhy`, `tierAt`; `parseTier` in `autopilot-store.js`), journaled when it changes, shown in every mission block (`PROJECT TIER:`) and as a chip in the hero. The rules (`TIER_GUIDE` in `autopilot-prompts.js`):
- **personal:** a tool for the user or a small team, local or private, with no other people's accounts, no payments and no sensitive data.
  - Staffing: the company stays lean, as before.
  - UI: the UI builder gets `frontend-design`, plus `ui-ux-pro-max` for a design system.
  - Hardening: the basics, a dependency audit and one run with realistic data.
- **product:** other people will use it, or the budget clearly buys a polished result. It adds:
  - `ui-ux-pro-max` and `web-design-guidelines` for the UI; a designer only for a large UI
  - a security pass (`differential-review`, `sharp-edges`, `semgrep`) after the auth/data features and before the handover
  - performance checks with realistic data volumes, accessibility checks, and tests for every core flow
- **critical:** money, health, legal, personal or secret data, auth for others, or regulated software. It adds:
  - a dedicated security employee who writes a threat model before the code and reviews every auth/data/payment change
  - a supply-chain audit, secrets and config checks, and load measurement
  - a "needs a human review" list, recorded with `ask_user`
- **Budget share:** specialists and extra checks may take about 15% (product) or 25% (critical) of the work budget. If the budget cannot carry the tier, he says so at the assessment.
- **Heavy tasks are strict in every tier.** These are auth, payments, crypto, data model changes and migrations, user-driven file/shell/IPC access, deletes and public endpoints. They get:
  - the stronger model
  - an explicit review
  - a test that proves the safe behaviour

  Routine work stays light, even in a critical project.
- **Research tasks** get `WebSearch`/`WebFetch`. Builders do not keep web tools by default.
- **MCP servers and skills** are attached only when the work uses them.
- **`ui-ux-pro-max`** is in the skill catalog (`agent-catalog.js`, repo `nextlevelbuilder/ui-ux-pro-max-skill` pinned to a commit, with a file manifest). Its search scripts need Python 3.

## Time over with budget left, and downtime (`extend`)

The final report is written on its own only when the work budget is used up, when aminDamon reports `complete: true`, or when the user presses Finish.

- **Time over, budget left:** at the work end, `nextAction` pauses the mission (`status: paused`, `timeUp` set) instead of writing the final report. "Resume" is refused until the time is extended.
- **`extendHint(m, now)`** (in `get()` as `mission.extendHint`):
  - **When it applies:** the time is up, an older mission ended by its time with budget left, or planned sessions after the last work run did not start (the app was off or offline).
  - **What it gives:** the missed sessions, the downtime, the work budget left and suggested hours (their planned span + 2 h + the final margin, at least 6 h).
- **`extend(projectPath, { hours })`:**
  - The deadline becomes now + hours (whole hours from the start).
  - The missed sessions, and every later one, move to start 10 minutes from now with the same spacing. They are squeezed into the new work time if needed.
  - The mission runs again. A completed one reopens: `final` is cleared, and the old report stays in its run.
  - The extension is journaled.
- **Main (`extendMission`):**
  - The app-made tasks of the old slots are cancelled, because a held once-task would otherwise run at once. The mission's other paused tasks are resumed.
  - The weekly tracker counts again (`calibrator.track` revives an ended tracker).
  - `ensureScheduled` makes the new sessions.
- **UI:** the Extend card (suggested / 24 h / 48 h / 72 h or custom hours, the new deadline, the moved sessions) with "Extend & reschedule", and "Write the final report now" while paused.
- **Late final run:** a final report started after the deadline (the app was off) gets 30 minutes from its start before it counts as overdue.

## UI (`AutopilotFloor.jsx`)

- **Mode toggle** (`App.jsx`): Team | Founder | Autopilot. `api.founder.setMode(projectPath, enabled, mode)` sends `{ mode }` to `founder:set-mode`. If Autopilot did not really turn on (an old main process), an error asks the user to restart the app.
- **View toggle** in Autopilot: **Mission** | 2D | 3D (the Founder company floors).
- **Mission form**: file, title, budget, time and power cards, and a 3-step "What happens" (check → work → report). The button is **Check & start**.
- **Hero**: status, power chip, an "ahead of pace" chip, and Pause/Resume, Finish now, Edit (budget, time, power, replace the brief), Stop (inline confirm), Export. Four stats:
  - progress
  - budget meter, with a grey mark at the planned end (93%) and a purple mark at the share released by now
  - time left, with a mark at the work end
  - runs
- **Assessment card**: while `assessing` it shows progress. In `review` it shows the time/token verdicts, his estimates and suggestion, his summary and approach, and the buttons **Use his suggestion & start**, **Start with my values**, **Change values** and **Check again**.
- **Live now**: the running run with a pulse, elapsed time (ticks every second), tokens against its cap, the latest activity lines and "Open chat". When idle it says when the next work starts (e.g. ahead of the pace: "next work around 14:30").
- **Planned sessions** (rail): his `schedule` as a timeline (time, relative time, tokens, milestone, goal), the planned total against the work budget left, and the auto tasks behind it.
- **Final report** card when there is one.
- **Tabs**: Reports (every run, newest first and open, with tokens/cap), Plan & milestones, His additions, Journal, Brief.
- **Rail**: Needs you, Team, Earlier missions.
- **Export** (`autopilot:export`): one Markdown file with the final report, assessment, additions, milestones, plan, every run report, the journal and the brief.
- **Browser preview**: `autopilotStub.js` holds a sample running mission; a new mission shows the `review` step. `wrapFounderStub` makes the 3-way setMode work.

## One session = one chat

Every run handles only its own goal. The next piece runs in the next scheduled session, in a new chat with a fresh context.
- **Prompt:** the rules make this explicit. `autopilot.schedule` is only the report of the plan; a session without its `auto_task` never runs.
- **Kickoff cap:** `KICKOFF_SHARE` is 12% of the work budget, at most the normal run cap. This keeps the kickoff to the first piece.
- **Safety net (`ensureScheduled`):** runs after every run's decision and on every runner tick.
  - Every future schedule entry without a mission auto task within 45 min becomes a one-time auto task made by the app. Its stand-alone prompt names the session goal and milestone; if that goal is already done, the session takes the next undone milestone.
  - App-made tasks are listed in `m.madeTaskIds`. They are removed when aminDamon's own task takes their slot, or when the session left the schedule.
- **Why it was added:** in a real mission, aminDamon wrote a schedule but created no auto task, and did four phases in the kickoff chat.
- **Restart and sign-in:** `interruptRuns` also runs when a user's store is bound (sign-in). Founder `interruptAutoRuns` does the same. At start-up no user is signed in, so the start-up sweep saw only the empty store and a cut-off run stayed "running" for good.

## Resuming a cut-off run

A run that is cut off continues from where it stopped. This covers three cases:
- the app was closed or the computer restarted (`interruptRuns` at start-up)
- the network was lost
- a provider usage limit was hit

How it works:
- **Detection:** `transientOf` recognises network errors (connection error, ENOTFOUND, 5xx/529) and limit errors (usage limit, 429, "limit reached|<epoch>"). Ordinary errors and stops by a cap or by the user are not resumed.
- **Pending resume:** the store keeps `m.resume = { runId, rootId, kind, sessionId, reason, notBefore, tries }`.
- **When it runs:**
  - after a restart: 1 minute
  - after a network error: 2 minutes, and only once the runner sees the app online
  - after a limit: when the limit resets (the epoch in the error, or a full 5-hour/weekly reading), else 30 minutes
- **What waits for it:** while a resume is pending, nothing else starts: no check-in, kickoff or auto task (`canRunAuto` is false).
- **Where it runs:** `launchResume` continues in the SAME chat when it still exists, so aminDamon and his agents get their CLI conversation back (`--resume` on Claude, `exec resume <thread-id>` on Codex). Codex saves the thread ID when the stream starts. A missing Codex thread restarts with the task and mission context. A provider switch starts the resumed work in a new chat.
- **The resume prompt (`resumePrompt`):**
  - what happened
  - the run's last steps (its live feed)
  - check `git status`/`git diff`, then finish or revert half-done edits
  - continue without redoing finished steps
  - the original task text (kept as `run.prompt`, up to 12K chars)
- **Limits:** a chain is resumed at most `RESUME_TRIES` (4) times.
  - When the work time ends, a pending work resume is dropped and the final report comes next.
  - A cut-off or failed final report is written again (this fixed a mission that stayed in `finishing` for good). If it still fails, the mission completes with a note that the report could not be written.
- **UI:** a "resuming a cut-off run" chip and a Live-now line show the reason, the time and the try.
- **Tests:** `test/autopilot-resume.test.js`.

## Subscription limits (`usage-calibration.js`)

Codex reads `account/rateLimits/read` through the existing CLI app server. Only account windows labeled `5-hour` or `Weekly` drive those controls. Missing windows disable their respective controls in setup and editing. Without comparable windows the token budget alone determines pacing. The weekly fallback is the account's increase since tracking began. Once enough samples arrive, the estimate uses Damonix's Codex budget tokens per percentage point. External clients can contribute to the account increase. Codex stores readings, samples and trackers under `usageCalibrationCodex`. Claude keeps its existing `usageCalibration` data and price weighting.

The Claude CLI reports how much of the account's limits is used (`get_usage` control request in `providers/account-limits.js`; no model call, no tokens): the 5-hour window and the weekly window, in whole percent, for the whole account. It never says which session used it, so the app learns a rate:

- **Sampling:** `UsageCalibrator` reads the limits every 15 min, or every 5 min while a mission run is going (for the selected account), plus once when a mission starts. The "refresh" button reads them at once (`autopilot:account-refresh`).
- **Local spend:** `LogScanner` reads the new lines of every local Claude Code session log (`~/.claude/projects/**.jsonl`, up to 3 folders deep; written by the app's agents, terminals and IDEs alike). Each reply is counted once (the same message id is written per content block). Lines older than the previous scan (copied by resume/fork) are ignored. The spend is weighted at API list prices (`anthropic-runtime` `PRICING`, cache reads included), so Opus counts more than Sonnet. The first scan after a start is only a baseline.
- **Segments:** between two samples where the percent ticked up, the local spend of that span is one segment (spend per 1%). A gap of more than 40 min, a baseline scan or a window reset breaks the open segment.
- **Rate:** `estimateRate` takes the last 30 segments (21 days) and their median. Segments below 0.55× the median are dropped: use from claude.ai, the phone or another computer raised the percent without local spend. Segments above 2.5× are dropped too. The rate is the ratio of sums of the rest. Confidence: low (1-2), medium (3-7) or high (8+) segments. Segments and trackers persist in the root store (`usageCalibration`), since the Claude login belongs to the computer.
- **Mission share:** every Claude Code turn of a mission adds its weighted spend (`usage.weightedUsd`, `run.weightedUsd`, and `usage.fiveUsd` for the current 5-hour window). Share of the weekly limit = weighted spend / rate. Before any calibration, the tracker's whole-account increase since the mission began is used instead; this counts the user's other use too, so it errs on the safe side. When both exist, an account-based cross-check is shown: account increase × the mission's part of the local spend.
- **`maxWeeklyPct` (optional, 0.5-100):** a warning only. The app still computes the share, its 93% target and its release over the time for the meters, but the cap never holds a session, cuts a run's token cap, stops a run (also not the final report) or ends the mission. Once the share reaches the cap, the journal gets one warning (`mission.weekWarned` = the cap value; a new cap value warns again). Only the token budget or the time ends the mission.
  - Ahead of that pace, no new session starts.
  - A run's token cap also follows the room left.
  - A work run is stopped once the work share is used (`over: 'pct'`).
  - The mission then goes to `finishing`.
- **`fiveHourGuard` (default 80%, null = off):** while the account's 5-hour window is at or above the guard, no new run starts (assess and final excepted) until it resets. A reading older than 45 min does not hold anything. A running session finishes.
- aminDamon sees an `ACCOUNT LIMITS` line in his mission block. The assessment converts the % cap to tokens with the measured rate.
- **UI:** the "Your Claude limits" card shows:
  - 5-hour and weekly use, the guard mark, the mission's share with its target and released marks, and the rate (1% ≈ N tokens).
  - A per-run "≈ x% weekly".
  - A hero chip while the guard holds.
  - In the form: a "% of the weekly limit" field with "Use as the token budget", and the 5-hour guard.

## Advisor chat (`autopilot-advisor.js`, `AutopilotAdvisor.jsx`)

A plain consultant chat in the Mission view: next to the mission form, and as the "Advisor" tab of a running mission.

- **Process:** one persistent agent per project (manager session `autopilot-advisor:<projectKey>`, dynamic agent `advisor`).
  - Read-only tools (`Read`/`Grep`/`Glob`), no MCP, no browser, no project `CLAUDE.md`, effort medium.
  - The model is picked in the chat (Haiku 5.5, Sonnet 5 / 5.5, Opus 5.5, Fable 5.2; default Sonnet 5.5). Codex offers the account catalog and remembers its selection separately.
  - A model change or reset stops the process. Codex runs one CLI process per turn and resumes the advisor thread. Provider changes replay the shared summary and recent messages into a fresh conversation.
  - After a restart the earlier conversation (about 16K chars, newest kept) is replayed into the first message.
- **Prompt:** `ADVISOR_PROMPT` explains how Autopilot works:
  - assessment, pacing, power, rough sizes
  - what it cannot do (installers, signing, manual tests, logins)
  - how to ask a few focused questions, review a brief and write a good one
- **Every message carries** the facts (`advisorFacts`): the time, the account limits and calibration, and the mission state. When it changed since last sent, it also carries the mission form (or the live mission): values and brief text. An attached `.md` file is sent whole (120K chars max).
- **Proposal:** a reply may end with a `MISSION_PROPOSAL` … `MISSION_PROPOSAL_END` block (title, budget_tokens, duration_hours, power, max_weekly_pct, five_hour_guard, brief_name, `BRIEF_BEGIN`…`BRIEF_END`). `parseProposal` cuts it from the text and the UI shows a card:
  - **Apply to the form:** fills the form; the user still presses "Check & start".
  - **Apply to the mission:** an inline confirm, then `store.update`.
  - **Save .md…:** a save dialog.
  - Nothing is applied without a click.
- **Files:** up to 6 text files per message (.md, .txt, .json, code…), with the clip button or by dropping them on the chat. Each file is at most 120K chars, and 200K chars together; PDF, images and Office files are not accepted.
- **Context management:**
  - Each turn sends the facts (small) and the user's text. The mission form is sent only when it changed.
  - The header shows the process context in tokens. Codex uses rollout context when available and a character estimate when telemetry is missing.
  - Past `COMPACT_AT` (60K tokens), the advisor writes a structured summary: goal, project, the brief, decisions and numbers, open questions, attached files. The process is then stopped. "Compact" does the same on demand.
  - A fresh process (after a compaction, a restart or a model change) gets the summary, then the messages since it (24K chars), then the text of their files (40K chars, newest first).
  - Only the newest 8 file texts are stored. Older ones keep their name and are marked "summarised".
  - A failed summary falls back to the latest messages.
- **Persistence:** stored per account under `autopilotAdvisor` (120 messages, plus the summary). Turns pass the license gate; a failed turn becomes an error message and restarts the process.

## Storage and IPC

- Per-account store key `autopilot` → `{ [projectKey]: { projectPath, on, mission, archive } }`; the shape is at the top of `autopilot-store.js`. Missions from the first version (weekly budget, days) are migrated on load (`migrateMission`): budget = weekly × weeks, days → hours.
- IPC (`IPC.AUTOPILOT_*`, `window.damon.autopilot`):
  - `autopilot:get`
  - `autopilot:start` (`{ brief, briefName, title?, budgetTokens, durationHours, power }`; refused unless the project is in Autopilot mode)
  - `autopilot:update` (the same fields, partial)
  - `autopilot:control` (`pause|resume|finish|stop|accept|reassess`)
  - `autopilot:export`
  - event `autopilot:changed { projectPath }`
  - `autopilot:account-refresh`
  - the advisor: `autopilot:advisor-get | -send | -model | -reset | -compact | -apply | -save`, and event `autopilot:advisor-changed`

  `autopilot:get` also returns `account` (the calibrator view). `start`/`update` accept `maxWeeklyPct` and `fiveHourGuard`.

  Every call checks that the folder is a registered project (`founderProject`).

## Tests

- `test/autopilot-codex.test.js` covers the Claude prompt byte snapshots, Codex guidance, hire and route caps, quota windows, stream accounting, transient errors, advisor compaction and a provider switch.
- `test/autopilot-tier.test.js` (5): tier parsing, storing and changing, the mission block, the rules and the `ui-ux-pro-max` catalog entry.

`test/autopilot.test.js` (25 tests) covers:
- validation (hours, power) and token counting
- the assessment: fits → clock starts; does not fit → review, then change, reassess or accept; no answer → retry, then review
- pacing: 93% target, reserve, front share, released, ahead/nextAt, halfway release; short-mission margins
- run, work-budget and final caps; time: work end, grace, overdue stop, final report before the deadline
- check-ins, kickoff retries, the `autopilot` field (schedule warnings, additions), the live feed
- controls, updates, auto-task holding, persistence and migration
- prompts and the runner
- a whole assessment + kickoff through the real orchestrator: power note, chats at the mission power, auto task active at once, cabinet applied, live feed, report
- automatic hand-off confirmation and question answering
- usage stops, the sweep, auto-task sessions and the export

Also `test/usage-calibration.test.js` (7: weights, log scanner, segments, outliers, breaks, trackers, the sampler) and `test/autopilot-limits.test.js` (13: cap and guard validation, share, weekly cap as a warning (no hold, no stop, final report kept whole), 5-hour hold, weighted usage, prompts, main glue, the advisor and its IPC, files, compaction).

## Limits / not done

- Live verification uses isolated Electron profiles, local account data and installed CLIs. See the [provider verification report](../../../agent-reports/coding/2026-12-07-autopilot-providers.md) for the observed results.
- **The app must stay open and online**: a slot missed while it was closed starts at the first later tick, and a paused mission keeps its deadline.
- **Unrestricted installs.** Autopilot approves installs of npm MCP servers and skills on its own, including adding their sources to the allowlist. Every install is in the journal.
- **Uncounted one-off turns.** Founder one-off turns (reflection, Explain me) are not counted against the mission budget.
- **Overshoot.** A cap stops a run after the turn that crossed it, so a run can overshoot its cap by about one agent turn. The 7% margin above the target absorbs this.
- **Approximate calibration.**
  - The CLI reports whole percents, and use on claude.ai, the phone or another computer is invisible.
  - The rate is a median over measurements, so expect about ±30% at first.
  - The weighting uses API list prices as a stand-in for how the subscription counts.
  - The advisor and the CLI's own usage reads are not counted against a mission.
- **Rough estimates.** The assessment is aminDamon's own estimate, from rough per-task heuristics in the prompt.
