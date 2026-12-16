#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook for Bash / PowerShell (standalone: copied to the temp dir and run with plain `node`).
 * Attached ONLY to Founder-mode employees that own a file-edit tool (Edit/Write/MultiEdit), see claude-runtime.js
 * hygieneSettingsFile({ shellGuard: true }). It enforces the employee's TOOL DISCIPLINE rule (founder-prompts.js):
 *   - project text/source files are changed with Edit/Write (the user sees a change card; UTF-8/Persian text stays
 *     intact; the review diff is exact), never with sed -i / perl -pi / "> file" / tee / heredocs / Set-Content /
 *     inline python-node scripts that write files;
 *   - a project file is read with Read (offset/limit) or Grep, not dumped whole with cat / type / Get-Content / head.
 * Exit 2 = block (stderr goes back to the agent). Everything else, including any failure here, lets the command run
 * (fail OPEN), so a bug in this guard can never stop real work.
 *
 * Escape hatch (bulk generated output, a mechanical change across dozens of files, a binary): the agent adds the
 * comment  # damonix:allow-shell-write <reason>  to the command and it runs. The block message says so.
 */
const path = require('path');

const ALLOW_MARK = /damonix:allow-shell-write/i;
// Text/source files a person edits by hand. Build output, logs, media and archives are not in this list.
const SOURCE_EXT = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.json', '.jsonc', '.md', '.mdx', '.css', '.scss', '.sass',
  '.less', '.html', '.htm', '.vue', '.svelte', '.astro', '.py', '.go', '.rs', '.java', '.kt', '.kts', '.swift', '.php',
  '.rb', '.cs', '.c', '.h', '.cpp', '.hpp', '.dart', '.yml', '.yaml', '.toml', '.ini', '.xml', '.sql', '.prisma',
  '.graphql', '.gql', '.sh', '.ps1', '.psm1', '.bat', '.cmd', '.txt', '.csv', '.svg', '.env',
]);
// Targets that are never "project source": temp dirs, null devices, dependency and build folders.
const SCRATCH_RE = /^(?:\/dev\/|nul$|\$null$|\$(?:env:)?(?:tmp|temp|tmpdir)\b|%te?mp%)|(?:^|[\\/])(?:tmp|temp|node_modules|dist|build|out|\.next|\.nuxt|coverage|\.cache|\.turbo|target|__pycache__)[\\/]|[\\/]appdata[\\/]local[\\/]temp[\\/]/i;

const isAbsolute = (t) => /^(?:[\\/~]|[a-z]:)/i.test(t);

/**
 * Is this redirect/script target a hand-edited project file? ctx.scratchCwd: the command first cd's into a temp dir,
 * so RELATIVE targets are scratch files there. A target built on a shell variable ($S/x.mjs, "$W/a.json") is unknown
 * (agents keep their scratch dir in a variable) and is let through.
 */
