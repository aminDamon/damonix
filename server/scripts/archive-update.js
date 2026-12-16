'use strict';
// Release archive + rollback for the self-hosted update feed (src/update-routes.js).
//   node scripts/archive-update.js archive <version> [--dir <updatesDir>]   copy win/<version>/* + current latest.yml -> archive/<version>/
//   node scripts/archive-update.js rollback <version> [--dir <updatesDir>]  restore archive/<version>/ into win/<version>/ and make its latest.yml current
//   node scripts/archive-update.js disable|enable [--dir <updatesDir>]       kill switch: latest.yml + win/* answer 404 while <updatesDir>/UPDATES_DISABLED exists
// Defaults: DAMON_SERVER_UPDATES_DIR (or server/data/updates). Run `archive` for the OLD version BEFORE uploading a new release
// (latest.yml still describes the old one then). Rollback only swaps latest.yml (atomic rename); installers are immutable.
const fs = require('fs');
const path = require('path');

const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function checkVersion(v) {
  if (!VERSION_RE.test(v || '')) throw new Error(`invalid version: ${v}`);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    if (fs.statSync(path.join(from, f)).isFile()) fs.copyFileSync(path.join(from, f), path.join(to, f));
  }
}

function archiveVersion(root, version) {
  checkVersion(version);
  const src = path.join(root, 'win', version);
  if (!fs.existsSync(src)) throw new Error(`nothing to archive: ${src} does not exist`);
  const dest = path.join(root, 'archive', version);
  copyDir(src, dest);
  const latest = path.join(root, 'latest.yml');
  // Only snapshot latest.yml when it really describes this version, otherwise rollback would restore the wrong feed.
  const re = new RegExp(`^version:\\s*['"]?${version.replace(/[.]/g, '\\.')}['"]?\\s*$`, 'm');
  if (fs.existsSync(latest) && re.test(fs.readFileSync(latest, 'utf8'))) fs.copyFileSync(latest, path.join(dest, 'latest.yml'));
  return dest;
}

function rollbackTo(root, version) {
  checkVersion(version);
  const arch = path.join(root, 'archive', version);
  const snap = path.join(arch, 'latest.yml');
  if (!fs.existsSync(snap)) throw new Error(`no latest.yml snapshot in ${arch}`);
  const live = path.join(root, 'win', version);
  if (!fs.existsSync(live)) copyDir(arch, live); // installers were removed from win/: restore them
  const tmp = path.join(root, `latest.yml.${process.pid}.tmp`);
  fs.copyFileSync(snap, tmp);
  fs.renameSync(tmp, path.join(root, 'latest.yml'));
  return live;
}

const KILL_FILE = 'UPDATES_DISABLED';
function disableUpdates(root) {
  fs.mkdirSync(root, { recursive: true });
  const f = path.join(root, KILL_FILE);
  fs.writeFileSync(f, `disabled ${new Date().toISOString()}
`);
  return f;
}
function enableUpdates(root) {
  fs.rmSync(path.join(root, KILL_FILE), { force: true });
}

module.exports = { archiveVersion, rollbackTo, disableUpdates, enableUpdates, KILL_FILE };

if (require.main === module) {
  const [cmd, ...restAll] = process.argv.slice(2);
  const version = restAll[0] && !restAll[0].startsWith('--') ? restAll[0] : undefined;
  const rest = restAll;
  const i = rest.indexOf('--dir');
  const root = path.resolve(i >= 0 ? rest[i + 1] : process.env.DAMON_SERVER_UPDATES_DIR || path.join(__dirname, '..', 'data', 'updates'));
  try {
    if (cmd === 'archive') console.log(`archived -> ${archiveVersion(root, version)}`);
    else if (cmd === 'rollback') console.log(`rolled back; latest.yml now = archive/${version} (installers: ${rollbackTo(root, version)})`);
    else if (cmd === 'disable') console.log(`updates DISABLED (${disableUpdates(root)}); clients get 404 and stay on their version`);
    else if (cmd === 'enable') { enableUpdates(root); console.log('updates enabled'); }
    else { console.error('Usage: archive-update.js archive|rollback <version> | disable|enable  [--dir <updatesDir>]'); process.exit(2); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
