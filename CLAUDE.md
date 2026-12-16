# damonix

## What this project is
A multi-agent desktop app built on Electron. It connects to the **Claude Code CLI** through persistent subprocesses (stdin/stdout pipes, `stream-json` format). The user picks a project folder, and a team of specialised agents works on it together under an orchestrator.

> Full technical detail (session model, fs-guard, cabinet, blog agent, MCP config, etc.) lives in `docs/` (map: `docs/logic/README.md`; conventions: `docs/STANDARDS.md`). This file holds only the rules every agent needs preloaded.

## Free build (current state)
Login/registration, project sharing (invites), the license/credit system and auto-update are **off**: the code is commented out behind `[FREE-BUILD]` markers (`grep -rn "FREE-BUILD"`), the app signs in the local owner account on start, and `server:*` / `auth:*` (except state) IPC channels answer `DISABLED`. No Damon server is contacted. Build with `npm run build:free`. Why and how to restore: `docs/decisions/0009-free-offline-build.md`.

## Agent architecture

| Agent | Role | Responsibilities |
|-------|------|------------------|
| `aminDamon` | **Orchestrator** | Reads project docs, routes prompts to the right agent, manages the loop. Holds the full context. |
| `flow` | **Planning** | Creates task breakdowns and implementation plans. |
| `coding` | **Coding** | Directly writes and modifies code. |
| `docs` | **Documentation** | Reads/writes docs, performs deep document analysis. |
| `reviewer` | **Review** | Independent, read-only code review of `coding`'s changes (`Read`/`Grep`/`Glob` only, no MCP, no Chrome; `sonnet-5`, effort `medium`). Returns `VERDICT: APPROVE` or `CHANGES_REQUESTED`. Also routable on request ("review my changes"). |
| `marketing` | **Marketing** | Copywriting and content, social media plans, email campaigns, competitor/market analysis, marketing SEO briefs, KPI and campaign data reports. Runs `claude-sonnet-5` with `Read`/`Grep`/`Glob`/`Edit`/`Write`/`MultiEdit`/`WebSearch`/`WebFetch` (**no `Bash`**), MCP `servers` plus the `damon_email` server (Gmail, see `docs/logic/integrations/gmail.md`), no project `CLAUDE.md`. No Chrome by default; `DAMON_CHROME_MARKETING=1` enables it (see `docs/project-and-agents.md`). |
| `github` | **Git & GitHub** | Git and `gh` CLI work: commits, push/pull/fetch, merges/rebases, branches, tags, stash, PRs, issues, releases. Runs `claude-sonnet-5` with `Bash` + `Edit` only (no MCP, no Chrome). Never runs dangerous git operations without an explicit user request (see `docs/logic/flows/git/github-agent.md`). |

Detail for each agent (prompts, profiles, routing keywords, safety rules) is in `docs/logic/architecture/agents.md` and the flow docs under `docs/logic/flows/`.

## How agents communicate
- Each agent is a **separate, persistent Claude Code CLI process** (`claude -p --input-format stream-json --output-format stream-json --verbose`).
- `src/main/agent-manager.js` spawns one process per `(sessionId, agentId)` and keeps it alive across prompts.
- Messages go via **stdin** (one JSON object per line); results come from **stdout** (newline-delimited JSON), forwarded to the renderer over IPC (`agent:event`).
- Agents never talk to each other directly; every hand-off goes through `aminDamon` / the agent manager so passes can be counted and gated.

## Session model (summary)
- A project folder can have several independent **chats**; a chat IS a session (own id, agent processes, context, history, token budget). See `docs/logic/architecture/sessions.md` for chat grouping, cross-chat file-lock scoping, task/slot limits, per-agent model/effort choice, provider connection (Claude Code / Codex), and local users/auth.
- **Concurrent tasks:** up to `MAX_CONCURRENT_TASKS` (2) per chat, `MAX_TOTAL_TASKS` (4) app-wide (`src/shared/constants.js`). Extra prompts queue.
- **Token budget meter:** the budget level / warnings (`token-watcher.js`) follow the current context of the chat's fullest agent, not cumulative spend (`totalTokens` stays cumulative for the usage table).
- **Compress context:** manual button and automatic threshold-based compression exist; see `docs/logic/flows/context/compress-context.md` before changing `agent-manager.js` compression logic.
- **Power level (per chat):** `low` / `medium` (default) / `high`, separate from provider effort. It limits aminDamon's model/effort picks and sets review strictness (`src/main/power-level.js`); in Founder mode the cost policy stays and only the note and review follow it. See `docs/logic/architecture/power-level.md`.

