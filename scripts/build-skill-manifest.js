// Writes src/main/agent-catalog.files.json: for every skill in src/main/agent-catalog.js, the list of its files at the
// pinned commit with each file's git blob id. The installer downloads exactly these files over HTTPS and checks every
// one against its blob id (installer.js fetchRaw), so no git transfer is needed and nothing unlisted can be installed.
//
// Run it after changing a `ref` or the skill list in agent-catalog.js:
//   node scripts/build-skill-manifest.js              clones each repository (blobless) into a temp folder
//   node scripts/build-skill-manifest.js --from DIR   reuses existing clones named DIR/<owner>_<repo>
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const catalog = require('../src/main/agent-catalog');

const fromIdx = process.argv.indexOf('--from');
const from = fromIdx > 0 ? path.resolve(process.argv[fromIdx + 1]) : null;
const work = from || fs.mkdtempSync(path.join(os.tmpdir(), 'skill-manifest-'));
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

const trees = {};
function treeOf(r) {
  const key = `${r.owner}/${r.repo}`;
  if (trees[key]) return trees[key];
  const dir = path.join(work, `${r.owner}_${r.repo}`);
  if (!fs.existsSync(dir)) git(work, ['clone', '--quiet', '--depth', '1', '--filter=blob:none', '--no-checkout', `https://github.com/${key}.git`, dir]);
  try { git(dir, ['cat-file', '-e', `${r.ref}^{commit}`]); } catch { git(dir, ['fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', r.ref]); }
  // "<mode> <type> <id>\t<path>"; only regular files (100644 / 100755): symlinks and submodules are never installed
  trees[key] = git(dir, ['ls-tree', '-r', r.ref]).split('\n').map((l) => /^(\d+) blob ([0-9a-f]{40})\t(.+)$/.exec(l)).filter((m) => m && m[1].startsWith('100')).map((m) => ({ id: m[2], path: m[3] }));
  return trees[key];
}

const out = {};
let total = 0;
for (const [name, def] of Object.entries(catalog.SKILLS)) {
  const r = catalog.REPOS[def.repo];
  if (r.bundled) continue; // shipped inside the app: nothing to download
  const sub = `${r.dir(name, def.plugin)}/`;
  const files = treeOf(r).filter((f) => f.path.startsWith(sub)).map((f) => [f.path.slice(sub.length), f.id]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!files.some((f) => f[0] === 'SKILL.md')) throw new Error(`${name}: no SKILL.md under ${sub} at ${r.ref}`);
  if (files.length > 400) throw new Error(`${name}: ${files.length} files is over the installer limit`);
  out[name] = { ref: r.ref, files };
  total += files.length;
}
const target = path.join(__dirname, '..', 'src', 'main', 'agent-catalog.files.json');
fs.writeFileSync(target, `${JSON.stringify(out)}\n`);
console.log(`[skill-manifest] ${Object.keys(out).length} skills, ${total} files -> ${path.relative(process.cwd(), target)} (${Math.round(fs.statSync(target).size / 1024)} KB)`);
