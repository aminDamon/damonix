---
agent: coding
date: 2026-11-27
task: Add scoped Skill install proposals and post-task summary cards
flow: ops
result: done
review: skipped
---

# Scoped Skill install proposals

## Summary
Skill install requests now support explicit requests, blocking shortages and accompanying suggestions. The user can select source, employee and project/account scope; approved installs are deduplicated and protected from concurrent overwrite, while the summary card remains answerable after task completion.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/main/skill-proposals.js`, `src/main/orchestrator.js`, `src/main/prompts.js` | Define proposal sources and timing for explicit, blocking and accompanying requests | Keep proposal behaviour consistent across response paths |
| `src/main/index.js`, `src/main/install-store.js`, `src/main/installer.js` | Validate selections, record approval/history and install within the selected scope | Enforce explicit scope and prevent duplicate or concurrent installs |
| `src/main/agent-skills.js`, `src/main/agent-manager.js`, `src/main/skills-manager.js` | Resolve project/account availability and validate existing skills | Offer only usable choices to the selected employee |
| `src/renderer/components/InstallProposalModal.jsx`, `src/renderer/App.jsx`, `src/renderer/components/ChatSidebar.jsx` | Add scope selection, manual-work state and persistent post-task summary cards | Keep approval visible and actionable |
| `test/install-store.test.js`, `test/orchestrator.test.js`, `test/agent-skills.test.js` | Cover scope, history, deduplication, timing and same-name removal | Prevent regressions |

## Behaviour / API impact
Existing employee-card IPC now carries project and scope context for listing and removal. The proposal card uses the existing IPC path and remains actionable after task completion.

## Verification
Tests were updated; execution was not run in this docs pass.

## Follow-ups and risks
Manual UI verification is requested for the proposal modal, project/account defaults, no-download-before-approval, post-task card placement, rejection, and duplicate suppression.

## Docs updated
- Logic doc: [`logic/flows/ops/installs.md`](../../logic/flows/ops/installs.md)
- ADR (if any): none
- CHANGELOG: yes
