---
agent: coding
date: 2026-11-24
task: Show DAMONIX instead of DAMON on the sidebar header and the office floor sign, with the sign text fitted to its width
flow: none
result: done
review: n/a
---

# DAMONIX on the sidebar header and floor sign

## Summary
The chat sidebar header now reads "DAMONIX" and the old "Corp" subtitle is removed, since it was part of the old name. The wall sign on the 3D office floor also reads "DAMONIX". The sign text now shrinks to at most 80% of the canvas width, and its underline is sized to the measured text, instead of a fixed 300px width. This stops the text from running past the sign.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/renderer/components/ChatSidebar.jsx` | Header text "DAMON / Corp" changed to "DAMONIX"; "Corp" subtitle removed | Brand name |
| `src/renderer/components/CompanyFloor.jsx` | Sign text "DAMON" changed to "DAMONIX"; font scales to at most 80% of canvas width; underline matches measured text width (was fixed 300px) | Keep the longer name inside the sign |

## Behaviour / API impact
- UI text only. No IPC, setting, env var or migration change.
- The sign font size now depends on canvas width and text width.

## Verification
Not run. The change summary did not list a visual check, a test or a build. The `letterSpacing` fit was not checked on screen, and the earlier note said the text might not fit.

## Follow-ups and risks
- Check the sign visually at small and large window sizes, with `letterSpacing` on. The text may still be cramped.
- The sidebar header is not described in any logic doc, so no flow doc was changed.

## Docs updated
- Logic doc: none (no logic doc describes the sidebar header or the floor sign text)
- ADR (if any): none (rename covered by [ADR 0007](../../decisions/0007-keep-legacy-app-identifiers.md))
- CHANGELOG: yes
