// Sandboxed filesystem access for IPC handlers: every renderer-supplied path is
// resolved against a project root and must stay inside it (symlinks included).
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const LIMITS = {
  MAX_READ_BYTES: 512 * 1024,   // bigger files are returned truncated
  MAX_BINARY_BYTES: 20 * 1024 * 1024, // readBinary refuses bigger files (never truncates)
  MAX_LIST_ENTRIES: 500,        // bigger directories are returned truncated
  BINARY_SNIFF_BYTES: 8192,
  MAX_REL_LENGTH: 1024,
  MAX_FILES: 5000,              // listFiles stops here (truncated: true)
  MAX_FILES_DEPTH: 12,
};

// Folders listFiles never descends into (dependencies / build output).
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.cache', '.turbo', '.venv', '__pycache__', '.idea', '.vscode']);

// Path segments / file names that are never listed, read or written through the guard.
const DENY_SEGMENTS = new Set(['.git', '.ssh', '.aws', '.gnupg']);
const DENY_NAME_PATTERNS = [
  /^\.env($|\.)/i,            // .env, .env.local, .env.production …
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^credentials(\.json)?$/i,
  /^secrets?\.(json|ya?ml|toml)$/i,
];

// Extension whitelist for readBinary (lowercase, no dot).
const BINARY_MIME = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

class FsGuardError extends Error {
  constructor(code, message) { super(message); this.name = 'FsGuardError'; this.code = code; }
}

// Windows silently strips trailing dots/spaces (".git." === ".git"), so normalise before matching.
const isDeniedName = (name) => {
  const n = name.replace(/[. ]+$/, '');
  return DENY_SEGMENTS.has(n.toLowerCase()) || DENY_NAME_PATTERNS.some((re) => re.test(n) || re.test(name));
};

// Reserved DOS device names (CON, NUL, COM1 …), with or without extension.
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
const isWinReservedName = (seg) => WIN_RESERVED.test(seg.replace(/[. ]+$/, '').split('.')[0].replace(/ +$/, ''));

const isInside = (root, target) => {
  const r = path.relative(root, target);
  if (r === '') return true;
  if (path.isAbsolute(r)) return false; // different drive
  return r !== '..' && !r.startsWith('..' + path.sep);
};

const realRoot = (projectPath) => {
  if (!projectPath || typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) {
    throw new FsGuardError('BAD_ROOT', 'No project.');
  }
  try {
    const real = fs.realpathSync.native(projectPath);
    if (!fs.statSync(real).isDirectory()) throw new Error('not a directory');
    return real;
  } catch { throw new FsGuardError('BAD_ROOT', 'Project folder is not accessible.'); }
};

/**
 * Resolve `rel` (project-relative) to an absolute path guaranteed to be inside the project.
 * opts.mustExist (default true): when false, a missing target is allowed (its parent must exist & be inside).
 * opts.allowDenied: skip the deny-list (never set it for renderer-driven reads of arbitrary paths).
 * opts.isKnownRoot: optional (realRootPath) => boolean, e.g. "is this a registered session folder".
 * Returns { root, abs, rel (posix-style), exists }.
 */
