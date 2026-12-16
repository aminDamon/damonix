---
title: CLAUDE.md editor
area: flow
status: current
updated: 2026-11-23
summary: Per-project CLAUDE.md editor: guard, conflict detection, atomic write.
sources:
  - src/renderer/components/ClaudeMdEditor.jsx
  - src/main/index.js
---

# CLAUDE.md editor
Per-project editor for `<project>/CLAUDE.md` (`src/renderer/components/ClaudeMdEditor.jsx`, IPC `claudemd:read` / `claudemd:write` in `src/main/index.js`). Only that fixed filename is ever read or written, and both handlers resolve it through `fs-guard` (see below), so the project must be a registered session folder.
- **Unsaved-changes guard:** the editor reports dirty state to `App.jsx` via `onDirtyChange`. Switching session or opening the SEO view asks for confirmation before leaving the editor. Creating a new session asks before switching to it; the session itself is created first, so cancelling keeps it in the list without activating it. A `beforeunload` handler covers window close and reload while dirty.
- **Per-session keying and stale-load guard:** the editor is keyed by session id, and a sequence counter discards responses that arrive after the project changed or the component unmounted.
- **Conflict detection:** a save sends the mtime the editor loaded. If the file changed on disk (e.g. by an agent), the save is refused and the user chooses Overwrite or Reload.
- **Atomic write:** `claudemd:write` writes `CLAUDE.md.<pid>.<timestamp>.tmp` in the same directory and renames it over the target. The temp file is deleted if the write fails.
- **Line endings and BOM:** on read, the BOM is stripped and CRLF is normalised to LF for the editor. On write, the original BOM and dominant line ending are restored. New files are written as LF with no BOM.

---

**Related:** [fs-guard](fs-guard.md)
