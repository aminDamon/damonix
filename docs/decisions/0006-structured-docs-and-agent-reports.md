# 0006. Structured docs: `logic/` + `agent-reports/` + ADRs

- **Status:** accepted
- **Date:** 2026-11-23
- **Area:** architecture

## Context
Documentation was one 400-line `reference.md` plus a few large narrative files. Things were hard to find, one fact could not be updated without touching others, nothing recorded what each agent changed, and the `docs` agent had no clear target structure.

## Decision
`docs/` is split into `logic/` (living knowledge base, one topic per file, grouped by flow, with front matter), `agent-reports/<agent>/` (append-only per-run reports with an index) and `decisions/` (ADRs). Conventions live in [`STANDARDS.md`](../STANDARDS.md); the `docs` agent prompt and the `auto_doc` task follow them.

## Alternatives considered
- **Keep one reference file** - does not scale, merges badly, no history.
- **Reports inside CHANGELOG** - mixes release notes with per-agent detail.
- **A wiki outside the repo** - drifts from the code and agents cannot grep it.

## Consequences
- Good: findable docs, small edits, traceable agent work, docs reviewed with code.
- Cost/risk: more files; mitigated by `logic/README.md`, `INDEX.md` and `sources:` front matter so `docs` can grep the right doc cheaply.

## References
[STANDARDS](../STANDARDS.md), [agent-reports](../agent-reports/README.md).