function isProjectSource(target, ctx = {}) {
  const t = String(target || '').trim().replace(/^["'`]|["'`]$/g, '');
  if (!t || t === '-' || SCRATCH_RE.test(t) || /^\$(?!null$)/i.test(t) || /^~[\\/]/.test(t)) return false;
  if (ctx.scratchCwd && !isAbsolute(t)) return false;
  return SOURCE_EXT.has(path.extname(t).toLowerCase()) || /(^|[\\/])\.env(\.|$)/i.test(t);
}

// Shell redirection to a file: "> f", ">> f", "1> f" (not "2>", "&>", "2>&1", "->", "=>", ">=").
const REDIRECT_RE = /(?:^|[^0-9&>=\-<])(?:1)?>{1,2}(?!&|=)[ \t]*("[^"]+"|'[^']+'|[^\s|;&)<>]+)/g;
const TEE_RE = /\btee\b((?:[ \t]+-{1,2}[a-z-]+)*)[ \t]+("[^"]+"|'[^']+'|[^\s|;&)]+)/gi;
const INPLACE_RE = /\bsed\b[^|;&\n]*?[ \t](?:-[a-z]*i[a-z]*\b|--in-place)|\bperl\b[^|;&\n]*?[ \t]-[a-z]*[pn]?i[a-z]*\b/i;
const PS_WRITE_RE = /\b(?:Set-Content|Add-Content|Out-File)\b([^|;\n]*)/gi;
const DOTNET_WRITE_RE = /\[(?:System\.)?IO\.File\]::(?:Write|Append)All(?:Text|Lines|Bytes)\s*\(\s*("[^"]+"|'[^']+')/gi;
// Inline interpreter code that writes files (python - <<EOF, python -c, node -e, node - <<EOF, ...).
const INLINE_CODE_RE = /\b(?:python3?|py|node|deno|bun|ruby|perl)(?:\.exe)?\b[^\n|;&]*?(?:[ \t]-[ce]\b|[ \t]-[ \t]*<<|[ \t]<<-?[ \t]*['"]?\w+)/i;
const CODE_WRITES_RE = /\.write_text\s*\(|\.write_bytes\s*\(|\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?["'][wax]b?\+?["']|writeFileSync\s*\(|appendFileSync\s*\(|\bfs(?:\.promises)?\.(?:writeFile|appendFile)\s*\(|\bwriteFile\s*\(|File\.write\s*\(|shutil\.(?:copy|move)|os\.replace\s*\(/;
// Path-like tokens of a command: quoted strings and bare words with an extension (src/a.ts, "D:\x\y.md", 'src/**/*.tsx').
// Each kind is scanned on its own, so a path quoted INSIDE a quoted -e/-c argument is still found.
const TOKEN_RES = [/"[^"\n]{1,300}"/g, /'[^'\n]{1,300}'/g, /`[^`\n]{1,300}`/g, /[^\s"'`()=,;|&<>{}[\]]+\.[A-Za-z]{1,6}\b/g];
const tokens = (text) => TOKEN_RES.flatMap((re) => String(text).match(re) || []);
// A dump of one WHOLE file: "cat f", "type f", "Get-Content -Raw f", "nl f" (no pipe). A slice (head, sed -n 'a,bp',
// Get-Content -TotalCount/-Tail) is cheap enough and is let through.
const DUMP_RE = /^(?:cd[ \t]+[^;&|]+?[ \t]*(?:&&|;)[ \t]*)?(?:cat|type|gc|Get-Content|nl|more)(?=[ \t])((?:[ \t]+-{1,2}[A-Za-z]+(?:[ \t=]+[\w-]+)?)*)[ \t]+("[^"]+"|'[^']+'|[^\s|;&<>]+)[ \t]*$/i;
const SLICE_OPT_RE = /-(?:TotalCount|Tail|Head|First|Last)\b/i;

// The command starts by changing into a directory: "cd /tmp/shots && ...", "pushd $env:TEMP; ...".
const LEAD_CD_RE = /^\s*(?:cd|pushd|Set-Location|sl)[ \t]+(?:-[a-z]+[ \t]+)?("[^"]+"|'[^']+'|[^\s;&|]+)/i;

function shellWrites(cmd) {
  const cd = LEAD_CD_RE.exec(cmd);
  const dir = cd ? cd[1].replace(/^["']|["']$/g, '') : '';
  const ctx = { scratchCwd: !!dir && (SCRATCH_RE.test(`${dir}/`) || /^\$(?!null$)/.test(dir)) };
  const src = (t) => isProjectSource(t, ctx);
  if (INPLACE_RE.test(cmd) && tokens(cmd).some(src)) return 'an in-place sed/perl edit';
  for (const m of cmd.matchAll(REDIRECT_RE)) if (src(m[1])) return `a shell redirect into ${m[1]}`;
  for (const m of cmd.matchAll(TEE_RE)) if (src(m[2])) return `tee into ${m[2]}`;
  for (const m of cmd.matchAll(PS_WRITE_RE)) {
    const target = tokens(m[1]).find(src);
    if (target) return `a PowerShell write to ${target}`;
  }
  for (const m of cmd.matchAll(DOTNET_WRITE_RE)) if (src(m[1])) return `a .NET file write to ${m[1]}`;
  // Inline code that writes AND names a project source file (a script that only writes to a temp dir is fine).
  if (INLINE_CODE_RE.test(cmd) && CODE_WRITES_RE.test(cmd) && tokens(cmd).some(src)) return 'an inline script that writes project files';
  return null;
}

/** Pure decision: returns the refusal message, or null to allow. */
function verdict(input) {
  if (!input || (input.tool_name !== 'Bash' && input.tool_name !== 'PowerShell')) return null;
  const cmd = String((input.tool_input && input.tool_input.command) || '');
  if (!cmd.trim() || ALLOW_MARK.test(cmd)) return null;
  const write = shellWrites(cmd);
  if (write) {
    return `Blocked: ${write}. Change project files with Edit (or Write for a new file, MultiEdit for several edits in one file): ` +
      'the user sees the change, UTF-8/Persian text stays intact and the review diff is exact. Use the shell only to RUN things ' +
      '(tests, builds, git, package managers, project scripts). Only if this truly cannot be done with Edit/Write (generated ' +
      'output, a binary, the same mechanical change across many files) re-run it with the comment "# damonix:allow-shell-write <reason>".';
  }
  const dump = DUMP_RE.exec(cmd.trim());
  if (dump && !SLICE_OPT_RE.test(dump[1]) && isProjectSource(dump[2])) {
    return `Blocked: dumping ${dump[2]} through the shell. Read it with the Read tool (offset + limit for a part) or Grep for ` +
      'the lines you need; shell output is paid again on every later turn.';
  }
  return null;
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    try {
      const msg = verdict(JSON.parse(raw));
      if (msg) { process.stderr.write(msg); process.exit(2); }
    } catch { /* fail open */ }
    process.exit(0);
  });
}

if (require.main === module) main();
module.exports = { verdict, shellWrites, isProjectSource };
