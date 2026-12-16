---
title: Guarded project filesystem (fs-guard)
area: flow
status: current
updated: 2026-11-23
summary: The only code that maps renderer paths to disk: rules, limits, IPC, write operations, tests.
sources:
  - src/main/fs-guard.js
  - test/fs-guard.test.js
  - test/fs-guard-write.test.js
---

# Guarded project filesystem (fs-guard)
All renderer-supplied project paths go through `src/main/fs-guard.js`. It is the only code that should map a renderer path to disk for project files.
- **`resolveInProject(projectPath, rel, opts)`:**
  - The project root must be an absolute, existing directory, and it is resolved with `realpath`.
  - With `isKnownRoot` (set by the IPC layer), the root must match a registered session folder. Comparison is case-insensitive on Windows.
  - `rel` must be a relative string, at most 1024 chars, with no NUL bytes. Absolute paths and drive letters are rejected.
  - On Windows, `rel` is rejected (`BAD_PATH`) if any segment contains `:` (alternate data streams such as `a.txt:stream`) or is a reserved device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9`, with or without an extension, e.g. `aux.txt`, `NUL.`).
  - The resolved path must stay inside the root. Only a real `..` segment counts as traversal; names that merely start with `..` (e.g. `..dots.txt`) are allowed.
  - Symlink and junction containment: the real location (`realpath`, or the nearest existing parent for missing targets) must also stay inside the root. The returned `abs` is that real location, so callers open exactly what was validated.
  - The deny-list applies to every segment, both before and after the realpath check. Names are normalised before matching (trailing dots and spaces stripped, since Windows ignores them), so `.git.` and `.GIT ` are denied too.
- **Deny-list:** the segments `.git`, `.ssh`, `.aws`, `.gnupg`, and file names matching `.env*`, `.npmrc`, `.pypirc`, `.netrc`, `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519` (+`.pub`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`, `credentials(.json)`, and `secret(s).json|yaml|yml|toml`. Denied entries are hidden from listings.
- **Limits:** reads are capped at 512 KB (`truncated: true` when cut). Listings are capped at 500 entries, folders first. Binary files are detected by a NUL byte in the first 8 KB and returned with `binary: true` and no content.
- **IPC:** `fs:list` (`IPC.FS_LIST`) and `fs:read` (`IPC.FS_READ`), exposed to the renderer as `window.damon.fs.list(projectPath, rel)` and `window.damon.fs.read(projectPath, rel)`. Errors come back as `{ ok: false, code, error }`. Handlers destructure the payload through `safeArgs`, so a null or non-object payload fails with a normal error instead of throwing in the main process.
- **Binary reads:** `readBinary(projectPath, rel, opts)` in `fs-guard.js`, exposed as `fs:readBinary` (`IPC.FS_READ_BINARY`) and `window.damon.fs.readBinary(projectPath, rel)`. It resolves the path with `resolveInProject`, so traversal, deny-list and symlink checks are the same as for `fs:read`. It returns the whole file as base64: `{ ok: true, rel, size, mtimeMs, mime, ext, base64 }`.
  - Extension whitelist (`BINARY_MIME`): `pdf`, `png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`. Other extensions fail with `BAD_TYPE`.
  - Unlike `fs:read`, it never truncates. Files over `LIMITS.MAX_BINARY_BYTES` (20 MB) fail with `TOO_LARGE`. Directories fail with `NOT_FILE`.
- **Shared viewer:** `src/renderer/components/FileViewer.jsx` renders markdown (via `react-markdown`) or code with line numbers. It shows error, binary, and truncated banners, and supports RTL.

