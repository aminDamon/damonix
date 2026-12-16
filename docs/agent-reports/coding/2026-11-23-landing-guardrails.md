---
agent: coding
date: 2026-11-23
task: Fix overlapping steps in the landing page Guardrails section
flow: none
result: done
review: n/a
---

# Landing Guardrails: one active step at a time

## Summary
The Guardrails section used four scroll-linked opacity and position windows, so adjacent steps could be visible together during fast scrolling. It now derives one active index from scroll progress and renders a single step inside `AnimatePresence mode="wait"`.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `landing/components/sections/Guardrails.tsx` | Replaced `useTransform` windows (`ruleWindow`, `FADE`) with an active-index state updated by `useMotionValueEvent`. `Rule` and `Numeral` render one at a time in `AnimatePresence mode="wait"`. Removed the `MotionValue` import; added `AnimatePresence`, `useMotionValueEvent`, `useEffect`, `useState`. | Guarantees steps never overlap. |

## Behaviour / API impact
none

## Verification
not run

## Follow-ups and risks
- Verify visually in the browser that transitions look right on fast and slow scroll.

## Docs updated
- Logic doc: [`logic/product/landing.md`](../../logic/product/landing.md)
- ADR (if any): none
- CHANGELOG: yes