## Loop control rules
Constants live in `src/shared/constants.js` (`LOOP`). Loop counters are **per task**.
1. `aminDamon` may pass work to another agent **once, freely** (Founder mode: `LOOP.FOUNDER_FREE_PASSES` = 5).
2. The **second pass requires user confirmation** (`agent:pass-confirm-request` / `-response`).
3. After confirmation, at most **2 additional passes** are allowed.
4. Beyond that the loop is stopped and control returns to the user.
5. Pass counters reset when the user sends a new prompt (a new prompt is a new task).

### Mandatory review (`reviewer`)
- After a `coding` (or fixing `security`, `REVIEWED_BUILTINS` in `orchestrator.js`) step whose reply contains a non-empty `CHANGES:` list, `orchestrator.js` runs `reviewer` **once per prompt**, before the `auto_doc` step. `security` audits by default and changes files only when the task says to fix.
- The review is **mandatory and exempt from the pass count and from user confirmation** (like `auto_doc`).
- **Skipped for trivial changes:** coding tags a tiny change (about 10 lines, no logic/API change) with `TRIVIAL: yes`, or all CHANGES entries are deletions (`isTrivialChange` in `orchestrator.js`). Then neither the review nor `auto_doc` runs (an `auto_doc` route is turned into a final answer).
- `CHANGES_REQUESTED` (BLOCKER/MAJOR findings) makes `aminDamon` route back to `coding` as an ordinary routing decision.
- If the reviewer call fails, the orchestrator reports the review was not done.
- **Token saving:** each mandatory review starts from a fresh reviewer context (`manager.resetAgent`) and its message carries `git diff HEAD` of the CHANGES files, capped at 30k chars (`src/main/review-diff.js`; best effort, omitted when git is unavailable).
- Not implemented yet: a UI for the review; special-casing of reviews for idea-generated changes.
- Tests: `test/orchestrator.test.js`, `test/prompts.test.js`, `test/review-diff.test.js`.

## Documentation system (`docs/`)
Three parts, rules in `docs/STANDARDS.md`: `docs/logic/` (living knowledge base, one topic per file, grouped by flow, front matter with `sources:`), `docs/agent-reports/<agent>/` (append-only per-run reports + `INDEX.md`) and `docs/decisions/` (ADRs). After a non-trivial change, `docs` updates the flow doc (found via `sources:`), writes one report per contributing agent, and adds one CHANGELOG entry.

## Documentation ownership (token saving)
Only the `docs` agent writes documentation. `coding`, `testing`, `security` and `seo` may read docs but must not create or edit `*.md`, `docs/**`, CHANGELOG, ADRs or `CLAUDE.md` (`NO_DOCS_RULES` in `src/main/prompts.js`); they end their reply with a `CHANGES:` list (file — what/why). aminDamon's auto-documentation rule then routes to `docs` with that list as context (`auto_doc: true`, exempt from the pass limit and confirmation, once per prompt).
- **Exception:** `github` never triggers auto-documentation (commits/pushes/merges are not documentation-worthy).
- **`flow` is for ambiguity only.** Route to `flow` only when the user asks for a plan or the request is genuinely ambiguous; clear tasks go straight to `coding`. Reason: `flow` re-reads the same files in a separate process (measured ~28k cacheWrite + ~86k cacheRead per task).
- **Lean baseline:** `seo` and `analyze` run with `project: false` (no project `CLAUDE.md` preload — grep instead); `seo` has no Chrome by default (only `analyze`/`testing` have the browser). `analyze`'s Chrome is **on demand** (`chrome: 'on-demand'`, ~12k tokens/turn saved): attached only after aminDamon routes with `"browser": true` (or the task text asks for the browser), then kept for the chat (`AgentManager.setBrowserChoice`); `DAMON_CHROME_ANALYZE=1|0` forces it. All working agents get a `TOKEN_HYGIENE` prompt block (parallel tool calls, grep then partial reads, no re-reads, small command output, plus a HARD CAP: never read a large file in full, and bound shell/log output with `--tail`/`head`/`grep`). Overrides: `DAMON_CHROME_SEO=1`, `DAMON_MCP_<AGENT>`.
- **Figma is on demand** (`figma: 'on-demand'` on `flow`, `coding`, `docs`, `analyze`, `testing`, `marketing`): attached only after aminDamon routes with `"figma": true` (or the task text names Figma), then kept for the chat (`AgentManager.setFigmaChoice`). The claude.ai Figma connector does not load under `--strict-mcp-config`, so a Figma process runs non-strict and the other connectors/servers are removed again with `--disallowedTools` (`_figmaDenyList`). `DAMON_FIGMA_<AGENT>=1|0` forces it.
- `security` runs without MCP servers by default (`mcp: 'none'`); `DAMON_MCP_SECURITY=servers|all` overrides it.
- Full detail and test references: `docs/logic/architecture/agents.md`.