**Tests:** `test/fs-guard.test.js` (13 tests, Node's built-in runner, run with `npm test`) covers:
- path resolution, traversal and absolute-path rejection, `..`-prefixed names;
- NUL, length, and bad root checks; the deny-list (including trailing-dot names);
- `isKnownRoot`, `mustExist: false`, and listing (denied entries hidden, folders first);
- read limits: binary detection, truncation at 512 KB, `NOT_FILE`;
- list truncation at 500 entries;
- symlink/junction escapes (`OUTSIDE`) and links to denied targets (`DENIED`), which skip if the OS cannot create the link;
- Windows only: ADS and reserved device names.

**Status:**
- Symlink/junction containment, read truncation, and list truncation are **covered by the tests above**. Tests run on Windows and POSIX; the link tests are skipped if a link cannot be created.
- `FileViewer.jsx` is used by `FileManager.jsx` (`src/renderer/components/FileManager.jsx`), a project file browser opened from the "Files" button in `ChatSidebar` (`onFiles` / `filesActive`). The tree loads lazily: one `fs:list` per folder, on first expand (root on mount); the refresh button reloads the open folders. Selecting a file renders it with `FileViewer`. It also has editing UI (create, rename, move, delete), which calls `fs:mutate`.
- **Write operations (File Manager CRUD, idea_1):** `createFolder`, `createFile`, `renameEntry`, `moveEntry`, `deleteEntry` in `fs-guard.js`, with `resolveEntry` and `assertValidName`. Exposed as `fs:mutate` (`IPC.FS_MUTATE`, `window.damon.fs.mutate`) with payload `{ projectPath, action: createFolder|createFile|rename|move|delete, rel, name?, destRel? }`. The `fs:mutate` handler in `index.js` shows a native confirm before rename, move and delete.
  - No overwrites: create, rename and move fail if the target exists. `createFile` takes an optional `content`.
  - `write` action (`writeFile(projectPath, rel, content, expectedMtimeMs, opts)` in `fs-guard.js`): overwrites an existing file only and never creates one. It writes a temp file and renames it over the target (atomic), keeps the BOM and line endings, and throws `CONFLICT` if the file changed since `expectedMtimeMs`. Other errors: `TOO_LARGE`, `BINARY`, `NOT_FILE`, `DENIED`, `OUTSIDE`. The native confirm cannot be skipped from the renderer.
  - Delete goes to the OS trash (`shell.trashItem`, passed in as `opts.trash`), never a permanent unlink.
  - Protected paths: the project root and deny-listed entries (`.git`, `.env*`, etc.) cannot be created, renamed, moved, deleted or written.
  - Names are checked by `assertValidName` with the same Windows rules as read paths.
  - Known gaps: move takes a typed destination path, not drag-and-drop. The File Manager UI still creates empty files.
  - Tests in `test/fs-guard-write.test.js`.
- **Decisions (deliberate deviations from the plan):**
  - No `kind: 'folder'` cabinet doc. The operations live in `fs-guard.js` because a cabinet doc would duplicate the filesystem.
  - The tree stays in the existing Files view, not a fourth drawer.
- `App.jsx` holds `filesOpen`. It is mutually exclusive with the CLAUDE.md editor, the SEO view and the cabinet panel (opening one closes the others; opening Files or SEO from the editor goes through the unsaved-changes guard). The component is keyed by session id.
- The demo API stub in `App.jsx` returns a small fake tree (`src/`, `README.md`, `package.json`) and sample file content for `fs.list` / `fs.read`.

**Status of `readBinary` (Document Manager, idea_4, steps 1–2):**
- Implemented in `fs-guard.js`, `constants.js` (`FS_READ_BINARY`), `index.js` and `preload.js`.
- Covered by a test in `test/fs-guard.test.js` (whitelist, base64 round-trip, `NOT_FILE`, deny-list, `OUTSIDE`, `TOO_LARGE`). The demo stub in `App.jsx` has `fs.readBinary` (tiny PNG/SVG).
- Consumer: the attachment preview in `CabinetPanel.jsx` (images and PDF).

---

**Related:** [claude-md-editor](claude-md-editor.md) · [cabinet](../cabinet/cabinet.md)
