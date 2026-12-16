/**
 * Shell file watch: finds files an agent changed WITHOUT a file-edit tool (Bash/PowerShell: sed, redirects,
 * generators, git checkout, formatters...). At turn start it snapshots `git status` plus the content of every
 * dirty file; after each shell command (and at turn end) `scan()` reports each file whose content moved since the
 * snapshot, with a real diff, and moves the snapshot forward so a file is reported once per change.
 * Edits made by Edit/Write are reported by file-change.js; `touch(rel)` moves their snapshot forward so a later
 * scan does not report them twice. Git is required (no repo -> scan() returns []). All git calls are async so the
 * Electron main process never blocks on a big repo.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { isDeniedName } = require('./fs-guard');
const { MAX_DIFF_CHARS } = require('./file-change');

const MAX_FILE_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const MAX_REPORTED = 200; // per scan; a generator writing thousands of files must not flood the sidebar
const MAX_DIFFED = 40;    // per scan; the rest are listed without a diff

const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const WRITE_LIKE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'];

function git(cwd, args, maxBuffer = MAX_FILE_BYTES) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer, timeout: 5000, windowsHide: true, encoding: 'buffer' }, (error, stdout) => {
      resolve({ status: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: stdout || Buffer.alloc(0), error: error && typeof error.code !== 'number' ? error : null });
    });
  });
}

const denied = (rel) => rel.split('/').some(isDeniedName);

/** Signature of the working file: null = missing, undefined = unreadable / not a file. */
function sigOf(cwd, rel) {
  try {
    const st = fs.statSync(path.join(cwd, rel));
    return st.isFile() ? `${st.size}:${st.mtimeMs}` : undefined;
  } catch (err) {
    return err.code === 'ENOENT' || err.code === 'ENOTDIR' ? null : undefined;
  }
}

function readFile(cwd, rel) {
  if (denied(rel)) return undefined;
  try {
    const abs = path.join(cwd, rel);
    const st = fs.statSync(abs);
    if (st.isFile() && st.size <= MAX_FILE_BYTES) return fs.readFileSync(abs);
    return undefined;
  } catch (err) {
    return err.code === 'ENOENT' ? null : undefined;
  }
}

async function diffBuffers(cwd, before, after) {
  if (before?.includes(0) || after?.includes(0)) return null;
  const oldText = (before?.toString('utf8') || '').replace(/\r\n/g, '\n');
  const newText = (after?.toString('utf8') || '').replace(/\r\n/g, '\n');
  if (oldText === newText) return { additions: 0, deletions: 0, diff: '', truncated: false, same: true };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-shell-diff-'));
  const oldFile = path.join(dir, 'before');
  const newFile = path.join(dir, 'after');
  try {
    fs.writeFileSync(oldFile, oldText, { mode: 0o600 });
    fs.writeFileSync(newFile, newText, { mode: 0o600 });
    const r = await git(cwd, ['-c', 'core.safecrlf=false', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '--', oldFile, newFile], MAX_FILE_BYTES * 4);
    if (r.status !== 1) return null;
    const raw = r.stdout.toString('utf8');
    const start = raw.indexOf('\n@@ ');
    if (start < 0) return null;
    const diff = raw.slice(start + 1).replace(/\n$/, '');
    let additions = 0;
    let deletions = 0;
    for (const line of diff.split('\n')) {
      if (line.startsWith('+')) additions++;
      else if (line.startsWith('-')) deletions++;
    }
    return { additions, deletions, diff: diff.slice(0, MAX_DIFF_CHARS), truncated: diff.length > MAX_DIFF_CHARS };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup */ }
  }
}

async function dirtyFiles(cwd, prefix) {
  const r = await git(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], MAX_SNAPSHOT_BYTES);
  if (r.status !== 0) return null;
  const out = [];
  for (const entry of r.stdout.toString('utf8').split('\0').filter(Boolean)) {
    const full = entry.slice(3);
    if (full.startsWith(prefix) && !full.endsWith('/')) out.push(full.slice(prefix.length));
  }
  return out;
}

