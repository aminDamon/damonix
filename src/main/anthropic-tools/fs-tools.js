'use strict';
/**
 * Read/Glob tool implementations for the Anthropic API runtime, backed by fs-guard.js (the same sandboxing
 * used by the app's own fs:read/fs:list IPC handlers - no new path-safety logic here).
 */
const fsGuard = require('../fs-guard');

const TOOL_DEFS = [
  { name: 'Read', description: 'Read a text file from the project. Returns the file content (large files are truncated).', input_schema: { type: 'object', properties: { file_path: { type: 'string', description: 'Path relative to the project root.' } }, required: ['file_path'] } },
  { name: 'Glob', description: 'List project files matching a glob pattern (e.g. "src/**/*.js"). Returns matching relative paths.', input_schema: { type: 'object', properties: { pattern: { type: 'string', description: 'Glob pattern, matched against project-relative paths.' } }, required: ['pattern'] } },
];

/** Minimal glob matcher: '**' = any path segment run, '*' = any run within one segment, '?' = one char. */
function globToRegExp(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') { re += '.*'; i++; if (pattern[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

function makeFsTools(projectPath) {
  return {
    Read(input) {
      const r = fsGuard.readFile(projectPath, String(input.file_path || ''));
      if (r.binary) return { ok: false, text: `${r.rel}: binary file, cannot display as text.` };
      return { ok: true, text: r.truncated ? `${r.content}\n…(truncated, file is larger than the read limit)` : r.content };
    },
    Glob(input) {
      const re = globToRegExp(String(input.pattern || '**/*'));
      const { files, truncated } = fsGuard.listFiles(projectPath);
      const matched = files.filter((f) => re.test(f));
      return { ok: true, text: (matched.join('\n') || '(no matches)') + (truncated ? '\n…(project file list was truncated)' : '') };
    },
  };
}

module.exports = { TOOL_DEFS, makeFsTools };
