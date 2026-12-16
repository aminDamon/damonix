---
agent: coding
date: 2026-11-24
task: Single download link setting for the landing page, and safe new-tab opening for external download links
flow: none
result: done
review: n/a
---

# Landing download link: one setting, safe external links

## Summary
Added `landing/lib/config.ts` as the one place to set the installer download URL (`DOWNLOAD_URL`, empty placeholder). `DownloadButton` now defaults to that URL and falls back to `#download` when it is empty. External http(s) links open in a new tab with `rel="noopener noreferrer"`. Buttons with an explicit in-page `href` are unchanged.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `landing/lib/config.ts` | New file exporting `DOWNLOAD_URL` (empty placeholder) | One setting for the installer link |
| `landing/components/ui/DownloadButton.tsx` | Default `href` is `DOWNLOAD_URL`, falling back to `#download` when empty; http(s) links get `target="_blank"` and `rel="noopener noreferrer"` | Single source for the link; prevent reverse-tabnabbing on new-tab downloads |

## Behaviour / API impact
- New export: `DOWNLOAD_URL` from `landing/lib/config.ts`.
- `DownloadButton` without `href` now links to `DOWNLOAD_URL` (or `#download` while it is empty).
- http(s) `href` values open in a new tab. In-page anchors such as Hero's `#how` are unchanged.
- No env vars, IPC, or Electron app changes.

## Verification
not run (no build or lint run for this report; changes were checked by reading the source only)

## Follow-ups and risks
- `DOWNLOAD_URL` is empty; set it before launch.

## Docs updated
- Logic doc: [`logic/product/landing.md`](../../logic/product/landing.md)
- ADR (if any): none
- CHANGELOG: yes
