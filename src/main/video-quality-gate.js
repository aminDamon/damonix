/**
 * Mandatory quality gate after the `video` agent (like the mandatory review after `coding`, exempt from the pass count).
 *
 * The video agent is told to run check:quality itself (prompts.js PART H) and to publish final.mp4 only after
 * `check:quality --final` exits 0. A prompt cannot enforce that, so after every video reply the app re-runs the kit's
 * checker on each marketing/videos/<name>/final.mp4 the reply names and reports the verdict to aminDamon:
 *   node scripts/check-quality.js [--src src/<name>] [--scenes ../<name>/scenes] --final ../<name>/final.mp4 --json
 * (cwd = marketing/videos/_kit; no --allow-silent, no --static-only). A passing run that used `vq-ignore` still fails.
 *
 * status: 'skipped' (nothing to check: no kit / no named final.mp4) | 'passed' | 'failed' (violations or missing file)
 *         | 'tooling' (checker could not run: exit 2, ffprobe missing, spawn error; never auto-fixed, reported).
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const KIT_REL = ['marketing', 'videos', '_kit'];
const GATE_TIMEOUT_MS = 90 * 1000;
const MAX_DELIVERIES = 3; // final.mp4 files checked per reply
const MAX_LISTED = 8; // findings shown to aminDamon
const FINAL_RE = /marketing[\\/]videos[\\/]([A-Za-z0-9][A-Za-z0-9._-]*)[\\/]final\.mp4(?![\w.])/g;

/** Project folder names whose final.mp4 the reply mentions (the kit folder _kit is never a project). */
function findDeliveries(text) {
  const names = [];
  for (const m of String(text || '').matchAll(FINAL_RE)) if (m[1] !== '_kit' && !names.includes(m[1])) names.push(m[1]);
  return names.slice(0, MAX_DELIVERIES);
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function runNode(execFn, nodeBin, args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    try {
      execFn(nodeBin, args, { cwd, timeout: timeoutMs, windowsHide: true, shell: false, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (!err) return resolve({ code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
        const code = typeof err.code === 'number' ? err.code : -1; // spawn failure (ENOENT) or kill by timeout -> -1
        resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || err.message || ''), killed: !!err.killed });
      });
    } catch (e) { resolve({ code: -1, stdout: '', stderr: e.message }); }
  });
}

/** Checks one delivery. Never throws. */
async function checkOne({ kitDir, projectPath, name, execFn, nodeBin, timeoutMs }) {
  const videosDir = path.join(projectPath, 'marketing', 'videos');
  if (!isFile(path.join(videosDir, name, 'final.mp4'))) {
    return { name, status: 'failed', errors: [{ rule: 'delivery', message: `marketing/videos/${name}/final.mp4 does not exist (publish it only after check:quality --final passes)` }], ignored: [] };
  }
  const args = ['scripts/check-quality.js'];
  if (isDir(path.join(kitDir, 'src', name))) args.push('--src', `src/${name}`);
  if (isDir(path.join(videosDir, name, 'scenes'))) args.push('--scenes', `../${name}/scenes`);
  args.push('--final', `../${name}/final.mp4`, '--json');
  const r = await runNode(execFn, nodeBin, args, kitDir, timeoutMs);
  if (r.code === 0 || r.code === 1) {
    let j = null;
    try { j = JSON.parse(r.stdout); } catch { /* not JSON: tooling */ }
    if (!j || !Array.isArray(j.errors)) return { name, status: 'tooling', errors: [{ rule: 'tooling', message: `check-quality printed no readable result (exit ${r.code})` }], ignored: [] };
    const ignored = Array.isArray(j.ignored) ? j.ignored : [];
    const errors = j.errors.map((f) => ({ rule: f.rule, file: f.file, line: f.line, message: f.message }));
    if (errors.some((f) => f.rule === 'tooling')) return { name, status: 'tooling', errors, ignored };
    if (r.code === 0 && ignored.length === 0) return { name, status: 'passed', errors: [], ignored: [] };
    if (r.code === 0) return { name, status: 'failed', errors: [{ rule: 'vq-ignore', message: `${ignored.length} finding(s) hidden with "// vq-ignore" in the composition: remove the comments and fix the cause` }], ignored };
    return { name, status: 'failed', errors, ignored };
  }
  const why = r.killed ? `timed out after ${Math.round(timeoutMs / 1000)}s` : `exit ${r.code}`;
  return { name, status: 'tooling', errors: [{ rule: 'tooling', message: `check-quality could not run (${why}): ${(r.stderr || '').trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 300)}` }], ignored: [] };
}

/**
 * @param {{ projectPath: string|null, text: string, execFn?: Function, nodeBin?: string, timeoutMs?: number }} o
 * @returns {Promise<{ status: string, results: object[] }>}  overall: tooling > failed > passed; 'skipped' when nothing was checked
 */
async function runVideoQualityGate({ projectPath, text, execFn = execFile, nodeBin = 'node', timeoutMs = GATE_TIMEOUT_MS } = {}) {
  if (!projectPath || !path.isAbsolute(projectPath)) return { status: 'skipped', results: [] };
  const names = findDeliveries(text);
  const kitDir = path.join(projectPath, ...KIT_REL);
  if (!names.length || !isFile(path.join(kitDir, 'scripts', 'check-quality.js'))) return { status: 'skipped', results: [] };
  const results = [];
  for (const name of names) results.push(await checkOne({ kitDir, projectPath, name, execFn, nodeBin, timeoutMs }));
  const status = results.some((r) => r.status === 'tooling') ? 'tooling' : results.some((r) => r.status === 'failed') ? 'failed' : 'passed';
  return { status, results };
}

/** The note appended to aminDamon's message (English, like the review note). */
function formatGateNote(gate) {
  if (!gate || gate.status === 'skipped') return '';
  const head = '\n\nMandatory quality gate (the app ran check:quality --final on the delivered video itself, already done):';
  const lines = gate.results.map((r) => {
    if (r.status === 'passed') return `- ${r.name}: PASSED.`;
    const list = r.errors.slice(0, MAX_LISTED).map((f) => `  [${f.rule}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} - ` : ''}${f.message}`).join('\n');
    return `- ${r.name}: ${r.status === 'tooling' ? 'COULD NOT RUN' : 'FAILED'}\n${list}`;
  });
  const tail = gate.status === 'passed' ? ''
    : gate.status === 'tooling'
      ? '\nThe checker itself failed (tooling): do NOT route back to fix the video; tell the user exactly this and that the video is unverified.'
      : '\nThe video is NOT verified: do not tell the user it is done. Route back to video once to fix these violations (it may not use vq-ignore or --allow-silent), or report them.';
  return `${head}\n${lines.join('\n')}${tail}`;
}

module.exports = { runVideoQualityGate, formatGateNote, findDeliveries, MAX_DELIVERIES, GATE_TIMEOUT_MS };
