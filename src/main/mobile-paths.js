'use strict';
// Folder browsing and project-folder checks for the phone. The phone has no native folder picker, so it browses the
// computer's DIRECTORIES (never file names or contents) and may open a project in one. Pure Node (no electron import).
// What it never allows: UNC/network paths, a drive or filesystem root as a project, system folders, credential / config
// folders (.ssh, .aws, AppData ...), and the app's own data folder (it holds the pairing token).
const fs = require('fs');
const os = require('os');
const path = require('path');

const BS = String.fromCharCode(92); // a backslash, spelled out so no escaping layer can eat it
const SEP_RE = new RegExp('[/' + BS + BS + ']+'); // any run of slashes or backslashes
const SEP_END = new RegExp('[/' + BS + BS + ']+$');
const MAX_PATH = 1000;
const MAX_DIRS = 300;
// Denied wherever they appear in the path.
const ANY_SEGMENT = new Set(['.git', '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.claude', '.config', 'appdata', 'node_modules', '$recycle.bin', 'system volume information']);
// Denied as the first folder under a drive / filesystem root.
const ROOT_CHILD = new Set(['windows', 'program files', 'program files (x86)', 'programdata', 'recovery', 'system32', 'etc', 'proc', 'sys', 'dev', 'boot', 'bin', 'sbin', 'usr', 'var', 'lib', 'lib64', 'root', 'opt', 'snap']);
// Denied as a direct child of the home folder.
const HOME_CHILD = new Set(['library']);

const fold = (s) => (process.platform === 'win32' ? String(s).toLowerCase() : String(s));
const sameOrInside = (child, parent) => {
  const c = fold(child); const p = fold(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

/**
 * Validates a folder for browsing / as a project. Returns { ok, real } or { ok:false, code, error }.
 * opts: { home, extraDeny: [absolute folders that are off limits], allowRoot: bool (browsing may stand on a root) }.
 */
function checkDir(p, opts = {}) {
  const home = opts.home || os.homedir();
  if (typeof p !== 'string' || !p || p.length > MAX_PATH || p.includes('\0')) return { ok: false, code: 'BAD_PATH', error: 'Invalid folder.' };
  if (p.startsWith(BS + BS) || p.startsWith('//')) return { ok: false, code: 'BAD_PATH', error: 'Network paths are not allowed.' };
  if (!path.isAbsolute(p)) return { ok: false, code: 'BAD_PATH', error: 'Use a full folder path.' };
  let real;
  try {
    real = fs.realpathSync(p); // junctions / symlinks must still land on an allowed folder
    if (!fs.statSync(real).isDirectory()) return { ok: false, code: 'NOT_DIR', error: 'That is not a folder.' };
  } catch { return { ok: false, code: 'NOT_FOUND', error: 'Folder does not exist.' }; }
  const root = path.parse(real).root;
  if (real === root || real === root.replace(SEP_END, '')) {
    return opts.allowRoot ? { ok: true, real } : { ok: false, code: 'ROOT', error: 'Pick a folder inside the drive, not the drive itself.' };
  }
  const segs = real.slice(root.length).split(SEP_RE).filter(Boolean).map((s) => s.toLowerCase());
  if (segs.some((s) => ANY_SEGMENT.has(s))) return { ok: false, code: 'DENIED', error: 'That folder is off limits.' };
  if (ROOT_CHILD.has(segs[0])) return { ok: false, code: 'DENIED', error: 'System folders are off limits.' };
  let homeReal = home; try { homeReal = fs.realpathSync(home); } catch { /* keep as is */ }
  if (fold(real) === fold(homeReal)) return opts.allowRoot ? { ok: true, real } : { ok: false, code: 'ROOT', error: 'Pick a folder inside your home folder, not the home folder itself.' };
  if (sameOrInside(real, homeReal)) {
    const rel = real.slice(homeReal.length).split(SEP_RE).filter(Boolean).map((s) => s.toLowerCase());
    if (HOME_CHILD.has(rel[0])) return { ok: false, code: 'DENIED', error: 'That folder is off limits.' };
  }
  for (const d of opts.extraDeny || []) {
    let dr = d; try { dr = fs.realpathSync(d); } catch { /* not there */ }
    if (sameOrInside(real, dr)) return { ok: false, code: 'DENIED', error: 'That folder is off limits.' };
  }
  return { ok: true, real };
}

/** Where browsing starts: drives (Windows) or the filesystem root's usual entry points, plus the home folder and its Desktop / Documents. */
function startPoints(opts = {}) {
  const home = opts.home || os.homedir();
  const out = [];
  const add = (name, p) => { try { if (fs.statSync(p).isDirectory()) out.push({ name, path: p }); } catch { /* absent */ } };
  add('Home', home);
  add('Desktop', path.join(home, 'Desktop'));
  add('Documents', path.join(home, 'Documents'));
  if (process.platform === 'win32') for (let c = 67; c <= 90; c++) add(String.fromCharCode(c) + ':', String.fromCharCode(c) + ':' + BS);
  return out;
}

/** Lists the sub-folders of `p` ('' = the start points). Directories only, no hidden / denied ones. */
function listDirs(p, opts = {}) {
  if (p === undefined || p === null || p === '') return { ok: true, path: '', parent: null, canUse: false, dirs: startPoints(opts), truncated: false };
  const chk = checkDir(p, { ...opts, allowRoot: true });
  if (!chk.ok) return chk;
  let names;
  try { names = fs.readdirSync(chk.real, { withFileTypes: true }); } catch { return { ok: false, code: 'UNREADABLE', error: 'Cannot open that folder.' }; }
  const dirs = [];
  for (const d of names) {
    if (!d.isDirectory() || d.name.startsWith('.') || d.name.startsWith('$')) continue;
    const full = path.join(chk.real, d.name);
    if (!checkDir(full, { ...opts, allowRoot: true }).ok) continue; // denied folders are not even listed
    dirs.push({ name: d.name, path: full });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  const parentPath = path.dirname(chk.real);
  return {
    ok: true, path: chk.real, parent: parentPath === chk.real ? '' : parentPath, truncated: dirs.length > MAX_DIRS,
    canUse: checkDir(chk.real, opts).ok, dirs: dirs.slice(0, MAX_DIRS),
  };
}

module.exports = { checkDir, listDirs, startPoints, MAX_DIRS };
