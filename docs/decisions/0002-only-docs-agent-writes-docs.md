# 0002. Only the `docs` agent writes documentation

- **Status:** accepted
- **Date:** 2026-11-23 (recorded from the existing design)
- **Area:** architecture

## Context
When every agent edits docs, edits collide, styles drift, and each agent spends tokens locating and rewriting docs it does not own.

## Decision
`coding`, `testing`, `security`, `seo` and others may **read** docs but must not create or edit `*.md`, `docs/**`, CHANGELOG, ADRs or `CLAUDE.md` (`NO_DOCS_RULES`). They end replies with a `CHANGES:` list; the orchestrator hands it to `docs` (`auto_doc`), which writes the logic doc, the agent report and the CHANGELOG entry (see [STANDARDS](../STANDARDS.md)).

## Alternatives considered
- **Each agent documents its own change** - inconsistent, duplicated, costly.
- **No automatic docs** - docs rot.

## Consequences
- Good: one voice and one place to enforce [STANDARDS](../STANDARDS.md); cheap hand-off.
- Cost/risk: `docs` only knows what `CHANGES:` says, so agents must write good `CHANGES:` lines. `github` and trivial changes skip it.

## References
[orchestration](../logic/architecture/orchestration.md).
