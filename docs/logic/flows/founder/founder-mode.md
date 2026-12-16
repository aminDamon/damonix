---
title: Founder mode (aminDamon runs his own company)
area: flow
status: current
updated: 2026-12-02
summary: A second, per-project working mode in which only aminDamon exists at first; he hires, edits, moves and fires employees, manages departments, gives them skills and MCP servers, asks the user for manual actions, and he and every employee keep a long-term memory of the project. Every agent card has "Explain me".
sources:
  - src/main/founder-store.js
  - src/main/founder-memory.js
  - src/main/founder-runtime.js
  - src/main/founder-prompts.js
  - src/main/shell-write-guard-hook.js
  - src/main/providers/claude-runtime.js
  - src/main/providers/codex-runtime.js
  - src/main/auto-tasks.js
  - test/auto-tasks.test.js
  - src/main/orchestrator.js
  - src/main/agent-manager.js
  - src/main/agent-registry.js
  - src/main/agent-catalog.js
  - src/main/goal-ipc.js
  - src/main/index.js
  - src/main/preload.js
  - src/shared/constants.js
  - src/renderer/App.jsx
  - src/renderer/lib/agents.js
  - src/renderer/lib/useFounder.js
  - src/renderer/lib/founderStub.js
  - src/renderer/components/FounderFloor.jsx
  - src/renderer/components/FounderProfile.jsx
  - src/renderer/components/AgentProfileModal.jsx
  - test/founder-store.test.js
  - test/founder-mode.test.js
  - test/founder-cost-policy.test.js
  - test/shell-write-guard.test.js
---

# Founder mode

Each project runs in one of two modes, switched with the **Team | Founder** toggle at the top of the office floor:

- **Team** (classic): the built-in team of specialists, unchanged.
- **Founder**: nobody but aminDamon exists at first. He is founder and CEO, with full authority over the company of **that project only**. Nothing he builds reaches another project.

Switching is refused while a prompt or goal of the project runs. It stops the idle agent processes of every chat in the project and drops their saved CLI conversations, so aminDamon never resumes under the other prompt. The founder company is kept when you switch back to Team, and it returns when Founder mode is turned on again.

## What aminDamon can do (staff operations)

In founder mode aminDamon's system prompt is `FOUNDER_DIRECTOR_PROMPT` (`founder-prompts.js`), not the routing table. His profile gains read-only tools (Read, Grep, Glob), so he can answer from the project himself and learn it. Any reply may carry a `staff` array. It is applied **before** the reply is parsed, so a hire and a route to the new employee can arrive in one reply.

