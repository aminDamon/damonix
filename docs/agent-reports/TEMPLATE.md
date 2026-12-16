---
agent: coding            # aminDamon | coding | flow | docs | reviewer | testing | security | analyze | idea | seo | marketing | blog | video
date: YYYY-MM-DD
task: One-line description of what the user asked
flow: filesystem | cabinet | testing | blog | git | goal | context | ops | architecture | integration | server | none
result: done | partial | blocked
review: approved | changes-requested | skipped | n/a
---

# <Short title of the change>

## Summary
Two or three sentences: what changed and why.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/example.js` | ... | ... |

## Behaviour / API impact
New or changed IPC channels, settings, migrations, env vars, prompts. Write `none` if none.

## Verification
What was run (`npm test`, one suite, manual check) and the outcome. Write `not run` if not run.

## Follow-ups and risks
Open questions, known limitations, things the next agent should know. Write `none` if none.

## Docs updated
- Logic doc: [`logic/...`](../../logic/...)
- ADR (if any): [`decisions/...`](../../decisions/...)
- CHANGELOG: yes | no
