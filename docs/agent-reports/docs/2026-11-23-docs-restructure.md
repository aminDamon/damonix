---
agent: docs
date: 2026-11-23
task: Replace the simple docs layout with a structured documentation system and migrate existing docs
flow: architecture
result: done
review: n/a
---

# Documentation restructure

## Summary
`docs/` was a single 400-line `reference.md` plus a few large narrative files. It is now split into `logic/` (living knowledge base by flow), `agent-reports/` (per-agent work log) and `decisions/` (ADRs), with conventions in `STANDARDS.md`. See [ADR 0006](../../decisions/0006-structured-docs-and-agent-reports.md).

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `docs/reference.md` | Split verbatim into 27 files under `logic/architecture`, `logic/flows`, `logic/integrations`, `logic/status`; file removed | One topic per file, small edits |
| `docs/goal-mode.md` | Moved to `logic/flows/goal/` | Grouped by flow |
| `docs/server.md` | Moved to `logic/server/` | Grouped by area |
| `docs/overview-fa.md`, `project-and-agents.md`, `معرفی-محصول.md` | Moved to `logic/product/` (ASCII names, suffix `-fa`) | Persian narrative docs kept together |
| `docs/README.md`, `STANDARDS.md`, `logic/README.md` | New | Entry point, rules, map |
| `logic/architecture/{overview,agents,orchestration,dev-setup}.md` | New | System-wide design previously only in `CLAUDE.md` / Persian docs |
| `decisions/0001-0006` | New ADRs | Record the main existing decisions |
| `agent-reports/` | New (README, TEMPLATE, INDEX) | Per-agent work log |
| `src/main/prompts.js`, `src/main/orchestrator.js` | `docs` prompt and `AUTO_DOC_TASK` follow the new structure | So future agent runs keep the system alive |
| `CLAUDE.md` | Pointers updated from `docs/reference.md` to `docs/logic/...` | Old file no longer exists |

## Behaviour / API impact
No runtime API change. Prompt text of `docs` and the auto-doc task changed.

## Verification
Link check over `docs/` and `npm test` (prompts and orchestrator suites).

## Follow-ups and risks
- Two stale statements in the old reference were corrected (blog output parsing is implemented; see `logic/status/known-gaps.md`).
- The three Persian documents still overlap with the English flow docs; reconcile when touched.
- Historic CHANGELOG entries still mention `docs/reference.md` and `docs/server.md`; left unchanged as history.

## Docs updated
- Logic doc: [`logic/README.md`](../../logic/README.md)
- ADR: [`0006`](../../decisions/0006-structured-docs-and-agent-reports.md)
- CHANGELOG: yes
