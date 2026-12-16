---
agent: coding
date: 2026-11-24
task: Unit tests for the release scripts and readability fix in publish-update.sh
flow: ops
result: done
review: n/a
---

# Release script unit tests

## Summary
Adds unit tests for `scripts/verify-release.js` and `scripts/fix-latest-yml.js`. Also changes how `OLD_VER` is read in `scripts/publish-update.sh` (`node -e` instead of `sed | tr`). The behaviour is meant to be the same.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `test/verify-release.test.js` | New. Covers version, path/url regex, size, sha512, blockmap. | Test the verify script |
| `test/fix-latest-yml.test.js` | New. Covers prefixing, idempotency, missing version, quotes, CRLF. | Test the prefix script |
| `scripts/publish-update.sh` | `OLD_VER` is extracted with `node -e` instead of `sed | tr`. | Readability only |

## Behaviour / API impact
none

## Verification
- `not run`: the coding agent did not report a test run in the CHANGES list.

## Follow-ups and risks
- Run `node --test` or the project test command on the two new files.
- `publish-update.sh` is not exercised by tests; the change to `OLD_VER` is unverified in a shell run.

## Docs updated
- Logic doc: [`logic/flows/ops/auto-update.md`](../../logic/flows/ops/auto-update.md) (tests section)
- ADR (if any): none
- CHANGELOG: yes