function resolveInProject(projectPath, rel = '', opts = {}) {
  const { mustExist = true, allowDenied = false, isKnownRoot } = opts;
  const root = realRoot(projectPath);
  if (isKnownRoot && !isKnownRoot(root, projectPath)) throw new FsGuardError('UNKNOWN_ROOT', 'Unknown project.');

  if (rel == null) rel = '';
  if (typeof rel !== 'string' || rel.length > LIMITS.MAX_REL_LENGTH || rel.includes('\0')) {
    throw new FsGuardError('BAD_PATH', 'Invalid path.');
  }
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new FsGuardError('OUTSIDE', 'Path must be relative to the project.');

  if (process.platform === 'win32') {
    // Alternate data streams (file:stream) and reserved device names are never legitimate project paths.
    for (const seg of rel.split(/[\/]+/).filter(Boolean)) {
      if (seg.includes(':')) throw new FsGuardError('BAD_PATH', 'Invalid path.');
      if (isWinReservedName(seg)) throw new FsGuardError('BAD_PATH', 'Reserved name.');
    }
  }

  const abs = path.resolve(root, rel);
  if (!isInside(root, abs)) throw new FsGuardError('OUTSIDE', 'Path is outside the project.');

  const relParts = path.relative(root, abs).split(path.sep).filter(Boolean);
  if (!allowDenied && relParts.some(isDeniedName)) throw new FsGuardError('DENIED', 'Access to this file is not allowed.');

  // Symlink / junction containment: check the real location of the target (or its nearest existing parent).
  let exists = true;
  let real;
  try { real = fs.realpathSync.native(abs); } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw new FsGuardError('IO', err.message);
    exists = false;
    if (mustExist) throw new FsGuardError('NOT_FOUND', 'File not found.');
    try { real = path.join(fs.realpathSync.native(path.dirname(abs)), path.basename(abs)); } catch {
      throw new FsGuardError('NOT_FOUND', 'Parent folder not found.');
    }
  }
  if (!isInside(root, real)) throw new FsGuardError('OUTSIDE', 'Path resolves outside the project.');
  if (!allowDenied && path.relative(root, real).split(path.sep).filter(Boolean).some(isDeniedName)) {
    throw new FsGuardError('DENIED', 'Access to this file is not allowed.');
  }
  // `abs` is the REAL location (symlinks resolved) so callers open exactly what was validated.
  return { root, abs: real, rel: relParts.join('/'), exists };
}

/** List a directory (denied entries hidden, capped at MAX_LIST_ENTRIES, folders first). */
function listDir(projectPath, rel = '', opts = {}) {
  const r = resolveInProject(projectPath, rel, opts);
  if (!fs.statSync(r.abs).isDirectory()) throw new FsGuardError('NOT_DIR', 'Not a folder.');
  const dirents = fs.readdirSync(r.abs, { withFileTypes: true }).filter((d) => !isDeniedName(d.name));
  const total = dirents.length;
  const entries = dirents.map((d) => {
    const type = d.isSymbolicLink() ? 'symlink' : d.isDirectory() ? 'dir' : 'file';
    return { name: d.name, type };
  }).sort((a, b) => (a.type === 'dir') === (b.type === 'dir') ? a.name.localeCompare(b.name) : (a.type === 'dir' ? -1 : 1));
  const truncated = entries.length > LIMITS.MAX_LIST_ENTRIES;
  const shown = truncated ? entries.slice(0, LIMITS.MAX_LIST_ENTRIES) : entries;
  for (const e of shown) {
    if (e.type !== 'file') continue;
    try { e.size = fs.statSync(path.join(r.abs, e.name)).size; } catch { /* vanished */ }
  }
  return { rel: r.rel, entries: shown, total, truncated };
}

/**
 * Flat, recursive list of project files (project-relative, '/'-separated) for the chat "@" picker.
 * Denied names, dependency/build folders and symlinks are skipped; capped at MAX_FILES.
 */
function listFiles(projectPath, opts = {}) {
  const r = resolveInProject(projectPath, '', opts);
  const files = [];
  let truncated = false;
  const queue = [{ abs: r.abs, rel: '', depth: 0 }];
  while (queue.length && !truncated) {
    const { abs, rel, depth } = queue.shift();
    let dirents;
    try { dirents = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (isDeniedName(d.name) || d.isSymbolicLink()) continue;
      const childRel = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name) && depth < LIMITS.MAX_FILES_DEPTH) queue.push({ abs: path.join(abs, d.name), rel: childRel, depth: depth + 1 });
      } else if (d.isFile()) {
        if (files.length >= LIMITS.MAX_FILES) { truncated = true; break; }
        files.push(childRel);
      }
    }
  }
  return { files, truncated };
}

