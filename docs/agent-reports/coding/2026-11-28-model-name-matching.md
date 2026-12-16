---
agent: coding
date: 2026-11-28
task: Resolve user-typed model names (spacing, dashes, dots, claude/anthropic prefix, bare family names) to Claude model IDs
flow: architecture
result: done
review: n/a
---

# Typed model name matching

## Summary
Users often type model names loosely (for example `Claude Haiku 5.5` or `sonnet 5.5`). `resolveRequestedModel` now matches these against the known model IDs ignoring case, spaces, dashes and dots, and ignoring a leading `claude` or `anthropic`. For Claude, a bare family name (haiku, sonnet, opus, fable) resolves to the newest version of that family. This avoids rejecting a clearly meant model.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/agent-manager.js` | Added `modelNameParts` and `matchModelName`; `resolveRequestedModel` uses them | Loose matching of typed names and newest-version resolution for bare family names |
| `test/agent-manager.test.js` | Test that typed names convert to model IDs | Covers the new matching rules |

## Behaviour / API impact
No IPC, setting, migration or env var change. Model names that previously matched exactly still resolve the same way. Names that used to fail because of spacing, case, dashes, dots or a missing prefix now resolve. A bare family name on Claude now resolves to the newest version.

## Verification
not run

## Follow-ups and risks
- Matching runs on the Claude path and the bare-family rule applies only to claude/anthropic; check that Codex names are not affected if new families are added.
- Newest-version resolution depends on the catalog order in `MODEL_CATALOG`.

## Docs updated
- Logic doc: [`logic/architecture/models-and-effort.md`](../../logic/architecture/models-and-effort.md)
- ADR (if any): none
- CHANGELOG: yes
