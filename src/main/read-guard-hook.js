#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook for the Read tool (standalone: copied to the temp dir and run with plain `node`).
 * Enforces the TOKEN_HYGIENE "HARD CAP" rule technically: a Read of a large text file without `limit` is refused,
 * and the agent is told to Grep first or read a slice. Exit 2 = block (stderr goes back to the agent); anything
 * else lets the Read through, so every failure here (no stdin, bad JSON, missing file) fails OPEN.
 *
 * Env: DAMON_READ_GUARD_KB = size limit in KB (default 64, ~16k tokens).
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_KB = 64;
// Read renders these itself (images, PDFs by page, notebooks by cell); byte size says nothing about their token cost.
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.pdf', '.ipynb']);

/** Pure decision: returns the refusal message, or null to allow. `size` is the file size in bytes. */
function verdict(input, size, limitKb = DEFAULT_KB) {
  const ti = (input && input.tool_input) || {};
  if (!input || input.tool_name !== 'Read' || typeof ti.file_path !== 'string') return null;
  if (ti.limit != null) return null; // a bounded read is exactly what we want
  if (SKIP_EXT.has(path.extname(ti.file_path).toLowerCase())) return null;
  if (!(size > limitKb * 1024)) return null;
  return `Read blocked to save tokens: ${path.basename(ti.file_path)} is ${Math.round(size / 1024)} KB (limit ${limitKb} KB for a full read). ` +
    'Grep for the section you need, then Read it with offset + limit (a few hundred lines).';
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(raw);
      const kb = Number(process.env.DAMON_READ_GUARD_KB);
      const msg = verdict(input, fs.statSync(input.tool_input.file_path).size, kb > 0 ? kb : DEFAULT_KB);
      if (msg) { process.stderr.write(msg); process.exit(2); }
    } catch { /* fail open */ }
    process.exit(0);
  });
}

if (require.main === module) main();
module.exports = { verdict, DEFAULT_KB };