/** Does this agent profile have any tool that can change files? (tools null = every tool) */
function canChangeFiles(profile) {
  const tools = profile && profile.tools;
  return tools == null || WRITE_LIKE_TOOLS.some((t) => tools.includes(t));
}

function createShellWatch(cwd) {
  const keyFor = (rel) => (process.platform === 'win32' ? rel.toLowerCase() : rel);
  const base = new Map(); // key -> { rel, sig, data (Buffer | null | undefined), fromHead }
  let prefix = '';
  let head = null;
  let enabled = false;
  let chain = Promise.resolve();

  const ready = (async () => {
    const p = await git(cwd, ['rev-parse', '--show-prefix']);
    if (p.status !== 0) return;
    prefix = p.stdout.toString('utf8').trim();
    const h = await git(cwd, ['rev-parse', '--verify', 'HEAD']);
    head = h.status === 0 ? h.stdout.toString('utf8').trim() : null;
    const dirty = await dirtyFiles(cwd, prefix);
    if (!dirty) return;
    let bytes = 0;
    for (const rel of dirty) {
      const data = bytes < MAX_SNAPSHOT_BYTES ? readFile(cwd, rel) : undefined;
      bytes += data?.length || 0;
      base.set(keyFor(rel), { rel, sig: sigOf(cwd, rel), data });
    }
    enabled = true;
  })().catch(() => { enabled = false; });

  async function beforeOf(rel, entry) {
    if (entry) return entry.data; // dirty at snapshot (or reported since)
    if (!head || denied(rel)) return undefined;
    const r = await git(cwd, ['cat-file', 'blob', `${head}:${prefix}${rel}`]);
    if (r.status === 0) return r.stdout;
    return null; // untracked at snapshot -> new file
  }

  async function doScan() {
    await ready;
    if (!enabled) return [];
    const dirty = await dirtyFiles(cwd, prefix);
    if (!dirty) return [];
    const candidates = new Map();
    for (const rel of dirty) candidates.set(keyFor(rel), rel);
    for (const [k, e] of base) if (!candidates.has(k)) candidates.set(k, e.rel); // dirty before, maybe reverted / deleted now
    const changed = [];
    for (const [k, rel] of candidates) {
      const entry = base.get(k);
      const sig = sigOf(cwd, rel);
      if (entry ? entry.sig === sig : false) continue;
      if (!entry && sig === undefined) continue;
      changed.push({ k, rel, entry, sig });
      if (changed.length >= MAX_REPORTED) break;
    }
    const out = [];
    for (const [i, { k, rel, entry, sig }] of changed.entries()) {
      const after = readFile(cwd, rel);
      const isDenied = denied(rel);
      let rec = { path: rel, denied: isDenied, additions: 0, deletions: 0, diff: '', truncated: false, diffUnavailable: true };
      let kind = sig === null ? 'delete' : 'modify';
      if (!isDenied) {
        const before = await beforeOf(rel, entry);
        if (before === null && sig !== null) kind = 'create';
        if (before === null && sig === null) { base.set(k, { rel, sig, data: null }); continue; } // created and removed again
        if (i < MAX_DIFFED && before !== undefined && after !== undefined) {
          const d = await diffBuffers(cwd, before, after);
          if (d && d.same) { base.set(k, { rel, sig, data: after }); continue; } // touched but identical (mtime only)
          if (d) rec = { ...rec, ...d, diffUnavailable: false };
        }
      }
      base.set(k, { rel, sig, data: after });
      out.push({ ...rec, kind });
    }
    return out;
  }

  return {
    ready,
    /** Report files changed since the last snapshot. Calls are serialized. */
    scan() {
      const run = chain.then(doScan, doScan);
      chain = run.catch(() => {});
      return run.catch(() => []);
    },
    /** Move the snapshot of `rel` forward (it was changed by a tracked Edit/Write tool). */
    touch(rel) {
      chain = chain.then(async () => {
        await ready;
        if (!enabled || !rel) return;
        base.set(keyFor(rel), { rel, sig: sigOf(cwd, rel), data: readFile(cwd, rel) });
      }).catch(() => {});
    },
  };
}

module.exports = { createShellWatch, canChangeFiles, SHELL_TOOLS };
