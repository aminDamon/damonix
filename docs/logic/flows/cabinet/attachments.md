---
title: Note attachments
area: flow
status: current
updated: 2026-11-23
summary: Project-relative file attachments on cabinet notes.
sources:
  - src/main/cabinet-store.js
---

# Note attachments
Notes carry `attachments: { id, name, rel, addedAt }[]` (max 20, project-relative file references, deduped case-insensitively; checklists and qa docs never have them; legacy docs lack the field, so readers use `doc.attachments || []`). `normalizeAttachment` in `cabinet-store.js` rejects absolute, drive, `..`, empty-segment and NUL paths. IPC `cabinet:mutate` actions `addAttachment` (data `{ rel, name? }`; the file must exist and pass `fs-guard`, the validated rel is stored) and `removeAttachment` (data `{ attachmentId }`). UI: `CabinetPanel.jsx` has a side-by-side live Markdown preview while editing a note and an Attachments section (add by path, click to preview via `fs.read` / `fs.readBinary`). Agents cannot add attachments (no `CABINET_PROPOSE` support). Tests in `test/cabinet-store.test.js`; the action handlers in `index.js` have no test.

---

**Related:** [cabinet](cabinet.md) · [fs-guard](../filesystem/fs-guard.md)
