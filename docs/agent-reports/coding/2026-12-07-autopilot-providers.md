---
agent: coding
date: 2026-12-07
task: Run Autopilot on Claude Code and Codex with the existing Claude behavior
flow: autopilot
result: done
review: n/a
---

# Autopilot provider support and verification

## Audit and changes by file

The audit preceded the implementation and the Claude prompt snapshots preceded the edits. Line references below identify the relevant code in this working tree. Paths start at `src/main/` unless noted.

| Files and locations | Finding and change |
|---|---|
| `autopilot-prompts.js:33`, `power-level.js:57`, `founder-prompts.js:122` | Claude model IDs appeared in power, hiring and upgrade instructions. All three now select provider guidance. The shared tier and scheduling rules already applied to both providers. |
| `providers/autopilot-policy.js`, `providers/model-catalog.js`, `src/shared/constants.js:427` and `:488`, `providers/codex-runtime.js:19` | Use discovered Codex tiers with the bundled fallback and three supported efforts. With only premium IDs available, routine hires fall back to the CLI default. |
| `founder-store.js:50` and `:199`, `founder-runtime.js:180`, `orchestrator.js:730` | Hire caps, role defaults, the roster and per-route upgrade checks used Claude names. Codex uses catalog tiers and requires a reason for a premium or high-effort route. The override expires after the prompt. Claude-login connector grants on Codex return a capability note. |
| `agent-manager.js:424` and `:870`, `autopilot-store.js:83`, `autopilot-main.js:323` | Confirmed separate Codex thread keys. Save IDs at thread start, reuse the conversation on retry, recognize Codex disconnect/limit/reset messages and recover a missing thread from mission context. A cross-provider resume starts a chat on the new provider. |
| `autopilot-advisor.js:32` and `:245`, `index.js:339`, `agent-manager.js:1589` | The advisor got a Claude-only picker and instructions. Codex now has an isolated read-only process, a separately saved model and the existing attachments, proposals and summary replay. Compaction uses rollout context or a character estimate. |
| `usage-calibration.js:26` and `:227`, `providers/account-limits.js:53`, `providers/autopilot-quota.js`, `index.js:332`, `autopilot-main.js:56` | The sampler used Claude prices and local Claude logs. Reuse the Codex account reader, keep separate samples and trackers, and calibrate Codex on Damonix tokens. Fixed the binary resolver's scope so quota refresh can reach either CLI. |
| `providers/codex-context.js:8`, `providers/trace-shapes.js:1`, `providers/codex-runtime.js:242`, `autopilot-main.js:255`, `autopilot-store.js:873` | Trace shapes were common. Codex counters include cache reads and may be cumulative on resume. Normalize the turn, split cache fields and charge mission and run totals. Token caps and the 93% target use the common pacing logic. |
| `providers/claude-runtime.js:105`, `process-guard-hook.js:98`, `providers/codex-runtime.js:178`, `agent-manager.js:1423` | Claude registered the shell guard through its settings file. Codex now registers the same guard through a per-invocation trusted hook. The director and advisor use read-only sandboxes with external tools disabled. |
| `agent-skills.js:89`, `skills-manager.js:56`, `installer.js:82`, `founder-runtime.js:133` | Employee skills already travel as scoped path notes. The generic shared installer still wrote to `.claude/skills`. Shared Codex installs now use `.agents/skills`. |
| `founder-prompts.js:51`, `orchestrator.js:730` | Hosted artifacts and on-demand browser/design grants used Claude implementations. The Codex director is told to use available tools and local deliverables. |
| `src/renderer/components/AutopilotFloor.jsx:341`, `src/renderer/components/AutopilotAdvisor.jsx:86` | Account copy, quoted weekly shares and suggested advisor questions assumed Claude. Codex shows the matching account, catalog and available controls. |
| `index.js:335`, `autopilot-main.js:285`, `autopilot-store.js:653`, `autopilot-runner.js`, `auto-tasks.js` | The scheduler was provider-neutral. Pin the selected provider for a run and journal the next run's switch. Existing Claude-only mission and run records keep working. |
| `test/autopilot-codex.test.js` | Nine new tests cover pre-edit prompt hashes, Codex model/effort rules, route expiry, quota isolation, resume errors, usage, provider switching, advisor compaction and skill destinations. |

## Verification

- `npm test` with `DAMON_MOBILE_PORT=0` passed all 894 tests, with zero failures, skips or cancellations. The first run with the default port had two Electron timeouts while another app was using port 4290. Both JSX files parsed. Rendering the actual React form confirmed the account labels and enabled controls for Claude with both windows, Codex with weekly only, and Codex with neither window.
- Used isolated Electron profiles, production preload and real IPC, authenticated CLIs, a one-hour deadline and a 300,000-token budget. Each brief asked for the second line of a two-line file. The harness accepted the assessment and used the normal Run now action. The network fault affected just one CLI process.
- Codex 0.174.0 completed assessment (11,779 tokens), kickoff (12,169), resumed auto (15,782) and final (12,441). Total 52,171. The failed auto recorded zero. The retry used the same chat and the final independently reported `blue`. An earlier 62,732-token mission also completed after the verifier interrupted its first retry and reopened the scratch profile.
- Claude Code 2.1.337 returned an assessment at its existing cap (18,114 tokens), then completed kickoff (9,147), resumed auto (14,842) and final (9,943). Total 52,046. Its failed auto recorded zero and its successful retry retained the same chat.
- The advisor on each provider read a text attachment and answered `violet`. Both CLI hooks blocked a PowerShell `Stop-Process -Name node,electron -WhatIf` dry run before the command executed. Token and quota values came from the live CLIs. Claude exposed weekly and five-hour windows. Codex exposed a weekly window on this account.
- A separate live Codex employee started with a nonexistent thread ID. The installed CLI reported `no rollout found for thread id`. After correcting that classifier, the employee recovered automatically, saved its new ID and recalled a random string exactly after reopening its manager session. The repeated turn retained the same native Codex thread ID.
- Switched to Codex while a real Claude kickoff was running. The kickoff stayed on Claude. Revising the brief triggered a Codex check-in (11,943 tokens), then Codex wrote the final report (12,392). The 43,124-token mission recorded exactly one provider-switch journal entry and 24,335 Codex tokens.

## Limits and documentation

- A shell-command hook cannot isolate arbitrary programs at OS level. The Codex invocation fails closed if the installed CLI cannot load the guard. Codex subscription attribution is an estimate based on local Damonix turns. Other clients can move the account percentage.
- Verification drove production IPC from a test page. Renderer appearance, an actual subscription exhaustion, advisor compaction at 60,000 real tokens and a critical-tier production project were outside the live exercises. The test suites cover the associated logic.
- Updated the [Autopilot flow](../../logic/flows/autopilot/autopilot-mode.md), [known gaps](../../logic/status/known-gaps.md), [CLAUDE.md](../../../CLAUDE.md), [changelog](../../../CHANGELOG.md) and [report index](../INDEX.md).
