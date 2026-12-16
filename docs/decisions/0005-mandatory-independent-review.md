# 0005. Mandatory independent review of `coding` changes

- **Status:** accepted
- **Date:** 2026-11-23 (recorded from the existing design)
- **Area:** architecture

## Context
An agent reviewing its own change tends to approve it, and a review that depends on routing luck gets skipped when it matters.

## Decision
After `coding` reports a non-empty `CHANGES:`, the orchestrator runs a **read-only `reviewer`** once per prompt, exempt from pass counting and user confirmation, with a fresh context and the `git diff HEAD` of the changed files. Trivial changes skip it.

## Alternatives considered
- **Reviewer only on request** - skipped in practice.
- **Counting the review as a pass** - would starve real hand-offs.

## Consequences
- Good: every non-trivial change gets a second look at bounded cost.
- Cost/risk: one extra Sonnet turn per change; no UI for the review yet.

## References
[orchestration](../logic/architecture/orchestration.md).