/** Read a text file with size and binary limits. Never throws for binary/oversized files. */
function readFile(projectPath, rel, opts = {}) {
  const r = resolveInProject(projectPath, rel, opts);
  const st = fs.statSync(r.abs);
  if (!st.isFile()) throw new FsGuardError('NOT_FILE', 'Not a file.');
  const fd = fs.openSync(r.abs, 'r');
  try {
    const want = Math.min(st.size, LIMITS.MAX_READ_BYTES);
    const buf = Buffer.alloc(want);
    const n = fs.readSync(fd, buf, 0, want, 0);
    const slice = buf.subarray(0, n);
    const binary = slice.subarray(0, LIMITS.BINARY_SNIFF_BYTES).includes(0);
    const base = { rel: r.rel, size: st.size, mtimeMs: st.mtimeMs };
    if (binary) return { ...base, binary: true, truncated: false, content: '' };
    const truncated = st.size > n;
    let content = slice.toString('utf8').replace(/^﻿/, '');
    if (truncated) content = content.replace(/�$/, ''); // cut mid-character
    return { ...base, binary: false, truncated, content };
  } finally { fs.closeSync(fd); }
}

/**
 * Read a whitelisted binary file (pdf/images) whole, as base64. Unlike readFile it never returns a
 * partial file: oversized files are refused (TOO_LARGE), other extensions are refused (BAD_TYPE).
 */
function readBinary(projectPath, rel, opts = {}) {
  const r = resolveInProject(projectPath, rel, opts);
  const ext = path.extname(r.abs).slice(1).toLowerCase();
  const mime = BINARY_MIME[ext];
  if (!mime) throw new FsGuardError('BAD_TYPE', 'File type is not supported.');
  const st = fs.statSync(r.abs);
  if (!st.isFile()) throw new FsGuardError('NOT_FILE', 'Not a file.');
  if (st.size > LIMITS.MAX_BINARY_BYTES) throw new FsGuardError('TOO_LARGE', 'File is too large to preview.');
  const buf = fs.readFileSync(r.abs);
  if (buf.length > LIMITS.MAX_BINARY_BYTES) throw new FsGuardError('TOO_LARGE', 'File is too large to preview.'); // grew after stat
  return { rel: r.rel, size: buf.length, mtimeMs: st.mtimeMs, mime, ext, base64: buf.toString('base64') };
}

/* ── write operations (File Manager) ───────────────────────────────────────
 * All of them resolve through resolveInProject, never overwrite an existing entry (EXISTS), never touch
 * the project root, and operate on a symlink itself (never on its target). */

const MAX_NAME_LENGTH = 255;
const MAX_NEW_FILE_BYTES = 1024 * 1024;

