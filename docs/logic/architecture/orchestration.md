---
title: Orchestration loop
area: architecture
status: current
updated: 2026-11-23
summary: How a prompt becomes a task, how hand-offs are counted and gated, and the mandatory review and auto-documentation steps.
sources:
  - src/main/orchestrator.js
  - src/shared/constants.js
  - src/main/review-diff.js
  - src/main/prompts.js
---

# Orchestration loop

```
user prompt
   │
   ▼
aminDamon (JSON decision)
   ├─ answer ───────────────────────────────► final reply
   ├─ WHY_QUESTION ─► question card ─► answer back to aminDamon
   └─ route / route_parallel
        ▼
   target agent(s) — separate processes, per-task file locks
        │
        ├─ reply has non-empty CHANGES: ─► reviewer (once, exempt from passes)
        │                                    └─ VERDICT back to aminDamon
        ▼
   aminDamon decides again
        • CHANGES_REQUESTED → coding (ordinary pass)
        • APPROVE / no review → auto_doc → docs (once, exempt from passes)
        • final answer
```

## Pass limits (`LOOP` in `src/shared/constants.js`)
Counters are **per task** and reset on every new user prompt.
1. `aminDamon` may hand work to another agent **once, freely** (`FREE_PASSES: 1`).
2. The **second pass needs user confirmation** (`agent:pass-confirm-request` / `-response`).
3. After confirmation at most **2 more** passes (`EXTRA_PASSES_AFTER_CONFIRM: 2`).
4. Beyond that the loop stops and control returns to the user.

`reviewer` and `auto_doc` are exempt from counting and confirmation.

## Mandatory review
- After a `coding` step whose reply has a non-empty `CHANGES:` list, `orchestrator.js` runs `reviewer` once per prompt, before `auto_doc`.
- **Skipped for trivial changes**: `TRIVIAL: yes` from coding, or all CHANGES entries are deletions (`isTrivialChange`). Then neither review nor `auto_doc` runs.
- `CHANGES_REQUESTED` (BLOCKER/MAJOR findings) → `aminDamon` routes back to `coding` as a normal pass.
- Token saving: each review starts from a fresh reviewer context (`manager.resetAgent`) and carries `git diff HEAD` of the CHANGES files, capped at 30k chars (`review-diff.js`, best effort).
- If the reviewer call fails, the orchestrator reports the review was not done.
- Not implemented: a UI for the review; special handling of idea-generated changes.
- Tests: `test/orchestrator.test.js`, `test/prompts.test.js`, `test/review-diff.test.js`.

## Auto-documentation
- Only `docs` writes documentation. Other writers end replies with `CHANGES:`; the orchestrator collects them (`changeLog`) and builds the hand-off with `AUTO_DOC_TASK`.
- The hand-off is exempt from passes, once per prompt, and `github` never triggers it.
- `docs` follows [`STANDARDS.md`](../../STANDARDS.md): update the logic doc of the flow, write one report per contributing agent in `docs/agent-reports/<agent>/`, add one CHANGELOG entry.
- `flow` is for ambiguity only; clear tasks go straight to `coding`.

## Parallelism and locks
`route_parallel` is for read-only agents. Writers declare files, locked per task (`sessionId::taskId`) and across chats of one project by scope ([sessions](sessions.md)).

## Disabled agents
Skipped in routing; if `aminDamon` itself is disabled the prompt errors ([disable-agents](../flows/ops/disable-agents.md)).
