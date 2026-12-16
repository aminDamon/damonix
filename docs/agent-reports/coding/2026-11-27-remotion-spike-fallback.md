---
agent: coding
date: 2026-11-27
task: Record the current Remotion spike verdict for checklist item 10
flow: none
result: done
review: n/a
---

# Remotion spike screenshot fallback

## Summary
The [November 24 spike report](2026-11-24-remotion-real-component-spike-2.md) records the historical `REAL_COMPONENT` verdict. The current verdict is `SCREENSHOT_FALLBACK`, so phase 2 proceeds with screenshots.

- `[time]` The initial spike's total duration was not recorded.
- `[visual]` No approved visual reference is available to establish SSIM of at least 0.98.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `marketing/videos/real-component-spike/fallback-criteria.js` | Applies the disabled 3D policy and reports missing timing or SSIM evidence explicitly | Makes fallback decisions explicit |
| `test/video-spike-fallback.test.js` | Covers 3D fallback with passing and failing quality, plus the missing approved reference message | Checks the policy and diagnostic |

## Behaviour / API impact
While the phase 3 policy is disabled, `threeD: true` selects `SCREENSHOT_FALLBACK` even with `qualityOk: true`.

## Verification
Tests and renders were not run during this documentation pass.

## Follow-ups and risks
The initial spike timing and approved visual reference remain unavailable.

## Docs updated
- Logic doc: [Video production](../../logic/flows/video/video-production.md)
- CHANGELOG: yes