/** A single new file/folder name (no separators, no traversal, Windows-safe, not deny-listed). */
function assertValidName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > MAX_NAME_LENGTH || name.includes('\0')) {
    throw new FsGuardError('BAD_NAME', 'Invalid name.');
  }
  if (/[\\/]/.test(name) || name === '.' || name === '..') throw new FsGuardError('BAD_NAME', 'Name must not contain a path.');
  if (/[<>:"|?*\x00-\x1f]/.test(name)) throw new FsGuardError('BAD_NAME', 'Name contains forbidden characters.');
  if (/[. ]$/.test(name)) throw new FsGuardError('BAD_NAME', 'Name must not end with a dot or space.');
  if (isWinReservedName(name)) throw new FsGuardError('BAD_NAME', 'Reserved name.');
  if (isDeniedName(name)) throw new FsGuardError('DENIED', 'Access to this file is not allowed.');
}

const splitRel = (rel) => {
  const parts = String(rel == null ? '' : rel).split(/[\\/]+/).filter(Boolean);
  return { parent: parts.slice(0, -1).join('/'), base: parts[parts.length - 1] || '' };
};

/** Resolve an existing entry WITHOUT following it if it is a symlink. Returns { root, parentAbs, abs, rel, name, isDir, isLink }. */
function resolveEntry(projectPath, rel, opts = {}) {
  const { parent, base } = splitRel(rel);
  if (!base) throw new FsGuardError('BAD_PATH', 'The project folder itself cannot be changed.');
  const p = resolveInProject(projectPath, parent, opts);
  assertNameAllowed(base);
  const abs = path.join(p.abs, base);
  let st;
  try { st = fs.lstatSync(abs); } catch { throw new FsGuardError('NOT_FOUND', 'File not found.'); }
  return { root: p.root, parentAbs: p.abs, abs, rel: p.rel ? `${p.rel}/${base}` : base, name: base, isDir: st.isDirectory(), isLink: st.isSymbolicLink() };
}
// Existing names only need the deny/ADS checks (resolveInProject already did them for the parent chain).
function assertNameAllowed(name) {
  if (isDeniedName(name)) throw new FsGuardError('DENIED', 'Access to this file is not allowed.');
  if (process.platform === 'win32' && (name.includes(':') || isWinReservedName(name))) throw new FsGuardError('BAD_PATH', 'Invalid path.');
}

const existsNoFollow = (abs) => { try { fs.lstatSync(abs); return true; } catch { return false; } };

function createFolder(projectPath, parentRel, name, opts = {}) {
  assertValidName(name);
  const p = resolveInProject(projectPath, parentRel, opts);
  if (!fs.statSync(p.abs).isDirectory()) throw new FsGuardError('NOT_DIR', 'Not a folder.');
  const abs = path.join(p.abs, name);
  if (existsNoFollow(abs)) throw new FsGuardError('EXISTS', 'An entry with this name already exists.');
  fs.mkdirSync(abs);
  return { rel: p.rel ? `${p.rel}/${name}` : name, type: 'dir' };
}

function createFile(projectPath, parentRel, name, content = '', opts = {}) {
  assertValidName(name);
  if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_NEW_FILE_BYTES) throw new FsGuardError('TOO_LARGE', 'Content is too large.');
  const p = resolveInProject(projectPath, parentRel, opts);
  if (!fs.statSync(p.abs).isDirectory()) throw new FsGuardError('NOT_DIR', 'Not a folder.');
  const abs = path.join(p.abs, name);
  try { fs.writeFileSync(abs, content, { flag: 'wx' }); } catch (err) {
    if (err.code === 'EEXIST') throw new FsGuardError('EXISTS', 'An entry with this name already exists.');
    throw new FsGuardError('IO', err.message);
  }
  return { rel: p.rel ? `${p.rel}/${name}` : name, type: 'file' };
}

function renameEntry(projectPath, rel, newName, opts = {}) {
  assertValidName(newName);
  const e = resolveEntry(projectPath, rel, opts);
  const dest = path.join(e.parentAbs, newName);
  const sameName = e.name.toLowerCase() === newName.toLowerCase();
  if (e.name === newName) throw new FsGuardError('EXISTS', 'The name is unchanged.');
  if (existsNoFollow(dest) && !sameName) throw new FsGuardError('EXISTS', 'An entry with this name already exists.');
  fs.renameSync(e.abs, dest); // case-only renames are allowed on case-insensitive filesystems
  const { parent } = splitRel(e.rel);
  return { rel: parent ? `${parent}/${newName}` : newName, from: e.rel };
}

function moveEntry(projectPath, rel, destDirRel, opts = {}) {
  const e = resolveEntry(projectPath, rel, opts);
  const d = resolveInProject(projectPath, destDirRel, opts);
  if (!fs.statSync(d.abs).isDirectory()) throw new FsGuardError('NOT_DIR', 'Destination is not a folder.');
  if (e.isDir && !e.isLink && isInside(e.abs, d.abs)) throw new FsGuardError('BAD_PATH', 'A folder cannot be moved into itself.');
  const dest = path.join(d.abs, e.name);
  if (existsNoFollow(dest)) throw new FsGuardError('EXISTS', 'An entry with this name already exists in the destination.');
  try { fs.renameSync(e.abs, dest); } catch (err) { throw new FsGuardError('IO', err.message); }
  return { rel: d.rel ? `${d.rel}/${e.name}` : e.name, from: e.rel };
}

