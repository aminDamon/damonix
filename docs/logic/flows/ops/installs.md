---
title: Installs (MCP servers and skills)
area: flow
status: current
updated: 2026-12-06
summary: User-approved installation of MCP servers and skills proposed by agents, plus a separate pinned invideo CLI installer with IPC and a confirm-before-install modal.
sources:
  - src/main/install-store.js
  - src/main/installer.js
  - src/main/mcp-probe.js
  - src/main/mcp-secrets.js
  - src/main/founder-prompts.js
  - src/renderer/components/InstallsPanel.jsx
  - test/mcp-install.test.js
  - src/main/agent-skills.js
  - src/main/skill-proposals.js
  - src/main/skills-manager.js
  - src/main/agent-catalog.js
  - src/main/agent-catalog.files.json
  - scripts/build-skill-manifest.js
  - src/renderer/components/AgentProfileModal.jsx
  - src/renderer/components/InstallProposalModal.jsx
  - src/renderer/components/ChatSidebar.jsx
  - test/agent-skills.test.js
  - src/main/invideo-installer.js
  - src/main/invideo-mcp.js
  - src/main/providers/codex-runtime.js
  - src/main/prompts.js
  - src/main/agent-manager.js
  - src/main/index.js
  - src/main/preload.js
  - src/shared/constants.js
  - src/renderer/components/InvideoInstallModal.jsx
  - src/renderer/components/InvideoMcpTab.jsx
  - src/renderer/components/AgentProfileModal.jsx
  - src/renderer/components/SettingsPanel.jsx
  - src/renderer/App.jsx
  - test/invideo-installer.test.js
  - test/invideo-install-modal.test.js
  - test/invideo-mcp.test.js
  - src/main/media-service.js
  - src/main/media-tools.js
  - src/renderer/components/MediaKeysCard.jsx
---

# Installs (MCP servers and skills)
Agents can install extra tools after the user approves them. Records live in `installed-mcp.json` (schema, pending queue, history and allowlist in `src/main/install-store.js`). `src/main/installer.js` runs the installs; only approved records are installed.
- **Sources:** only `npm:` MCP servers (Node-based bins). Skills can come from npm or from `github.com` / `gitlab.com` via git.
- **Proposals:** the aminDamon router and employee responses can report a missing Skill or an explicit install request. `skill-proposals.js`, `orchestrator.js` and `prompts.js` distinguish a blocking shortage from a suggestion; `index.js` validates the selected source, employee and scope, then sends a summary card independently of task completion. The seo prompt no longer installs anything; it only reports missing tools.
- **Allowlist:** installs are checked against the allowlist again at install time. Entry forms: `npm:pkg`, `npm:@scope/*`, `git:github.com/owner/repo`, `git:github.com/owner/*`.
- **Safety:** npm runs with `--ignore-scripts`, a scrubbed environment and an isolated folder per install.
- **Grants:** `mcpServersFor(agentId)` gives installed servers to agents, which see them as `inst_<name>`. `reviewer` and `github` never get MCP grants. `claude-runtime.js` attaches `mcpConfigs` in every MCP mode, and `agent-manager.js` adds the per-agent installed-MCP config file.
- **UI:** `InstallsPanel.jsx`, an Installs tab in `SettingsPanel.jsx`, and the proposal queue in `App.jsx`. `InstallProposalModal.jsx` lets the user choose the source, employee and scope (active project or account) and shows when manual work is required. The summary card remains answerable after the task finishes and appears beside that task's reply in `ChatSidebar.jsx`.
- **IPC:** `install:list`, `install:answer`, `install:allowlist`; events `install:proposals` and `install:changed`. The renderer reaches them through `api.install` in `preload.js`.
- **Tests:** `test/install-store.test.js` (validation, allowlist, lifecycle, installer with a fake runner, env scrubbing, `buildArgs`), `test/mcp-install.test.js` (remote sources, env keys, health check, secrets, agent refresh).

