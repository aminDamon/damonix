---
title: Cabinet (filing cabinet, whiteboard, checklists)
area: flow
status: current
updated: 2026-11-23
summary: Per-project user-approved documents: data model, proposals, whiteboard, panel editing.
sources:
  - src/main/cabinet-store.js
  - src/renderer/components/CabinetPanel.jsx
  - test/cabinet-store.test.js
---

# Cabinet (filing cabinet, whiteboard, checklists)
Per-project documents the user approves, stored in electron-store under `cabinet` as `{ [projectPath]: Doc[] }`. Logic lives in `src/main/cabinet-store.js`; UI in `CabinetStation.jsx` (3D whiteboard and cabinet), `CabinetPanel.jsx` (editor) and `CabinetProposalModal.jsx` (approval dialog).
- **Source badge:** `CabinetStore.source(projectPath)` (IPC `cabinet:source`, `api.cabinet.source` in `preload.js`) reports where the cabinet lives: `local` for unbound projects, `server` when the bound server answers a `ServerCabinetBackend.load` probe, or `offline` when bound but unreachable. `SourceBadge` in `CabinetPanel.jsx` shows it next to "Document Cabinet" and refreshes when the panel opens, the project changes, or docs reload.
- **Doc:** `{ id, kind: 'checklist' | 'qa' | 'note' | 'article', title, body, items, createdBy, createdAt, updatedAt }`. Notes and articles have no items. `qa` is user-only (see below); the old `reminder` kind was removed and legacy reminder docs are read as `checklist`.
- **Item:** `{ id, text, done, doneAt, dueAt, description, priority, tags, assign }`.
  - `text`: max 500 chars.
  - `description`: optional, max 2000 chars, trimmed. Default `''`.
  - `priority`: `low` | `normal` | `high`. Any other value becomes `normal`. Default `normal`.
  - `tags`: array (or comma-separated string). Each tag is trimmed, leading `#` removed, max 30 chars, deduplicated case-insensitively, max 10 per item. Default `[]`.
  - Items stored before these fields existed have none of them. Readers must default them (`CabinetPanel` uses `item.tags || []` and falls back to `normal`); the store does not backfill old items when they are updated.
- **Proposals:** agents propose changes with `CABINET_PROPOSE:` lines (prompts in `src/main/prompts.js`). `normalizeProposal` keeps `description`, `priority` and `tags` on add/update items. The user approves every change before `apply` writes it.
- **Whiteboard order:** open items sorted overdue first, then high to low priority, then earliest due date, then most recently updated doc.
- **Agent context:** `index()` for aminDamon lists only item text and done counts, not the new fields.
- **Demo stub:** `src/renderer/lib/cabinetStub.js` uses the same field shapes for the browser-only preview. Its sanitizer is simpler than the store's: it does not dedupe tags or clip them to 30 chars, so keep the two in mind when changing the rules.
- **Panel editing (`CabinetPanel.jsx`):**
  - Drag-and-drop attachments: files dropped on the panel are attached. Drops from outside the project are rejected (the path comes from `window.damon.fs.pathForFile(file)`, `src/main/preload.js`).
  - Inline edit in `AttachmentPreview`: only `TEXT_EXT` attachments are editable. Saving calls `fs:mutate` with `action: 'write'` and the mtime that was loaded, so a file changed on disk gives `CONFLICT` instead of being overwritten.
  - `TEMPLATES` object and `TemplateMenu` provide starter content.
  - Checklist export: the `ExportMenu` dropdown in the checklist header (next to Delete) exports the current checklist as md, json or csv. `exportChecklist()` formats it and `downloadText()` saves it as a blob download. Export is read-only and does not change the document.
  - The browser-only demo stub's `fs.mutate` still returns "Not available", so none of this works in the preview.

**Body limits:** `apply()` clamps a replaced `body` to `bodyMax(kind)` (20000 chars for notes, checklists and qa; articles keep up to `ARTICLE_BODY_MAX`, 200 KB). `normalizeProposal` clips update `body` / `appendBody` to 200 KB because the kind is not known there. `appendBody` is ignored for articles.
**Tests:** `test/cabinet-store.test.js` (12 tests): defaults, sanitizing, partial updates that leave other fields alone, legacy items, proposal round-trips, and body clamping per kind. `test/fs-guard-write.test.js` covers `writeFile`.

---

**Related:** [attachments](attachments.md)