| op | effect |
|----|--------|
| `hire` | new employee: id, title, role, department (created if missing), prompt (required, at least 40 chars), tools (least privilege, filtered to the active provider by `teamCapabilities`), model, effort, `reviews`, `cabinet`. Max 24 per project. Built-in ids are reserved. Rehiring a former employee's id brings its memory back. |
| `edit` | change any field, or `prompt_append`. The employee's process restarts on its next turn. |
| `fire` | moves the employee to `alumni` (memory kept). Its process stops at the next sync. |
| `move` | to another department (created if missing). |
| `dept_add` / `dept_rename` / `dept_remove` | departments (max 10). On remove, members go to `move_to` (default "General"), or are fired with `fire_members: true`. |
| `skill_add` | installs a catalog skill (`agent-catalog.js` `anySkill`, pinned commits) for that employee in this project only. Process-heavy skills (`HEAVY_SKILLS`: verification-before-completion, test-driven-development, systematic-debugging, webapp-testing, receiving-code-review, …) are refused; see [Cost policy](#cost-policy). |
| `skill_write` | aminDamon writes his own `SKILL.md` playbook for an employee (project know-how turned into training). |
| `skill_remove` | the skill folder goes to the OS trash. |
| `mcp_add` | npm MCP server for one employee. It goes through the normal install approval dialog (`proposeInstallChanges`). The grant is keyed per project (`grantKey` = `f<hash8>-<id>`), so another project's `dev` never gets it. `user_action` adds a "Needs you" item. |
| `ask_user` | a manual action only a human can do (login, API key, payment), shown in "Needs you" until the user marks it Done or Skip. aminDamon sees the answers (and the user's note) on the next task. Duplicate open requests are merged. |

Problems with an op are reported back to aminDamon on his next turn, and the op is skipped. Successful changes are appended to the final answer (`👔 Hired …`, `🚪 Let go …`) and recorded in the company timeline.

### Proactive management (no "hire" needed in the prompt)

aminDamon manages on his own judgment (`PROACTIVE MANAGEMENT` in `FOUNDER_DIRECTOR_PROMPT`). Before routing, he checks that someone on staff owns the work, with the right tools, skills and MCP servers; if not, he hires or re-equips in the same reply. After every report he judges the work. A mistake gets coaching. A repeated mistake gets a skill or MCP server, or a stronger model. An employee doing two jobs badly is **split** into two specialists (hire two, fire one). Anyone still failing, redundant or long idle is let go or merged. The app backs this with signals:
- **Performance review** (`healthFlags` in `founder-store.js`): each employee keeps its last 10 outcomes (`recent`: ok, fail, approved, rework). The flags are: 2 or more of the last 4 reviews sent back (`rework`), 2 or more of the last 5 hand-offs failed (`failing`), and no work for 12 project tasks (`idle`). They appear as **MANAGEMENT ATTENTION** in the company block, and flags that appear during a task are added to aminDamon's next turn (`attention()` in `founder-runtime.js`).
- **Capability gaps:** when an employee's reply says it could not do part of the job for lack of a tool ("Bash is not available", "I can't run …"), aminDamon is told in the same task, with that employee's tools, to equip it or reroute instead of handing the work to the user.
- **Equipment nudge:** a hire that got no `skill_add`/`skill_write` in the same reply makes aminDamon receive up to 5 fitting catalog skills (heavy ones filtered out). They come from the curated list of the built-in agent with the same kind of role (`TEMPLATE_PEER`). For a role that changes code he is told a short `skill_write` verify playbook is worth more.
- **Slowing down** (`slow` flag): the last 3 hand-offs of an employee averaged 25+ turns and either 1.5x the earlier ones or 50+ on their own (`recordTurns`, fed by the `usage` event in `index.js`; Codex runs are skipped because they report one turn per run).
- The prompt also requires giving the work the tools it needs: Edit/Write for anyone who changes files, Bash only to run tests, builds or installs, and WebSearch/WebFetch for research and SEO.

### Model and effort: aminDamon's choice, within the cost policy

In founder mode aminDamon may give any employee **any model available to him**, from the weakest to the strongest (on Claude: haiku-5-5 < sonnet-5 < sonnet-5-5 < opus-5-5 < fable-5-2; no `"heavy"` flag needed), and **any effort level of the provider** (Claude: low … xhigh, max). The `model` and `effort` of a hire are only the employee's default. The rule is **keep the current state; change only for a justified upgrade**, not a fresh pick on every route. A per-task pick (`applyPick(..., { full: true })` in `orchestrator.js`) still wins over the default (`AgentManager._chosenModel` / `_chosenEffort`), and a changed pick swaps the process with a context summary, as for built-in agents. A saved chat choice is cleared when the employee's default changes or when he is fired. Each swap is logged as a `specSwap` event in `userData/model-swaps.jsonl` (`index.js`); `agent-manager.js` keeps the count (`specSwapCount`, `_noteSpecSwap`). The exact list he may use is in his company block (`providerModels` in `index.js`: the Claude policy list, the user's enabled models on API-key providers, the per-turn catalog on Codex). A hire or edit with an unavailable model is refused with a note. Goal agents keep their fixed model. The [cost policy](#cost-policy) caps hire defaults and requires an `upgrade_reason` for heavy per-route picks.

### Routing and review

- Only founder employees are routable (`allowedHere` in `orchestrator.js`). A route to a built-in or unknown agent gets up to two re-asks ("hire first or pick one of …"), and there is no `asking` fallback. A plain-text reply from aminDamon is the answer. The first decision has no 60 s fast-route timeout.
- **Mandatory review (required by the user's choice):** a file-writing employee gets no work until a reviewer is on staff. `routeBlock` in `founder-runtime.js` refuses such a route (single or parallel) and asks aminDamon up to twice to hire a reviewer (`reviews: true`) in the same reply; after that the task ends with a summary. The reviewer employee (one at a time) runs automatically after a non-trivial `CHANGES:` list (`reviewChanges`, never on its own change), with a fresh context and the git diff. **Review rounds** (`FOUNDER_REVIEW_ROUNDS` = 2 per prompt): the first review, then one automatic re-review of the fix, which gets the previous verdict and is told to check only the earlier BLOCKER/MAJOR findings. `founderVerdict` decides: only BLOCKER/MAJOR findings mean rework; a `CHANGES_REQUESTED` with only MINOR/NIT counts as approved and aminDamon is told not to route rework. If the re-review still finds BLOCKER/MAJOR problems, the loop closes: routes to file-writing employees or the reviewer are refused for the rest of the prompt and aminDamon must answer the user with the open findings. A route aminDamon sends to the reviewer himself while the prompt has reported changes runs through the same rounds (fresh, with diff), only for changes not reviewed yet; with nothing new it is not run. A review route with no changes in the prompt (an audit) is a normal hand-off and still counts in the authors' stats.
- **Hand-offs:** in founder mode `LOOP.FOUNDER_FREE_PASSES` (4, was 5) hand-offs run without asking; beyond that the user's confirmation is needed, then `EXTRA_PASSES_AFTER_CONFIRM` (2) more. The team mode keeps 1 free pass.
- **Goal mode** stays refused in founder projects (`canStart` in `goal-ipc.js`), as chosen by the user: send a big goal as a normal message.
- **Claude Design / artifacts (on demand):** every employee has `artifacts: 'on-demand'` (`_profileFor`; `DAMON_ARTIFACTS=0` turns it off). aminDamon grants it by routing with `"design": true` (or a task text naming Claude Design / Claude artifact / «کلاد دیزاین» / «آرتیفکت», `NEEDS_ARTIFACTS_RE`). `AgentManager.setArtifactsChoice` makes it sticky for the chat, and the next turn swaps the process. Such a process gets `CLAUDE_CODE_ARTIFACT=1` in its env, `Artifact` added to `--tools` and runs without `--strict-mcp-config` (the CLI skips the built-in `claude-artifacts` server otherwise; verified on CLI 2.1.337). Every other connector or user server is denied again with `_figmaDenyList`, which also denies Figma unless the profile has Figma on. The employee's message starts with `ARTIFACTS_HINT` (call `guide` first, return the link). This needs the Claude Code provider with a claude.ai login; Codex/API-key employees never get it. Artifacts start private to the user. Standalone claude.ai/design (`DesignSync`) is not used: it only syncs design systems and closes on 2026-12-14.

- **Claude in Chrome (on demand):** every employee has `chrome: 'on-demand'` (`_profileFor`). aminDamon grants it by routing with `"browser": true`; a task text that names a browser or dashboard is not enough (unlike `analyze`), to avoid ~12k tokens/turn by accident. `setBrowserChoice(..., explicit)` makes it sticky for the chat. The employee's message starts with `BROWSER_HINT` (new tab, no payments/deletes/settings changes unless asked), and Chrome employees are serialised in a parallel batch. Claude provider only.

## Cost policy

Measured on four real founder projects (2026-12-02, usage ledger and CLI transcripts): a founder chat cost about 3.2x a classic chat (58 vs 22 turns, 6.6M vs 1.8M cache-read tokens), employees ran Bash about 6x more often than Edit, and `dev` in one project got slower over 58 hand-offs (34 -> 43 turns). The policy below addresses each cause and is applied to existing companies automatically.

1. **Employee rules** (`employeeRules` in `founder-prompts.js`): every employee now gets `TOKEN_HYGIENE` and `IMAGE_RULE` (as the built-in team does) plus **TOOL DISCIPLINE**: read with Read/Grep/Glob, change files only with Edit/MultiEdit/Write (Codex: `apply_patch`), the shell only to run things, ONE narrow verification (no dev servers, screenshots or full suites unless asked), a `VERIFY: <command>` line, and do exactly the task. The reviewer reviews only the given diff and only real defects.
2. **Shell-write guard** (`shell-write-guard-hook.js`): a PreToolUse hook on Bash/PowerShell for founder employees that own Edit/Write/MultiEdit and a shell (`AgentManager._profileFor` sets `shellGuard`; `hygieneSettingsFile({ shellGuard })` in `claude-runtime.js` writes a second settings variant). It blocks shell edits of project source files (`sed -i`, `perl -pi`, redirects or `tee` into source files, PowerShell `Set-Content`/`Out-File`, inline python/node code that writes files and names a project file) and whole-file dumps (`cat`, `type`, `Get-Content` without a slice). Temp dirs, `node_modules`/build folders, `$VAR` paths and commands that start with `cd` into a temp dir are let through; any failure fails open; `# damonix:allow-shell-write <reason>` is the escape hatch. Replayed on 4,676 real employee commands it blocked 725, nearly all of them file edits through python/node/sed or new source files created with `cat >`. `DAMON_SHELL_GUARD=0` turns it off. On Codex (no hooks), `toolLimitNote` restates the rule for founder employees that can write (`profile.founderEmployee`).
3. **Model and effort**: a hire/edit default is capped (`_capDefaults`: no `HEAVY_MODELS` Opus/Fable, effort at most `HIRE_EFFORT_CAP` medium). Missing Claude defaults are filled by role (`ROLE_DEFAULTS`: writer sonnet-5-5/medium, reviewer sonnet-5/medium, others sonnet-5/low), at hire time and at run time for employees stored without one (`founderDefaults` in `AgentManager._chosenModel`/`_chosenEffort`; Claude only, Codex keeps its default model). A per-route pick of Opus/Fable or effort high+ needs `upgrade_reason` (12+ chars) on the route or parallel task; otherwise `applyPick` ignores it and aminDamon is told why. A route pick lasts for that prompt only: `routePicked` records it and `done()` (called by `runPrompt` in a `finally`) clears it when the last task that used it ends. A model the user picked in the chat's model picker is never touched.
4. **Skills**: `HEAVY_SKILLS` are refused by `skill_add`. Ones already installed are moved by `retireHeavySkills` (on every sync) to `<skillsRoot>/.retired/<employee>/<skill>-<time>/`, never deleted, and logged.
5. **Area map** (training that saves turns): `observe` records the files of each reply's `CHANGES:` list and its `VERIFY:` commands (`recordArea`, 20 files / 4 commands, most used first). `employeeMemoryNote` shows them to the employee with its lessons ("start here before searching"). The area survives fire and rehire.
6. **Review loop**: see [Routing and review](#routing-and-review) (2 rounds, severity-based verdict, closed loop returns control).
7. **Migration**: `POLICY_REV` on each stored project; `_applyPolicy` caps existing hire defaults once (logged as "Cost policy applied …").

## Auto tasks

Scheduled work, one-time or recurring, that aminDamon proposes and the user approves, for example "make two videos a day by these rules" or "publish this post on Friday at 18:00" (`src/main/auto-tasks.js`, stored per project in `ProjectState.autoTasks`).

- **Propose:** `{"op":"auto_task","title","cadence","times":["10:00"],"prompt","reason", ...}`. The prompt must stand alone, because nobody watches the run. With `id`, an op revises a proposal that is still pending, or stores a `proposal` for an approved task; the approved version keeps running until the user approves the change. `auto_task_cancel` removes a task. There is **no limit** on the number of tasks per project or times per task; the prompt may be up to 20 000 chars. Only the general `OPS_PER_REPLY` cap (20 ops per reply) applies.
- **Cadences** (`sanitize`):

| cadence | schedule fields | slot keys |
|---|---|---|
| `once` | `date` / `dates` (`YYYY-MM-DD`) + `times`, or the shorthand `at: "YYYY-MM-DD HH:MM"`. A task whose every run is already in the past is refused. | `2026-12-24 18:00` |
| `daily` | `times` | `10:00` |
| `weekly` | `days` (`sun..sat` or 0-6) + `times` | `mon-10:00` |
| `monthly` | `month_days` (1-31, `"last"`; 31 in a short month means its last day) + `times` | `m15-09:00`, `mlast-09:00` |
| `interval` | `every` (`"90m"`, `"2h"`, `"1d"`) or `every_minutes`, from 5 min to 31 days; optional `times[0]` as the grid anchor and `between: ["09:00","22:00"]` as the daily window. Without an anchor the grid starts at approval, so the first run is right away. `hourly` is an alias for every 60 min. | `every` |

- **Options** for every cadence: `start_date` / `end_date` (local, inclusive), `max_runs` (scheduled runs only), `skip_if_late_min` (a run that would start later than this is dropped and recorded as `skipped`), `retries` (0-5) with `retry_after_min` (default 10). A failed or interrupted run is retried as the same slot (`retry: { key, occurrence, attempt, at }`). The run prompt says it is a retry and asks aminDamon to finish what the failed attempt left.
- **Approve:** nothing runs while a task is `proposed`. The **Auto tasks** panel on `FounderFloor` offers Approve/Reject, **Run now** (one extra run that does not change the schedule or count towards `max_runs`, allowed while paused or completed; `manual: { at }`, cancellable before it starts), Pause/Resume and Delete (IPC `founder:auto-task`, `decideAutoTask` decisions `approve|reject|pause|resume|run_now|cancel_run_now|delete`). It also shows the option chips, the next run (with the date when it is more than a week away), a running indicator and the run history. Approving or resuming sets `activeSince = now`, so earlier recurring slots are never made up. One-time slots still run, late.
- **Timing:** a recurring slot is due from its time until it is done or until the same slot comes round again. A one-time slot stays due until it runs. When the app is offline, closed or has no free task slot (`MAX_TOTAL_TASKS`), the run moves to the first later tick of `AutoTaskRunner` (every 30 s) that can start it. Missed slots never pile up into a burst of catch-up runs, and each task has at most one run in flight. A waiting task shows `waiting: { reason: 'offline'|'busy' }`.
- **Completion:** an active task with nothing left to run (`finishedReason`: every one-time run done, `max_runs` reached, or `end_date` passed) becomes `completed` (`completedAt`, logged). The runner's `complete` hook checks this every tick, and the store also checks after each run or skip. A change approved for a completed task starts it again (`runCount` reset).
- **Online check:** `isOnline` in `index.js` uses `net.isOnline()`, then sends a HEAD request to the Anthropic API, falling back to OpenAI. Any HTTP answer counts as online, and the result is cached for 60 s.
- **Run:** the runner creates a new chat without activating it (`createChat(..., { activate: false, autoTask })`, titled `⏰ <title> · <slot>`, `· manual run` or `(retry n)`, locked against auto-titling). It announces the chat with `autotask:chat` so the sidebar shows it, and sends `runPrompt(task, slot)` through `runScheduled`. That is the same path as scheduled prompts: the renderer sends it like a typed prompt, or the run goes headless when no window acks. The slot counts as done once the run starts (`autoTaskBegan`, which also increments `runCount`), so a restart never runs it twice. The result is stored in `runs` (last 50; `kind` `scheduled|manual|retry`, `ok`/`error`/`interrupted`/`skipped`, plus minutes late). Runs still marked running at startup become `interrupted`, and they are retried when the task has retries left.
- **aminDamon sees** every auto task, its schedule (`describe`), status, run count, a pending retry, repeated failures and its last run in his company block (`directorContext`), so he can fix a task that keeps failing.
- **Limit:** an unattended run that needs more than `FOUNDER_FREE_PASSES` hand-offs still waits for the user's pass confirmation.
- Tests: `test/auto-tasks.test.js`.

## 3D avatars and the Founder 3D floor

Every employee has a 3D look that aminDamon builds from **fixed templates** in `src/shared/avatar-templates.json` (read by both the main process and the renderer):
- 12 role templates: engineer, architect, analyst, reviewer, security, writer, creative, marketer, researcher, operator, manager, support. Each one sets the body build, pose, number of screens, default outfit and accessories.
- Named skin tones, hair colours, hair styles and outfits.
- Optional accessories: glasses, headphones, hood, tie, earpiece, stripes.

He sets `avatar` in `hire` or `edit`; the options are listed in his prompt. `normalizeAvatar` in `founder-store.js` refuses any value that is not listed. A hire without an avatar gets `defaultAvatar`: the template comes from role keywords, and skin and hair are derived from the id, so every employee stays recognisable.

In Founder mode the **2D/3D** switch is available. 3D renders `CompanyFloor` with `agents` from `founder3dAgents` (`src/renderer/lib/founderAvatars.js`): aminDamon on his platform, and one desk per employee in the classic desk grid, with departments laid out one after another. `lookFromAvatar` turns an avatar into the `AgentDesk` look; `AgentDesk` uses `agent.look` when present. Agent objects are cached per employee, so a desk rebuilds only when its look, department or position changes. Each department gets a floor sign in its colour in front of its first desk. The right-click menu has no enable/disable in Founder mode. Clicking a desk opens the employee card, which shows the 3D look.

## Training (long-term memory)

Nothing is fine-tuned. "Training" is the curated-memory pattern of long-running agents (`founder-memory.js`):

1. **Capture.** Employees end replies with up to three `LEARNED: [kind] sentence` lines (`employeeRules`). The orchestrator strips them before aminDamon sees the reply (`observe`). aminDamon adds his own lessons with `learn` and trains employees with `coach` (review feedback, user corrections). Objective signals are also recorded: tasks, failures, review approvals and rework.
2. **Curate.** Each lesson is typed (`fact, preference, decision, direction, lesson, pitfall, skill, goal`). A lesson with Jaccard word similarity ≥ 0.6 to an existing one reinforces it (weight + 1, newest wording kept) instead of adding a duplicate.
3. **Forget.** Hard caps: 60 lessons for aminDamon, 30 per employee. The lowest score is dropped. Score = weight × kind importance (preferences and decisions rank highest) × a slow recency decay (half-life about 45 days).
4. **Recall.** Only the top-ranked lessons are sent: aminDamon gets the company block (`directorContext`: staff by department, project brief, his lessons, open and answered user actions) at the start of every task. Employees get their lessons as a note before their message (`AgentManager._withMemory`), sent once per process and again only when the memory changes.
5. **Reflect.** After every 6 tasks (or when a memory is about 85 % full) a background one-off turn (`reflect`) rewrites aminDamon's project brief and consolidates every memory. Old weights carry over where the wording matches, and a reply that would empty a memory is ignored. The user can also press **Reflect**.

The user can remove any lesson (Training tab, trash icon).

## Explain me

Every agent card (classic and founder) has an **Explain me** button and tab. The agent introduces itself in 10-15 lines (Persian or English) from its role, department, tools, skills, MCP servers, track record and what it has learned (`explainPrompt`). For aminDamon in founder mode, the input is his brief, memory, organisation and open actions. The text is generated in a throw-away chat (`founder-tmp:<uuid>`, no tools, no project `CLAUDE.md`, `claude-sonnet-5` on Claude), so the real chat's context is untouched. It is cached per language until the agent learns something new (`rev`). **Regenerate** forces a new one. Explanations of classic agents are cached in memory only. One-off turns pass the license gate when licensing is enforced.

## Storage and IPC

- **Store:** per-account store key `founder` → `{ [projectKey]: ProjectState }` (`founder-store.js` header documents the shape). The project key is the realpath key from `agent-skills.js`. Founder skills live in `<accountSkillsRoot>/founder/<project hash>/<employee>/<skill>/`. Their note lists only those skills.
- **IPC** (`IPC.FOUNDER_*`, `window.damon.founder`): `founder:get`, `founder:set-mode`, `founder:explain`, `founder:reflect`, `founder:action`, `founder:fire`, `founder:forget`, `founder:card`. Event: `founder:changed` `{ projectPath }`. Every call checks that the folder is a registered project.
- **Manager hooks** (`index.js`): `isFounderProject`, `agentMemoryNote`, `installedMcpFile(agent, sessionId)` (per-project grant key), and `agentSkillsNote(…, sessionId)` (founder skills root).

## UI

- `FounderFloor.jsx` replaces the 2D/3D floor in founder mode. It shows aminDamon's CEO card (brief, employees, departments, lessons, tasks, reflections, a project-knowledge meter, Reflect) and departments with employee cards (status, lessons, tasks, skills, MCP, reviewer badge). An empty state explains that he works alone. The side rail has Cabinet and Rules, **Needs you** (Done / Skip), the company timeline and former employees.
- `AgentProfileModal.jsx`: a founder employee shows Overview (role, stats, setup, job description, **Let go** with an inline confirm), Training, Skills (read-only: aminDamon manages them) and Explain me. aminDamon in founder mode shows Overview (organisation), Training (brief and lessons, Reflect now) and Explain me.
- Browser preview: `founderStub.js` provides a sample company.

## Tests

`test/founder-cost-policy.test.js` (rules, guard wiring, caps and defaults, migration, heavy skills, area map, slow flag, Codex note), `test/shell-write-guard.test.js` (what the guard blocks and lets through), `test/founder-store.test.js` (ops, validation, departments, rehire memory, effects, actions, memory dedupe, caps and recall, `LEARNED` extraction, reflection, persistence) and `test/founder-mode.test.js` (hire and route in one reply, built-ins refused, plain-text answer, reviewer employee review and stats, no-reviewer note, coaching and firing, edit re-registers, prompts, manager prompt and profile switch, memory note, explain cache and throw-away chat, reflection).

## Not done / limits

- The install approval dialog shows the internal grant key (`f<hash>-<id>`) as the employee name for founder MCP installs.
- MCP servers needing secrets rely on the user doing it by hand (a "Needs you" item). Secret values are never passed through aminDamon.
- One-off turns (Explain me, Reflect) are not added to the usage ledger.
- The shell-write guard was verified with unit tests, a standalone hook run and a replay of real transcripts, not in a live CLI session (a nested CLI run was refused by the local permission classifier). The `slow` flag does not cover Codex employees.
- **Verified live (2026-11-28)** in the real Electron app with an isolated data folder and the real Claude CLI on a throw-away project: Founder toggle; hiring across three departments; a trivial change without review; a non-trivial change where the reviewer employee asked for a fix and approved it after the fix; aminDamon learning a language preference; employees recording lessons; Explain me in Persian; the reviewer rule forcing a reviewer hire; a catalog skill downloaded and installed; a skill written by aminDamon; an npm MCP server approved in the dialog and granted per project; Needs you items with Done; Reflect rewriting the brief and consolidating the memory. Fixed after that run: a re-review routed by aminDamon now counts in the author's stats; `user_action` must not just say "approve the dialog".
