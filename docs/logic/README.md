# Logic documentation map

Everything here describes how Damonix works **today**. Each file is one topic with front matter (see [`../STANDARDS.md`](../STANDARDS.md)). Edit in place; history lives in [`../agent-reports/`](../agent-reports/README.md) and [`../decisions/`](../decisions/README.md).

## architecture/ — system-wide design
| Doc | Read it to learn… |
|-----|-------------------|
| [overview](architecture/overview.md) | What the app is, the process model, the main building blocks |
| [agents](architecture/agents.md) | The roster, roles and profile fields |
| [orchestration](architecture/orchestration.md) | The routing loop, pass limits, mandatory review, auto-doc |
| [sessions](architecture/sessions.md) | Chats, tasks, slots, file locks, restart recovery |
| [models-and-effort](architecture/models-and-effort.md) | Per-agent model/effort choice and auto-pick |
| [power-level](architecture/power-level.md) | Per-chat low/medium/high "Power": model/effort picks and review strictness |
| [providers](architecture/providers.md) | Claude Code / Codex detection, runtimes, cost accounting |
| [auth](architecture/auth.md) | Local users, login, lockout, per-user stores |
| [mcp-config](architecture/mcp-config.md) | How agents load MCP servers |
| [code-layout](architecture/code-layout.md) | Annotated source tree |
| [dev-setup](architecture/dev-setup.md) | Scripts, tests, build, environment notes |

## flows/ — one folder per user-facing flow
| Flow | Docs |
|------|------|
| **filesystem/** | [fs-guard](flows/filesystem/fs-guard.md) · [claude-md-editor](flows/filesystem/claude-md-editor.md) |
| **cabinet/** | [cabinet](flows/cabinet/cabinet.md) · [attachments](flows/cabinet/attachments.md) |
| **blog/** | [agent-format](flows/blog/agent-format.md) · [project-config](flows/blog/project-config.md) · [project-format](flows/blog/project-format.md) |
| **git/** | [github-agent](flows/git/github-agent.md) |
| **goal/** | [goal-mode](flows/goal/goal-mode.md) |
| **founder/** | [founder-mode](flows/founder/founder-mode.md) (aminDamon alone: hires, trains and runs a per-project team; Explain me) |
| **autopilot/** | [autopilot-mode](flows/autopilot/autopilot-mode.md) (one Markdown mission + token budget + time + power; an assessment first, then aminDamon plans, staffs, paces his sessions and reports live with no approvals) |
| **context/** | [compress-context](flows/context/compress-context.md) |
| **video/** | [video-production](flows/video/video-production.md) (engine order, consent, Remotion kit) |
| **ops/** | [installs](flows/ops/installs.md) · [scheduler](flows/ops/scheduler.md) · [resource-monitor](flows/ops/resource-monitor.md) · [disable-agents](flows/ops/disable-agents.md) · [auto-update](flows/ops/auto-update.md) |

## integrations/ — services and side processes
[gmail](integrations/gmail.md) · [umami](integrations/umami.md) · [shared-server-storage](integrations/shared-server-storage.md)

## server/ — the standalone shared server
[server](server/server.md) (endpoints, config, migration, WebSocket, license tokens and endpoints)

## product/ — narrative docs (Persian)
[overview-fa](product/overview-fa.md) (full technical walkthrough) · [project-and-agents-fa](product/project-and-agents-fa.md) (agents and sidebar in detail) · [product-intro-fa](product/product-intro-fa.md) (public product introduction) · [landing](product/landing.md) (standalone `landing/` Next.js page)

> These three predate the English split and partly overlap with the English docs above. When they disagree with the code, the English flow doc and the code win; fix the Persian text when you touch it.

## status/
[known-gaps](status/known-gaps.md)

## Adding a doc
1. Pick the folder with the table in [`STANDARDS.md`](../STANDARDS.md) §1.
2. Copy the front matter from §3, fill `sources`.
3. Link it from this page.
