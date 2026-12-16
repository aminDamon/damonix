'use strict';
/**
 * Write/Edit tool implementations shared by the API-key runtimes (anthropic, openai-compatible,
 * google-genai - see src/main/providers/api-key-tools.js), backed by fs-guard.js like fs-tools.js.
 *
 * fs-guard has no single "write, creating the file and its parent dirs if needed" primitive: createFile
 * refuses to overwrite, writeFile refuses to create. Write here dispatches between the two based on
 * whether the target already exists, making parent directories first (still bounded to the resolved
 * project root via fs-guard.resolveInProject, so this adds no new path-escape surface).
 */
const fs = require('fs');
const path = require('path');
const fsGuard = require('../fs-guard');

const TOOL_DEFS = [
  { name: 'Write', description: 'Create a file, or overwrite an existing one, with the given content.', input_schema: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] } },
  { name: 'Edit', description: 'Replace an exact, unique occurrence of old_string with new_string in an existing file.', input_schema: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['file_path', 'old_string', 'new_string'] } },
];

function ensureParentDir(projectPath, rel) {
  const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  if (!parent) return;
  const r = fsGuard.resolveInProject(projectPath, parent, { mustExist: false });
  fs.mkdirSync(r.abs, { recursive: true });
}

function makeWriteTools(projectPath) {
  return {
    Write(input) {
      const rel = String(input.file_path || '').replace(/\\/g, '/');
      const content = String(input.content ?? '');
      let exists;
      try { exists = fsGuard.resolveInProject(projectPath, rel, { mustExist: false }).exists; } catch (e) { return { ok: false, text: e.message }; }
      try {
        if (exists) {
          const mtime = fs.statSync(fsGuard.resolveInProject(projectPath, rel).abs).mtimeMs;
          fsGuard.writeFile(projectPath, rel, content, mtime);
        } else {
          ensureParentDir(projectPath, rel);
          const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
          const name = rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
          fsGuard.createFile(projectPath, parent, name, content);
        }
        return { ok: true, text: `Wrote ${rel}` };
      } catch (e) { return { ok: false, text: e.message }; }
    },
    Edit(input) {
      const rel = String(input.file_path || '').replace(/\\/g, '/');
      const oldStr = String(input.old_string ?? '');
      const newStr = String(input.new_string ?? '');
      try {
        const r = fsGuard.readFile(projectPath, rel);
        if (r.binary) return { ok: false, text: `${rel}: binary file, cannot edit.` };
        const count = r.content.split(oldStr).length - 1;
        if (count === 0) return { ok: false, text: 'old_string was not found in the file.' };
        if (count > 1) return { ok: false, text: `old_string occurs ${count} times; it must be unique. Add more context.` };
        const next = r.content.replace(oldStr, newStr);
        fsGuard.writeFile(projectPath, rel, next, r.mtimeMs);
        return { ok: true, text: `Edited ${rel}` };
      } catch (e) { return { ok: false, text: e.message }; }
    },
  };
}

module.exports = { TOOL_DEFS, makeWriteTools };