/** Delete a file/folder (a symlink is only unlinked). opts.trash(abs) (async, e.g. Electron's shell.trashItem) is preferred over permanent removal. */
async function deleteEntry(projectPath, rel, opts = {}) {
  const e = resolveEntry(projectPath, rel, opts);
  if (e.isLink) fs.rmSync(e.abs, { force: true });
  else if (typeof opts.trash === 'function') await opts.trash(e.abs);
  else fs.rmSync(e.abs, { recursive: true, force: true });
  return { rel: e.rel, type: e.isDir ? 'dir' : 'file' };
}

/**
 * Overwrite an EXISTING text file (inline editing). Refuses when the file changed on disk since it was read
 * (expectedMtimeMs mismatch -> CONFLICT), is binary, or is larger than the read cap (it would have been shown
 * truncated). Original BOM and dominant line ending are restored; written atomically via a temp file.
 */
function writeFile(projectPath, rel, content, expectedMtimeMs, opts = {}) {
  if (typeof content !== 'string' || Buffer.byteLength(content) > LIMITS.MAX_READ_BYTES) throw new FsGuardError('TOO_LARGE', 'Content is too large.');
  const r = resolveInProject(projectPath, rel, opts);
  const st = fs.statSync(r.abs);
  if (!st.isFile()) throw new FsGuardError('NOT_FILE', 'Not a file.');
  if (st.size > LIMITS.MAX_READ_BYTES) throw new FsGuardError('TOO_LARGE', 'File is too large to edit.');
  if (typeof expectedMtimeMs === 'number' && Math.abs(st.mtimeMs - expectedMtimeMs) > 1) throw new FsGuardError('CONFLICT', 'The file changed on disk since it was opened.');
  const raw = fs.readFileSync(r.abs);
  if (raw.subarray(0, LIMITS.BINARY_SNIFF_BYTES).includes(0)) throw new FsGuardError('BINARY', 'Binary files cannot be edited.');
  const text = raw.toString('utf8');
  const bom = text.startsWith('﻿');
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/\n/g) || []).length - crlf;
  let out = content.replace(/\r\n/g, '\n');
  if (crlf > lf) out = out.replace(/\n/g, '\r\n');
  if (bom) out = `﻿${out}`;
  const tmp = `${r.abs}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, out, { flag: 'wx' });
    fs.renameSync(tmp, r.abs);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw new FsGuardError('IO', err.message);
  }
  return { rel: r.rel, size: Buffer.byteLength(out), mtimeMs: fs.statSync(r.abs).mtimeMs };
}

/**
 * Import an external file (absolute path on disk, e.g. from a native "Upload" dialog or a
 * drag-and-drop drop) into parentRel inside the project. Never overwrites an existing entry.
 * The source is read as-is (no size/type cap — unlike createFile, which caps freshly-typed content).
 */
function importFile(projectPath, parentRel, sourceAbs, destName, opts = {}) {
  if (typeof sourceAbs !== 'string' || !sourceAbs) throw new FsGuardError('BAD_PATH', 'Invalid source file.');
  const name = destName && typeof destName === 'string' ? destName : path.basename(sourceAbs);
  assertValidName(name);
  let st;
  try { st = fs.statSync(sourceAbs); } catch { throw new FsGuardError('NOT_FOUND', 'Source file not found.'); }
  if (!st.isFile()) throw new FsGuardError('NOT_FILE', 'Not a file.');
  const p = resolveInProject(projectPath, parentRel, opts);
  if (!fs.statSync(p.abs).isDirectory()) throw new FsGuardError('NOT_DIR', 'Not a folder.');
  const abs = path.join(p.abs, name);
  if (existsNoFollow(abs)) throw new FsGuardError('EXISTS', 'An entry with this name already exists.');
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.copyFileSync(sourceAbs, tmp, fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    if (err.code === 'EEXIST') throw new FsGuardError('EXISTS', 'An entry with this name already exists.');
    throw new FsGuardError('IO', err.message);
  }
  return { rel: p.rel ? `${p.rel}/${name}` : name, type: 'file', size: st.size };
}

/** Zip a single file or folder (rel, existing) into a new "<name>.zip" sibling. Never overwrites. */
function zipEntry(projectPath, rel, opts = {}) {
  const e = resolveEntry(projectPath, rel, opts);
  if (e.isLink) throw new FsGuardError('BAD_PATH', 'A symlink cannot be zipped.');
  const zipName = `${e.name}.zip`;
  const destAbs = path.join(e.parentAbs, zipName);
  if (existsNoFollow(destAbs)) throw new FsGuardError('EXISTS', 'An entry with this name already exists.');
  const zip = new AdmZip();
  if (e.isDir) zip.addLocalFolder(e.abs);
  else zip.addLocalFile(e.abs);
  const tmp = `${destAbs}.${process.pid}.${Date.now()}.tmp`;
  try {
    zip.writeZip(tmp);
    fs.renameSync(tmp, destAbs);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw new FsGuardError('IO', err.message);
  }
  const { parent } = splitRel(e.rel);
  return { rel: parent ? `${parent}/${zipName}` : zipName, type: 'file' };
}

/**
 * Extract a .zip (rel, existing) into a new sibling folder named after the archive (no overwrite of
 * that folder). Each entry is validated against zip-slip (traversal) and the deny-list before being
 * written; a malicious archive throws without having written anything outside the destination folder.
 */
function unzipEntry(projectPath, rel, opts = {}) {
  const e = resolveEntry(projectPath, rel, opts);
  if (e.isDir || e.isLink || !/\.zip$/i.test(e.name)) throw new FsGuardError('BAD_TYPE', 'Not a zip file.');
  const destName = e.name.replace(/\.zip$/i, '') || 'extracted';
  assertValidName(destName);
  const destAbs = path.join(e.parentAbs, destName);
  if (existsNoFollow(destAbs)) throw new FsGuardError('EXISTS', 'An entry with this name already exists.');

  let zip;
  try { zip = new AdmZip(e.abs); } catch { throw new FsGuardError('IO', 'Could not read the zip file.'); }
  const entries = zip.getEntries();
  // Validate every entry path before writing anything.
  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (!entryName || entryName.startsWith('/') || /^[a-zA-Z]:/.test(entryName)) throw new FsGuardError('BAD_PATH', 'Zip contains an unsafe path.');
    const segs = entryName.split('/').filter(Boolean);
    if (segs.some((s) => s === '..' || isDeniedName(s))) throw new FsGuardError('BAD_PATH', 'Zip contains an unsafe or denied path.');
    if (process.platform === 'win32' && segs.some((s) => s.includes(':') || isWinReservedName(s))) throw new FsGuardError('BAD_PATH', 'Zip contains an unsafe path.');
    const target = path.resolve(destAbs, entryName);
    if (!isInside(destAbs, target)) throw new FsGuardError('BAD_PATH', 'Zip entry resolves outside the destination folder.');
  }
  fs.mkdirSync(destAbs);
  try {
    zip.extractAllTo(destAbs, false);
  } catch (err) {
    try { fs.rmSync(destAbs, { recursive: true, force: true }); } catch { /* ignore */ }
    throw new FsGuardError('IO', err.message);
  }
  const { parent } = splitRel(e.rel);
  return { rel: parent ? `${parent}/${destName}` : destName, type: 'dir' };
}

module.exports = { writeFile, createFolder, createFile, renameEntry, moveEntry, deleteEntry, resolveEntry, assertValidName, resolveInProject, listDir, listFiles, readFile, readBinary, importFile, zipEntry, unzipEntry, BINARY_MIME, isDeniedName, isInside, isWinReservedName, FsGuardError, LIMITS };
