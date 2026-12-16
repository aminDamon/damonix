'use strict';
// Pre-publish check used by scripts/publish-update.sh. Verifies that dist/latest.yml, package.json and the installer on
// disk agree and that the feed paths match the update server layout (/win/<ver>/<file>, server/src/update-routes.js).
// Prints `version|file|size|sha512(base64)` on success; prints the reason to stderr and exits 2 otherwise.
// Usage: node scripts/verify-release.js [distDir=dist]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function verifyRelease(root, distDir = 'dist') {
  const dist = path.join(root, distDir);
  const pkgVer = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const y = fs.readFileSync(path.join(dist, 'latest.yml'), 'utf8');
  const get = (re) => { const m = re.exec(y); return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : ''; };
  const ver = get(/^version:\s*(.+)$/m);
  const p = get(/^path:\s*(.+)$/m);
  const url = get(/^\s*-\s*url:\s*(.+)$/m);
  const sha = get(/^sha512:\s*(.+)$/m);
  const size = Number(get(/^\s*size:\s*(\d+)/m));
  if (ver !== pkgVer) throw new Error(`version mismatch: latest.yml=${ver} package.json=${pkgVer}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(ver)) throw new Error(`unsafe version: ${ver}`);
  const m = new RegExp(`^win/${ver.replace(/\./g, '\\.')}/([A-Za-z0-9._-]+\\.exe)$`).exec(p);
  if (!m) throw new Error(`latest.yml path "${p}" is not win/${ver}/<file>.exe (the server only serves /win/<ver>/<file>)`);
  if (url !== p) throw new Error(`latest.yml url "${url}" differs from path "${p}"`);
  const exe = path.join(dist, p);
  if (!fs.existsSync(exe)) throw new Error(`installer not found: ${exe}`);
  if (!fs.existsSync(`${exe}.blockmap`)) throw new Error(`blockmap not found: ${exe}.blockmap`);
  const buf = fs.readFileSync(exe);
  if (buf.length !== size) throw new Error(`size mismatch: file=${buf.length} latest.yml=${size}`);
  const h = crypto.createHash('sha512').update(buf).digest('base64');
  if (h !== sha) throw new Error('sha512 of the installer does not match latest.yml');
  return { version: ver, file: m[1], size, sha512: h };
}

if (require.main === module) {
  try {
    const r = verifyRelease(path.join(__dirname, '..'), process.argv[2] || 'dist');
    console.log([r.version, r.file, r.size, r.sha512].join('|'));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}

module.exports = { verifyRelease };
