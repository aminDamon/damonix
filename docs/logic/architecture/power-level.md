---
title: Power level per chat
area: architecture
status: current
updated: 2026-12-02
summary: The low/medium/high "Power" setting of a chat, what it changes in aminDamon's model/effort picks and in code review, in Team and Founder mode.
sources:
  - src/main/power-level.js
  - src/main/orchestrator.js
  - src/main/agent-manager.js
  - src/renderer/components/PowerSelector.jsx
  - test/power-level.test.js
---

# Power level per chat

**Power** (`low` | `medium` | `high`, default `medium`) says how strong and expensive a team aminDamon runs. It is the app's own setting, not the provider's per-agent *effort* ([models and effort](models-and-effort.md)).

- Stored per chat (`session.power`, IPC `sessions:setPower`). A new chat, including an auto-task chat, starts at `medium`.
- Set it under the chat's input box or with the L / M / H buttons on the chat's row in the project list.
- Read when a task starts: a running task keeps its level.
- Agent system prompts do not change. aminDamon gets a short note with the user's message (`routerNote`).
- When the level changes, the model/effort picks of the chat's other agents are dropped (`AgentManager.applyPowerLevel`). aminDamon's own model stays.

## Team mode

| | low | medium | high |
|---|---|---|---|
| Models aminDamon may pick | no Opus/Fable | normal rules (Opus needs `heavy`) | all, no `heavy` flag needed |
| Default when he names none | cheapest (Claude: Haiku) | agent profile | strongest (Claude: Opus) |
| Effort | low, medium (higher is lowered) | low to high | low to xhigh (`max` becomes `xhigh`; Codex stops at high) |
| `video` model floor | lifted (Sonnet 5.5, medium) | kept | kept |
| Mandatory review | only routes with `"review": true` | normal | every change, trivial ones too |
| Reviewer | Sonnet 5, medium | its profile | strongest model, high, strict instruction |
| Reviews per prompt | 1 | 1 | 2 (the second checks the fix) |

The user's explicit model request (`requested_model`) wins at every level.

## Founder mode

The founder [cost policy](../flows/founder/founder-mode.md#cost-policy) is unchanged at every level (hire caps, `upgrade_reason`, 2 review rounds). Model and effort follow the level through the note to aminDamon only, so they are guidance, not enforced. The review follows it in code: `low` reviews only `"review": true` routes (a review aminDamon routes himself still runs), `high` reviews trivial changes and adds the strict instruction.

## Not affected

Goal mode keeps its mandatory review at every level.