## Guarded project filesystem (`fs-guard`)
All renderer-supplied project paths go through `src/main/fs-guard.js` — the only code that should map a renderer path to disk. Key rules every change must preserve:
- Project root must be a registered session folder, resolved via `realpath`; symlinks/junctions are followed and must still resolve inside the root.
- Deny-list blocks `.git`, `.ssh`, `.aws`, `.gnupg`, `.env*`, key/credential files, etc. (every path segment, before and after realpath).
- Traversal (`..`), absolute paths, drive letters, NUL bytes, and (Windows) ADS (`:`) / reserved device names are rejected.
- Reads cap at 512 KB, listings at 500 entries; binary reads require an extension whitelist and cap at 20 MB.
- Writes (`fs:mutate`) never overwrite silently: create/rename/move fail if the target exists; `write` requires a matching mtime (optimistic concurrency) and is atomic (temp file + rename); deletes go to the OS trash, never a permanent unlink.
- Full API, IPC channel list and test inventory: `docs/logic/flows/filesystem/fs-guard.md`.

## Founder mode (per project)
A project runs either with the built-in team (**Team**) or in **Founder** mode (toggle on the floor). In Founder mode only aminDamon exists at first: with `FOUNDER_DIRECTOR_PROMPT` and read-only tools, he hires/edits/moves/fires employees, manages departments, gives them catalog or self-written skills and npm MCP servers (user-approved, grant keyed per project), and records "Needs you" actions via a `staff` array in his reply. Only his employees are routable (no built-in fallback). He picks any available model (haiku … opus/fable) and any effort (up to max) per route; that pick wins over the employee's hire default. **Cost policy** (keep it when changing founder code): hire defaults are capped (no Opus/Fable, effort ≤ medium; missing Claude defaults filled by role), a heavier route pick needs `upgrade_reason` and lasts one prompt, process-heavy catalog skills are refused, employees get `TOKEN_HYGIENE` + tool discipline and (with Edit/Write + a shell) the shell-write guard hook, review is 2 rounds per prompt with severity-based verdicts, and each employee keeps an area map (CHANGES files, VERIFY commands). The employee with `reviews: true` runs the mandatory review, and no file-writing employee gets work until one is on staff. Goal mode is refused there. **Claude Design / artifacts:** employees are on-demand for the built-in `claude-artifacts` server. aminDamon grants it with `"design": true` on a route, and it stays on for the chat (`setArtifactsChoice`; `CLAUDE_CODE_ARTIFACT=1` + `Artifact` in `--tools` + non-strict MCP, other connectors denied; `DAMON_ARTIFACTS=0` turns it off). **Chrome:** employees have no browser by default. aminDamon grants Claude in Chrome with `"browser": true` on a route (explicit flag only, a task text that mentions a browser is not enough); it stays on for that employee for the chat. Claude runtime only, and browser employees never run in parallel with each other. **Auto tasks:** he proposes scheduled work (`auto_task` op): `once` (fixed dates), `daily`, `weekly`, `monthly` or `interval` (every N min/h, optional daily window), with optional start/end dates, max runs, skip-if-late and retries; no cap on the number of tasks. The user approves it and can "Run now" any time. Each run starts in a new chat only while online; a slot missed while offline or busy moves to the next possible tick, and a task with nothing left to run becomes `completed` (`src/main/auto-tasks.js`). He and every employee keep a curated long-term memory (`LEARNED:` lines, `learn`/`coach`, dedupe + caps + ranking, periodic reflection). He manages proactively: hires, re-equips, coaches, splits or fires on his own judgment, helped by a performance review (`healthFlags`: rework / failing / idle), capability-gap detection and skill suggestions for unequipped hires. Every agent card has "Explain me". In 3D, every employee is rendered from fixed avatar templates (`src/shared/avatar-templates.json`) that aminDamon picks with `avatar`. The company is stored per project (`founder-store.js`, store key `founder`) and never leaks to another project. Full detail: `docs/logic/flows/founder/founder-mode.md`.

