'use strict';
/**
 * Grep tool for the Anthropic API runtime. No ripgrep bundled (v1): plain Node regex walk over
 * fs-guard.listFiles()'s already-filtered file list (node_modules/.git/denied names already excluded).
 * Quality note: no .gitignore-awareness beyond fs-guard's fixed SKIP_DIRS - a deliberate v1 gap vs the
 * real Claude Code CLI's Grep (see docs/logic/architecture/mcp-config.md once this ships).
 */
const fs = require('fs');
const path = require('path');
const fsGuard = require('../fs-guard');

const MAX_MATCHES = 200;
const MAX_FILE_BYTES = 2 * 1024 * 1024; // skip huge files rather than read them whole

const TOOL_DEFS = [
  { name: 'Grep', description: 'Search project files for a regular expression. Returns matching lines as "path:line: text".', input_schema: { type: 'object', properties: { pattern: { type: 'string' }, glob: { type: 'string', description: 'Optional glob to restrict which files are searched, e.g. "*.js".' }, '-i': { type: 'boolean', description: 'Case-insensitive.' } }, required: ['pattern'] } },
];

function globSuffixTest(glob) {
  if (!glob) return () => true;
  const re = new RegExp('(^|/)' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
  return (rel) => re.test(rel);
}

function makeGrepTool(projectPath) {
  return {
    Grep(input) {
      let re;
      try { re = new RegExp(String(input.pattern || ''), input['-i'] ? 'i' : ''); } catch (e) { return { ok: false, text: `Invalid pattern: ${e.message}` }; }
      const keep = globSuffixTest(input.glob);
      const { files } = fsGuard.listFiles(projectPath);
      const out = [];
      for (const rel of files) {
        if (!keep(rel) || out.length >= MAX_MATCHES) break;
        let abs;
        try { abs = fsGuard.resolveInProject(projectPath, rel).abs; } catch { continue; }
        let st;
        try { st = fs.statSync(abs); } catch { continue; }
        if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
        let text;
        try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
        if (text.includes('\0')) continue; // binary
        const lines = text.split('\n');
        for (let i = 0; i < lines.length && out.length < MAX_MATCHES; i++) {
          if (re.test(lines[i])) out.push(`${rel}:${i + 1}: ${lines[i].slice(0, 300)}`);
        }
      }
      return { ok: true, text: out.length ? out.join('\n') + (out.length >= MAX_MATCHES ? '\n…(truncated)' : '') : '(no matches)' };
    },
  };
}

module.exports = { TOOL_DEFS, makeGrepTool };
