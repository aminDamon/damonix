# 0001. One persistent CLI process per agent

- **Status:** accepted
- **Date:** 2026-11-23 (recorded from the existing design)
- **Area:** architecture

## Context
Agents need their own tool sets, model, effort, MCP servers and context. Starting a CLI per message loses the prompt cache and context; sharing one process mixes tool sets and contexts.

## Decision
We spawn **one long-lived `claude -p` process per `(sessionId, agentId)`** (plus extra slots for concurrent tasks) and talk to it with `stream-json` over stdin/stdout. Agents never message each other; hand-offs go through `aminDamon` and the agent manager.

## Alternatives considered
- **A process per message** - loses cache and context, pays MCP start-up every time.
- **A single multi-role process** - one tool set for everyone, context bleeds between roles, no per-agent token budget.

## Consequences
- Good: per-agent cache, tools, model/effort; hand-offs can be counted and gated.
- Cost/risk: credits and RAM grow with running chats; closing the app kills all processes (mitigated by `--resume` on the main slot).
- Follow-ups: context growth is handled by [compress-context](../logic/flows/context/compress-context.md).

## References
[overview](../logic/architecture/overview.md), [sessions](../logic/architecture/sessions.md).