## Autopilot mode (per project)
A third mode (**Team | Founder | Autopilot** toggle): Founder mode without the user in the loop. The user gives aminDamon ONE mission (a Markdown file), a token budget for the WHOLE mission, a time (1 hour to 90 days) and a power level (low/medium/high) on the Mission view.
- Claude Code and Codex share mission pacing and scheduling. Use provider-specific model guidance, quota samples and conversation IDs. A provider change applies to the next run. See the [Autopilot flow](docs/logic/flows/autopilot/autopilot-mode.md).
- **Assessment first** (`assess` run, no routing): he judges time and tokens (`ok|too_little|too_much` each). If both fit, the clock starts and the work begins. Otherwise the mission waits in `review` for the user: change the values, "start anyway" (`accept`), or check again (`reassess`).
- **Then:** `kickoff` (best-practice plan: foundation → design system → features in vertical slices → hardening → handover; staff; `auto_task` sessions spread over the time), his auto tasks (`auto`), `checkin` when nothing is scheduled soon or after a new brief, and `final` (the final report). Each is a new chat, one at a time, at the mission's power level (`runPrompt power`).
- **No approvals after the assessment:** `runPrompt({ autonomous: true })` confirms extra hand-offs itself (`LOOP.AUTOPILOT_FREE_PASSES` 8 + 2) and answers agents' `WHY_QUESTION`s. Cabinet/rules changes, skill/MCP installs (`proposeInstallChanges({ autoApprove })`) and auto tasks (`founders.decideAutoTask`) are applied at once and journaled.
- **Pacing (`paceOf`):** tokens = input + output + cache writes. The plan ends at ~93% of the budget, minus a final-report reserve. The work budget is released over the time (a front share, then linear), so a session starts only when the release covers it, and each run has a cap. The work ends a margin before the deadline; overdue runs are stopped. **The final report is written on its own only when the work budget is used up** (or aminDamon reports the mission complete, or the user presses Finish). When the time runs out with budget left, the mission pauses (`timeUp`) and the Mission view asks the user to extend the time: `extend` (`autopilot:control` action `extend`, `hours`) moves the deadline, moves the sessions that did not run (downtime) to after now, and reopens a mission that ended by its time (`extendHint` in the view).
- **The `autopilot` object:** every run ends with `"autopilot": { report, plan, milestones, schedule, additions, progress, complete }` (`assessment` in the assess run). The Mission view shows it live: a "Live now" feed of the running run, budget/pace/time meters, the planned-session timeline, reports, plan, additions, journal and final report.
- **Claude subscription limits (`usage-calibration.js`):** the app reads the account's 5-hour/weekly % from the CLI (`get_usage`, no tokens) every 5-15 min and the local Claude Code session logs (`~/.claude/projects/**.jsonl`, price-weighted), and learns the spend per 1% (tick-to-tick segments, median filter; use elsewhere shows up as low outliers). A mission may have `maxWeeklyPct` (a warning only: one journal warning past it, never a hold, stop or early end) and a `fiveHourGuard` (default 80%: no new run while the 5-hour window is that full). Before calibration the whole account's increase counts (conservative).
- **Project tier:** aminDamon judges `personal | product | critical` at the assessment (`mission.tier`).
  - The tier scales the specialists, skills (`ui-ux-pro-max`, security audit skills) and security/performance checks, within about 15% / 25% of the work budget.
  - Personal projects stay lean.
  - Heavy tasks (auth, payments, migrations, user-driven file/shell access) are strict in every tier.
  - Rules: `TIER_GUIDE` in `autopilot-prompts.js`.
