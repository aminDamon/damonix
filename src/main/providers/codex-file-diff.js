const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveInProject } = require('../fs-guard');
const { MAX_DIFF_CHARS } = require('../file-change');

const MAX_FILE_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

function git(cwd, args, maxBuffer = MAX_FILE_BYTES) {
  return spawnSync('git', args, { cwd, maxBuffer, timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

function readWorkingFile(cwd, rel) {
  try {
    const { abs } = resolveInProject(cwd, rel);
    const stat = fs.statSync(abs);
    if (stat.isFile() && stat.size <= MAX_FILE_BYTES) return fs.readFileSync(abs);
  } catch (err) {
    if (err.code === 'NOT_FOUND' || err.code === 'ENOENT') return null;
  }
  return undefined;
}

function diffBuffers(cwd, before, after) {
  if (before?.includes(0) || after?.includes(0)) return null;
  const oldText = (before?.toString('utf8') || '').replace(/\r\n/g, '\n');
  const newText = (after?.toString('utf8') || '').replace(/\r\n/g, '\n');
  if (oldText === newText) return { additions: 0, deletions: 0, diff: '', truncated: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-codex-diff-'));
  const oldFile = path.join(dir, 'before');
  const newFile = path.join(dir, 'after');
  try {
    fs.writeFileSync(oldFile, oldText, { mode: 0o600 });
    fs.writeFileSync(newFile, newText, { mode: 0o600 });
    const result = git(cwd, ['-c', 'core.safecrlf=false', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '--', oldFile, newFile], MAX_FILE_BYTES * 4);
    if (result.status !== 1 || result.error) return null;
    const raw = result.stdout.toString('utf8');
    const start = raw.indexOf('\n@@ ');
    if (start < 0) return null;
    const diff = raw.slice(start + 1).replace(/\n$/, '');
    let additions = 0;
    let deletions = 0;
    for (const line of diff.split('\n')) {
      if (line.startsWith('+')) additions++;
      if (line.startsWith('-')) deletions++;
    }
    return { additions, deletions, diff: diff.slice(0, MAX_DIFF_CHARS), truncated: diff.length > MAX_DIFF_CHARS };
  } finally {
    for (const file of [oldFile, newFile]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}

/** Freeze dirty files before this turn. For clean files, the starting commit supplies the original content. */
function captureCodexFileDiff(cwd) {
  const prefixResult = git(cwd, ['rev-parse', '--show-prefix']);
  const headResult = prefixResult.status === 0 ? git(cwd, ['rev-parse', '--verify', 'HEAD']) : null;
  const status = prefixResult.status === 0 ? git(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], MAX_SNAPSHOT_BYTES) : null;
  const prefix = prefixResult.status === 0 ? prefixResult.stdout.toString('utf8').trimEnd() : '';
  const head = headResult?.status === 0 ? headResult.stdout.toString('utf8').trim() : null;
  const baseline = new Map();
  let bytes = 0;
  const keyFor = (rel) => process.platform === 'win32' ? rel.toLowerCase() : rel;
  if (status?.status === 0) {
    for (const entry of status.stdout.toString('utf8').split('\0').filter(Boolean)) {
      const full = entry.slice(3);
      if (!full.startsWith(prefix)) continue;
      const rel = full.slice(prefix.length);
      const data = bytes < MAX_SNAPSHOT_BYTES ? readWorkingFile(cwd, rel) : undefined;
      bytes += data?.length || 0;
      baseline.set(keyFor(rel), data);
    }
  }
  return (rel, kind) => {
    const after = readWorkingFile(cwd, rel);
    if (after === undefined || (after === null && !['delete', 'reported'].includes(kind))) return null;
    const key = keyFor(rel);
    let before = baseline.get(key);
    if (!baseline.has(key)) {
      if (kind === 'create') before = null;
      else if (head && status?.status === 0) {
        const original = git(cwd, ['cat-file', 'blob', `${head}:${prefix}${rel}`]);
        if (original.status === 0) before = original.stdout;
        else if (kind === 'reported' && after && !original.error && git(cwd, ['check-ignore', '-q', '--', rel]).status === 1) before = null;
      }
    }
    baseline.set(key, after);
    const diff = before === undefined ? null : diffBuffers(cwd, before, after);
    return diff && { ...diff, kind: after === null ? 'delete' : before === null ? 'create' : 'modify' };
  };
}

module.exports = { captureCodexFileDiff };
