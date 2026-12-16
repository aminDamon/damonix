/**
 * Diff hand-off for the mandatory review (token saving).
 *
 * The reviewer is read-only (Read/Grep/Glob, no shell), so without this it has to open every changed file and
 * guess what changed: measured 13-25 turns per review, each re-reading its whole context. Here the orchestrator
 * runs `git diff HEAD` for the files in coding's CHANGES list and puts the (size-capped) result in the review
 * message, so the reviewer starts from the actual change.
 *
 * Best effort only: no git, not a repository, a timeout or no usable path -> '' and the review works as before.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const REVIEW_DIFF_MAX_CHARS = 30000; // ~7.5k tokens
const REVIEW_DIFF_MAX_FILES = 20;
const REVIEW_DIFF_TIMEOUT_MS = 10000;

/** Relative file paths named in a CHANGES list ("- <path> — <what/why>"). Unsafe or non-path entries are dropped. */
function parseChangedPaths(changes) {
  const out = [];
  for (const line of String(changes || '').split(/\r?\n/)) {
    const m = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (!m) continue;
    let p = m[1].split(/\s+(?:—|–|-)\s+|\s*—\s*|:\s+/)[0].trim();
    p = p.replace(/^[`'"*]+|[`'"*:]+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
    p = p.replace(/\s+\((?:new|deleted|removed|renamed|moved)[^)]*\)$/i, '');
    if (!p || /\s/.test(p) || p.includes('\0')) continue;
    if (p.startsWith('-') || p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.split('/').includes('..')) continue;
    if (!out.includes(p)) out.push(p);
    if (out.length >= REVIEW_DIFF_MAX_FILES) break;
  }
  return out;
}

const runGit = (cwd, args) => new Promise((resolve) => {
  try {
    execFile('git', args, { cwd, timeout: REVIEW_DIFF_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout) => resolve(err ? null : String(stdout || '')));
  } catch { resolve(null); }
});

/**
 * Text block for the review message: the uncommitted diff (vs HEAD) of the files in `changes`, capped at `max`
 * characters, plus the listed files that have no diff (new/untracked). '' when nothing useful can be produced.
 * `git` is injectable for tests: (cwd, args) => Promise<string|null>.
 */
async function buildReviewDiff(projectPath, changes, { max = REVIEW_DIFF_MAX_CHARS, git = runGit } = {}) {
  if (!projectPath) return '';
  const root = path.resolve(projectPath);
  const files = parseChangedPaths(changes).filter((p) => {
    const abs = path.resolve(root, p);
    return abs.startsWith(root + path.sep);
  });
  if (!files.length) return '';
  const diff = await git(root, ['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', ...files]);
  if (diff == null) return '';
  const inDiff = (p) => diff.includes(` b/${p}\n`) || diff.includes(` b/${p}\r\n`) || diff.includes(` a/${p} `);
  const noDiff = files.filter((p) => !inDiff(p) && fs.existsSync(path.resolve(root, p)));
  if (!diff.trim() && !noDiff.length) return '';
  let body = diff.trim();
  let cutNote = '';
  if (body.length > max) {
    const cut = body.length - max;
    body = body.slice(0, max);
    body = body.slice(0, Math.max(body.lastIndexOf('\n'), 0));
    cutNote = `\n[... diff truncated: about ${cut} more characters not shown. Read the remaining changed parts of the listed files yourself (Grep, then Read with offset/limit) ...]`;
  }
  const parts = [];
  if (body) {
    parts.push(`DIFF of the listed files (git diff HEAD = uncommitted changes; it may also contain earlier uncommitted edits to the same files). Review from this diff and Read only the surrounding code you need; do not re-read whole files:\n\`\`\`diff\n${body}\n\`\`\`${cutNote}`);
  }
  if (noDiff.length) {
    parts.push(`No diff available for (new/untracked or unchanged vs HEAD) — Read these directly:\n${noDiff.map((p) => `- ${p}`).join('\n')}`);
  }
  return parts.join('\n\n');
}

module.exports = { parseChangedPaths, buildReviewDiff, REVIEW_DIFF_MAX_CHARS, REVIEW_DIFF_MAX_FILES };