- **Advisor chat (`autopilot-advisor.js`, `AutopilotAdvisor.jsx`):** a read-only consultant (Read/Grep/Glob, user-picked model, one persistent process per project; up to 6 text files per message; past 60K context tokens it writes a summary and a fresh process continues from summary + latest messages) in the Mission view. It sees the form/live mission and the account facts, and can end a reply with a `MISSION_PROPOSAL` block; the user applies it to the form or the live mission, or saves the brief as `.md`. Nothing is applied without a click.
- **Code:** `autopilot-store.js` (state + pacing, pure), `autopilot-main.js` (glue in `index.js`), `autopilot-runner.js`, `autopilot-prompts.js`, `autopilot-advisor.js`, `usage-calibration.js`, `AutopilotFloor.jsx`, `AutopilotAdvisor.jsx`. Full detail: `docs/logic/flows/autopilot/autopilot-mode.md`.

## Cabinet (filing cabinet, whiteboard, checklists)
Per-project documents the user approves, stored under `cabinet`. Agents propose changes with `CABINET_PROPOSE:` lines; the user approves every change before it is written. Doc kinds: `checklist`, `qa` (user-only, agents cannot see/create/change it), `note`, `article`. Full field shapes, limits and UI wiring: `docs/logic/flows/cabinet/cabinet.md`.

## Tech stack
- **Electron** (main process, IPC, subprocess management)
- **React** + **Vite** (renderer)
- **Tailwind CSS** (dark mode via the `class` strategy)
- **Framer Motion** (animation)
- **Lucide Icons** (`lucide-react`)
- **electron-store** (persistence; pinned to v8 for CommonJS support)
- `uuid` for session ids, `electron-builder` for Windows packaging

## Scripts
- `npm run dev` — Vite dev server + Electron
- `npm run build` — Vite build + electron-builder (Windows NSIS)
- `npm run preview` — build renderer and run Electron against it
- `npm test` — runs `node --test test/`

## Known gaps (see `docs/logic/status/known-gaps.md` for detail)
- Blog agent: the reply is parsed by `src/main/blog-parse.js` (`BLOG_BRIEF`, `BLOG_ARTICLE`, `BLOG_BODY…BLOG_BODY_END`; the old format is still accepted). The orchestrator validates the brief and the article schema and runs a quality gate with one retry. Format mode (`format`) has no per-article limit beyond `FORMAT_MAX_CHARS`. No new IPC channel or setting was added.
- Reviewer: no UI for the mandatory review; no special-casing for idea-generated changes.
- Founder mode: Explain me / Reflect one-off turns are not in the usage ledger; the install dialog shows the internal grant key for founder MCP installs.
- Gmail email MCP server (`backend/email/damon-email-mcp.js`) is not yet bundled by `electron-builder.yml` (filter only allows `.py`/`.json`).

## Notes
- If the Electron binary download fails (e.g. 402 from GitHub), set `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` and rerun `node node_modules/electron/install.js`.
- `src/shared/constants.js` is CommonJS so the main process can `require` it; the renderer should not import it directly without a bundler-compatible wrapper.

## Layout (top level — full tree in `docs/logic/architecture/code-layout.md`)
```
src/main/        Electron main process: IPC, agent-manager, orchestrator, fs-guard, cabinet-store, providers/
src/renderer/    React UI (Vite root), components, lib
src/shared/      constants.js (AGENTS, LOOP, IPC channels), blog-schema.js
backend/         scraper (Python) and email (MCP server) side processes
test/            node:test suites (run with npm test)
docs/            logic/ (living docs by flow), agent-reports/ (per-agent work log), decisions/ (ADRs), STANDARDS.md
```
