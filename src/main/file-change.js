const path = require('path');
const { isDeniedName } = require('./fs-guard');

// Every agent's file edits are shown live in the sidebar (built-in and founder employees alike);
// shell-command writes are found by shell-file-watch.js.
const MAX_DIFF_CHARS = 40000; // per file (merged); beyond this the diff is cut and `truncated` is set
const MAX_SIDE_CHARS = 20000; // one old/new string of a single edit
const TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const lines = (s) => (s === '' ? [] : String(s).split(/\r?\n/));
const clip = (s) => (s.length > MAX_SIDE_CHARS ? { text: s.slice(0, MAX_SIDE_CHARS), cut: true } : { text: s, cut: false });

function hunk(oldStr, newStr, title) {
  const o = clip(String(oldStr ?? ''));
  const n = clip(String(newStr ?? ''));
  const ol = lines(String(oldStr ?? ''));
  const nl = lines(String(newStr ?? ''));
  const body = [`@@ ${title || `-${ol.length ? 1 : 0},${ol.length} +${nl.length ? 1 : 0},${nl.length}`} @@`];
  for (const l of lines(o.text)) body.push('-' + l);
  for (const l of lines(n.text)) body.push('+' + l);
  return { text: body.join('\n'), additions: nl.length, deletions: ol.length, cut: o.cut || n.cut };
}

/**
 * Turn one tool_use block into a change description, or null when it is not a file write, has no usable
 * path, or points outside the project. Paths are made relative to projectPath. Files on the fs-guard
 * deny-list keep their path but never expose a diff (`denied: true`).
 */
function extractFileChange(block, projectPath, fileDiff) {
  if (!block || block.type !== 'tool_use' || !TOOLS.has(block.name) || !projectPath) return null;
  const inp = block.input || {};
  const raw = inp.file_path || inp.notebook_path;
  if (typeof raw !== 'string' || !raw) return null;
  const abs = path.resolve(projectPath, raw);
  const rel = path.relative(path.resolve(projectPath), abs);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null;
  const relPosix = rel.split(path.sep).join('/');
  const denied = relPosix.split('/').some(isDeniedName);

  if (fileDiff && ['create', 'modify', 'delete', 'reported'].includes(inp.codexFileKind)) {
    let actual = null;
    try { if (!denied) actual = fileDiff(relPosix, inp.codexFileKind); } catch { /* diff unavailable */ }
    if (inp.codexFileKind === 'reported' && !actual?.diff) return null;
    return { toolUseId: block.id || null, tool: block.name, kind: inp.codexFileKind, path: relPosix, denied, additions: 0, deletions: 0, diff: '', truncated: false, diffUnavailable: !actual, ...actual };
  }

  let kind = 'modify';
  let h;
  switch (block.name) {
    case 'Write':
      kind = 'create';
      h = hunk('', inp.content ?? '');
      break;
    case 'Edit':
      h = hunk(inp.old_string, inp.new_string);
      break;
    case 'MultiEdit': {
      const parts = (Array.isArray(inp.edits) ? inp.edits : []).map((e) => hunk(e && e.old_string, e && e.new_string));
      h = {
        text: parts.map((p) => p.text).join('\n'),
        additions: parts.reduce((a, p) => a + p.additions, 0),
        deletions: parts.reduce((a, p) => a + p.deletions, 0),
        cut: parts.some((p) => p.cut),
      };
      break;
    }
    default: { // NotebookEdit
      const mode = inp.edit_mode || 'replace';
      if (mode === 'delete') h = { text: '@@ cell deleted @@', additions: 0, deletions: 1, cut: false };
      else { h = hunk('', inp.new_source ?? '', `${mode} cell${inp.cell_id ? ' ' + inp.cell_id : ''}`); if (mode === 'insert') kind = 'modify'; }
    }
  }
  let diff = h.text;
  let truncated = h.cut;
  if (diff.length > MAX_DIFF_CHARS) { diff = diff.slice(0, diff.lastIndexOf('\n', MAX_DIFF_CHARS) + 1 || MAX_DIFF_CHARS); truncated = true; }
  if (denied) { diff = ''; truncated = false; }
  return { toolUseId: block.id || null, tool: block.name, kind, path: relPosix, denied, additions: denied ? 0 : h.additions, deletions: denied ? 0 : h.deletions, diff, truncated };
}

