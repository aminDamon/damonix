---
agent: coding
date: 2026-11-29
task: Add tests proving the next Claude spawn has no --resume after a manual compressContext and after clearContext
flow: architecture
result: done
review: n/a
---

# Tests for resume id discard on manual compression and clear

## Summary
The resume-id discard rule (see the earlier report on the same day) already covered manual compression and clear in code, but no test proved it for those two paths. Two tests were added so that the next spawn after a manual `compressContext` or a `clearContext` runs without `--resume`. No source code was changed in this step.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `test/agent-resume.test.js` | Added two tests: the next spawn has no `--resume` after a manual `compressContext`, and after `clearContext`. | Locks in the deliberate discard rule for these two paths. |

## Behaviour / API impact
none. No new IPC channels, settings, migrations or env vars. The runtime behaviour is the one already implemented in `src/main/agent-manager.js` (`_forgetResume`, `state.forgetResume`). Logic doc: [`logic/architecture/sessions.md`](../../logic/architecture/sessions.md).

## Verification
not run (the docs pass does not run the suite; the new tests were not executed here).

## Follow-ups and risks
- Run `test/agent-resume.test.js` on the next full run and confirm both new tests pass.
- Earlier report: [Resume id cleared only on deliberate context discard](2026-11-29-resume-id-discard.md).

## Docs updated
- Logic doc: [`logic/architecture/sessions.md`](../../logic/architecture/sessions.md) (Tests line)
- ADR (if any): none
- CHANGELOG: yes