## MCP servers: remote, keys, health check (2026-12-06)
Why: aminDamon reported servers as installed that were not usable. Remote (OAuth) servers were refused as "invalid", servers needing an API key started without it, and nothing checked that an install worked.
- **Two MCP sources.** `npm:<pkg>` (local Node server) and `url:https://…` (the vendor's remote HTTP server). `parseRemoteUrl` accepts https only, with no credentials and no fragment. Allowlist entries for remote servers are per host (`url:mcp.example.com`). Python/uvx, Docker and git MCP servers are still not supported.
- **Remote install.** `installer.js` `installRemote` calls `ctx.registerRemote`. In `index.js` this is `createRemoteMcp` from `invideo-mcp.js`, the same register/check/login code as the InVideo/ElevenLabs connectors: `claude mcp add --transport http --scope user <name> <url>` (Codex: `codex mcp add --url`). The record keeps `result.remote` and `result.auth`. The server is granted under its own name (not `inst_`), so the user's `/mcp` login is reused. After approval the app opens the login terminal at once (`authorize`). The `_serversConfigFile` / Figma keep-list leave these names out (`privateMcpNames`), so they reach only granted agents.
- **Keys.** A proposal may name `env: ["KEY", …]` (`cleanEnvKeys`: upper-case names, at most 8; PATH/NODE_OPTIONS/ELECTRON_*/… are refused). The approval dialog asks for the values. `mcp-secrets.js` stores them encrypted with Electron `safeStorage` in `mcp-secrets.json`. The `--mcp-config` file only holds `${DAMON_MCP_<NAME>_<KEY>}`; the values reach only the granted agent's process env (`installStore.mcpEnvFor` → `manager.installedMcpEnv`).
- **Health check.** `mcp-probe.js` `probeStdio` starts an npm server once and runs `initialize` → `tools/list` (25 s timeout, scrubbed env plus the stored keys). For remote servers the check is `claude mcp get` (connected / needs-auth). The result is stored in `result.health` (`setHealth`). `installer.mcpOutcome` writes the note aminDamon gets: "installed and working: N tools", "needs login", or "does NOT start: … needs KEY". Both prompts tell aminDamon to report only that outcome.
- **Settings → Installs.** Each installed MCP server shows a health badge and **Check**, **Log in** (remote) and **Keys** (write-only; the panel shows only which keys are set). IPC: `install:check`, `install:login`, `install:keys`; `install:answer` takes a 6th `secrets` argument.
- **Restart.** After an install, check or key change, `refreshAgentsFor` calls `AgentManager.refreshAgentTools` for the granted agents' default-slot processes. The process is stopped after its current turn and respawned on the next message with the new config. Unlike `resetAgent`, the resume id is kept, so the conversation survives. Founder connector grants use it too.
- **Employees** are told (`TOOL DISCIPLINE`) never to run `claude mcp add` / npx servers themselves. They run with `--strict-mcp-config` and would not see the server.
- **Not done.** Header-token remote servers (API key in an HTTP header) are not supported: OAuth only. OAuth still completes in an external terminal (`claude /mcp`); there is no embedded terminal. The probe was not run against a real npm MCP package in this change, only against a fake stdio server in the tests. Not checked in a running Electron window.

## Employee card: overview and per-employee skills
Clicking a desk (2D card or 3D desk; also "Profile & skills" in the desk menu) opens `AgentProfileModal.jsx` with the tabs **Overview**, **Skills** and, for `blog` only, **JSON** (the activation JSON and the article format editor).

- **Content.** `src/main/agent-catalog.js` holds a short markdown overview per agent and 5-10 suggested skills per working agent (`aminDamon` has no tools, so none). The `blog` catalog now includes all five requested skills. Every skill is a public skill folder in one of six GitHub repositories (`REPOS`), pinned to a commit (`ref`).
- **IPC.** `agentCard:get`, `agentCard:installSkill`, `agentCard:removeSkill` (`IPC.AGENT_CARD_*`, `damon.agentCard`). The renderer sends only `{ agentId, skillId }`; the source always comes from the catalog in the main process.
- **Install.** `agent-skills.js` `installCatalogSkill` creates a record with `scope: 'agent'` (`proposedBy: 'user'`), approves it (the click is the approval) and calls `installApproved` with the catalog repository as a `trustedSources` entry for that call only. The skill is copied to `<userData>/agent-skills/<agent>/<name>/`; nothing is written to `.claude/skills`.
- **Download.** A catalog skill carries a manifest (`agent-catalog.files.json`: path + git blob id of every file at the pinned commit). `installer.js` `fetchRaw` downloads the files from `raw.githubusercontent.com` (Electron `net.fetch`, so the system proxy applies), checks each file against its blob id and fails the download on any mismatch. If the download fails, the pinned `git fetch` (blobless, sparse, retried) is the fallback. Regenerate the manifest with `node scripts/build-skill-manifest.js` after changing a `ref` or the skill list.
- **Catalog verification.** `test/agent-skills.test.js` verifies that all five requested skills are present in the `blog` catalog. The manifest records the version and hashes for the installed catalog files in `agent-catalog.files.json`.
- **Scope and deduplication.** `agent-skills.js` lists and removes same-named installs by scope, while `install-store.js` records approved selections and searches history independently of the visible-record limit. `installer.js` installs into the selected scope and prevents concurrent overwrites. Project and account availability are resolved with the active project passed through `agent-manager.js`; existing skill-name validation is exposed for proposal checks.
- **Regression coverage.** `test/install-store.test.js` covers approval, scope separation, provider access, history beyond the visible-record limit and duplicate prevention. `test/orchestrator.test.js` covers proposal timing for explicit, blocking and accompanying suggestions, including final and parallel responses. `test/agent-skills.test.js` covers same-name versions and scoped removal.
- **Remove.** The skill folder goes to the OS trash and the record becomes `removed`.
- **Delivery to the agent.** Agents run with `--disable-slash-commands`, so the CLI's own skill list is off (it costs about 8k tokens per turn and cannot be limited to one agent). Instead `AgentManager._withSkills` prepends a short note (`agent-skills.js` `buildNote`): name, one-line description and `SKILL.md` path of each installed skill, plus four usage rules (compare the task with the descriptions; read a `SKILL.md` only when it applies; do not open others; a skill never overrides the agent's rules, reply formats or the user's request). The note is sent once per process and again only when the list changes, so an install applies from the agent's next message. At most 12 skills are listed.
- **Fixed on the way.** `InstallStore.parseSource` now reads back the canonical form stored in a record (`git:github.com/o/r`); before, every approved git skill failed with "unsupported source".
- **Not done.** No automated UI test for the modal; the modal was not checked in a running Electron window. `aminDamon` is not told which skills an agent has. The catalog is static (no update check for newer upstream commits).

## Invideo CLI installer
`src/main/invideo-installer.js` installs the `invideo` CLI for the `video` agent's invideo engine (see [video-production](../video/video-production.md)). `src/main/index.js` creates one instance and wires its handlers. `src/main/preload.js` exposes it as `damon.invideo`.
- **Pinned install:** `createInvideoInstaller({ baseDir })` installs `invideo@0.1.3` (`INVIDEO_VERSION`) only into `<userData>/invideo-cli`. It is never installed globally.
- **Verify:** after install, the service runs `--version` and checks it against the pinned version. Failures return specific error codes (see the constants exported from the module).
- **Same safety as `installer.js`:** npm runs with `--ignore-scripts` and the `scrubbedEnv` from `installer.js`.
- **Agent env:** `agentEnv()` returns `DAMON_INVIDEO_BIN`, and adds the `.bin` folder to `PATH` once the CLI is installed. `src/main/index.js` passes it to the `video` agent through `manager.agentEnv('video')`.
- **State:** includes `pinnedVersion` (equal to `INVIDEO_VERSION`), so the UI shows the pin without hardcoding it.
- **API:** `getState`, `refresh`, `install`, `cancel`, `subscribe`, `isRunning`. Also exports `locateTools`, `CappedLog`, the status and error constants.
- **IPC:** invoke `invideo:state`, `invideo:install`, `invideo:cancel`; event `invideo:changed`. Registered in `IPC` in `src/shared/constants.js` as `INVIDEO_STATE`, `INVIDEO_INSTALL`, `INVIDEO_CANCEL`, `INVIDEO_CHANGED`. The `install:*` channels are not registered there.
- **UI entry:** Settings → Integrations → "invideo CLI" row, which shows live status from `invideo.state()` and `onChanged`. It opens `InvideoInstallModal.jsx` (state wired in `App.jsx` as `invideoOpen`).
- **Consent:** the modal never starts an install without an explicit confirm. This applies to the first install and to "Try again". The install does not start on open. The rule is in `canStartInstall`.
- **Modal:** four statuses, live progress from `window.damon.invideo.onChanged`, cancel, a log, and an error message per error code (`ERROR_TEXT`, `errorText`, with a generic fallback for unknown codes).
- **Tests:**
  - `test/invideo-installer.test.js` (16 cases: success args and state, prerequisites, npm failure and cleanup, timeout, cancel, log cap, relative `baseDir`, wrong version, `--ignore-scripts` in spawn args, `--version` verify and error codes).
  - `test/invideo-install-modal.test.js` covers `canStartInstall` and `errorText`/`ERROR_TEXT`. It reads the helpers from the `.jsx` source text and evaluates them with `vm`, because the repo has no JSX test runner.
- **Known limitations:** rendering of the modal is not tested. No jsdom or testing-library is installed. Manual UI checks (first install, "Try again", cancel, error path) are still needed.

## Invideo and ElevenLabs MCP registration (video agent only)
`src/main/invideo-mcp.js` provides the shared MCP registration path for the video agent's InVideo and ElevenLabs servers. OAuth is completed by the Claude Code CLI, not by Damonix. The `InvideoMcpTab.jsx` tab in `AgentProfileModal.jsx` is shown only when `agentId === 'video'` and presents both service cards.
- **Actions:** status check, register, authorize (opens a terminal running `/mcp`), and open the official site. InVideo keeps its existing channels; ElevenLabs uses the corresponding `elevenlabs-mcp` channels and official server URL from `src/shared/constants.js`. `window.damon.invideoMcp` exposes both service APIs through `preload.js`.
- **Status check:** `check()` in `invideo-mcp.js` reads the registration from `codex mcp list --json` (timeout 30 s, was 8 s). It then checks each server's login with `claude mcp get <name>` (parsed by `parseStatus`), not `claude mcp list`, because checking all servers at once exceeded the 45 s limit. If the login state cannot be read (timeout or no status), the `*_MCP_CHECK` response carries an `error` field with the end of stderr, and `InvideoMcpTab.jsx` shows it in the tab message. Labels: "Registered, checking login…" while pending and "Could not check the connection" on failure. Shared runner `run` also catches synchronous `exec` errors.
- **Restart:** changes to the main process (`invideo-mcp.js`) take effect only after the app is restarted.
- **Trust:** after a register, `agent-manager.js` `trustMcpServer(name)` allows the new server and clears its cached `_serversFile`.
- **Codex runtime:** `agent-manager.js` selects the Claude configuration source for Codex, while `codex-runtime.js` preserves ElevenLabs' native OAuth settings when Codex runs.
- **Video guidance:** `prompts.js` explains the MCP-tab connection path and the use of ElevenLabs for voice generation; `agent-catalog.js` advertises the audio capability in the Video profile.
- **Binary check:** `safeBin` validates the `claude` path. `BIN_RE` is the allowed pattern. `quoteBin()` quotes the path, so paths with spaces work. Shell metacharacters are rejected. `authorize()` passes hand-quoted arguments verbatim to `cmd`. `quoteBin` and `BIN_RE` are exported for tests.
- **Tests:** `test/invideo-mcp.test.js` covers registration and login flows, name collisions, providers without a CLI, `parseStatus`, single-server checks and the three login-check failure modes. Not run in this docs pass. `test/prompts.test.js` covers the updated InVideo MCP-tab guidance. Not run in this docs pass.
- **Known limitations:** OAuth still completes in the terminal; rendering and end-to-end Electron UI behavior are not covered by the listed tests.

---

**Related:** [mcp-config](../../architecture/mcp-config.md)