/** The tool_result blocks of a stream-json "user" line: [{ toolUseId, isError, text }]. */
function extractToolResults(obj) {
  const blocks = obj && obj.type === 'user' && obj.message && obj.message.content;
  if (!Array.isArray(blocks)) return [];
  return blocks.filter((b) => b && b.type === 'tool_result' && b.tool_use_id).map((b) => ({
    toolUseId: b.tool_use_id,
    isError: !!b.is_error,
    text: typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((c) => (c && c.text) || '').join('') : '',
  }));
}

/**
 * Merges the edits of one task per file and tracks their state: an edit is `pending` until its tool_result
 * arrives; a failed edit contributes nothing. `onUpdate(snapshot)` fires after every change.
 */
class FileChangeTracker {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.files = new Map(); // `${sessionId}::${taskId}::${path}` -> record
    this.byTool = new Map(); // toolUseId -> record key
  }

  add({ sessionId, taskId, agent }, change) {
    const key = `${sessionId}::${taskId}::${change.path}`;
    let rec = this.files.get(key);
    if (!rec) { rec = { sessionId, taskId, path: change.path, changes: [], agents: [] }; this.files.set(key, rec); }
    rec.changes.push({ ...change, agent, status: 'pending' });
    if (!rec.agents.includes(agent)) rec.agents.push(agent);
    if (change.toolUseId) this.byTool.set(change.toolUseId, key);
    this._emit(rec, agent);
  }

  /** Apply tool_result outcomes; `ctx.agent` is the agent whose process produced them. */
  resolve(results, agent) {
    for (const r of results) {
      const key = this.byTool.get(r.toolUseId);
      const rec = key && this.files.get(key);
      if (!rec) continue;
      this.byTool.delete(r.toolUseId);
      const c = rec.changes.find((x) => x.toolUseId === r.toolUseId);
      if (!c) continue;
      c.status = r.isError ? 'failed' : 'done';
      if (!r.isError && c.tool === 'Write' && !/creat/i.test(r.text) && /updat|overwr/i.test(r.text)) c.kind = 'modify';
      this._emit(rec, agent);
    }
  }

  clearTask(sessionId, taskId) {
    const prefix = `${sessionId}::${taskId}::`;
    for (const [k, rec] of this.files) {
      if (!k.startsWith(prefix)) continue;
      for (const c of rec.changes) if (c.toolUseId) this.byTool.delete(c.toolUseId);
      this.files.delete(k);
    }
  }

  _emit(rec, agent) {
    const live = rec.changes.filter((c) => c.status !== 'failed');
    const failed = !live.length;
    const shown = failed ? rec.changes : live;
    let diff = shown.map((c) => c.diff).filter(Boolean).join('\n');
    let truncated = shown.some((c) => c.truncated);
    if (diff.length > MAX_DIFF_CHARS) { diff = diff.slice(0, diff.lastIndexOf('\n', MAX_DIFF_CHARS) + 1 || MAX_DIFF_CHARS); truncated = true; }
    const denied = shown.some((c) => c.denied);
    this.onUpdate({
      sessionId: rec.sessionId,
      taskId: rec.taskId,
      agent,
      agents: rec.agents.slice(),
      path: rec.path,
      kind: live.at(-1)?.kind === 'delete' ? 'delete' : live[0]?.kind === 'create' ? 'create' : 'modify',
      status: failed ? 'failed' : live.some((c) => c.status === 'pending') ? 'pending' : 'done',
      edits: live.length,
      additions: failed ? 0 : live.reduce((a, c) => a + c.additions, 0),
      deletions: failed ? 0 : live.reduce((a, c) => a + c.deletions, 0),
      diff: denied ? '' : diff,
      diffUnavailable: shown.some((c) => c.diffUnavailable),
      truncated,
      denied,
      updatedAt: Date.now(),
    });
  }
}

module.exports = { extractFileChange, extractToolResults, FileChangeTracker, MAX_DIFF_CHARS };
