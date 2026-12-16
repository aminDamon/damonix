---
agent: coding
date: 2026-11-29
task: Fix inflated Codex usage records after resume and add a script to repair existing usageLedger entries from the rollouts
flow: ops
result: done
review: n/a
---

# Codex ledger repair script and per-turn usage on resume

## Summary
Codex CLI 0.172.0 reports the whole thread's total usage on resume, so usage was overcounted after a full restart. `turnCounts` now converts that total into the turn's own usage using the rollout's `total_token_usage`. A new script, `scripts/repair-codex-ledger.js`, rebuilds already-inflated `usageLedger` records from the rollouts. It previews by default and only writes with `--apply`.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `scripts/repair-codex-ledger.js` | New script. Preview by default; `--apply` takes a backup and refuses while the app is open. Options: `--apply`, `--data-dir`, `--codex-home`. | Repair records already inflated by the overcount. |
| `test/repair-codex-ledger.test.js` | New tests: preview, apply and backup, repeated run, refusal while the app is open, and a leftover lockfile. | Covers the script's safety paths. |
| `test/provider-runtime.test.js` | Regression test: after a full restart, a CLI that reports the thread total is counted per turn. | Locks in the per-turn conversion. |

## Behaviour / API impact
- Codex usage after resume is counted per turn (`turnCounts` in `codex-runtime.js`).
- Script only: only `in`, `out` and `cr` of the raw records change.
- No new IPC channels, settings or migrations.
- Logic doc: [`logic/architecture/providers.md`](../../logic/architecture/providers.md).

## Verification
not run (the docs pass does not execute the suite; the new tests were not executed here).

## Follow-ups and risks
- Run `test/repair-codex-ledger.test.js` and `test/provider-runtime.test.js` on the next full run.
- Users should run the script in preview first, with the app closed, and keep the backup `--apply` makes.

## Docs updated
- Logic doc: [`logic/architecture/providers.md`](../../logic/architecture/providers.md)
- ADR (if any): none
- CHANGELOG: yes
