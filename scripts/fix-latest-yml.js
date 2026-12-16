'use strict';
// Post-build step: makes dist/latest.yml match the server's upload layout.
// electron-builder writes only the file BASENAME into latest.yml (`url:` / `path:`), even though artifactName puts the
// installer in win/<version>/. The update server serves /win/<version>/<file> only (server/src/update-routes.js), so a
// bare `Damonix-Setup-1.0.0.exe` would 404. electron-updater resolves these values relative to the feed base URL, so we
// prefix them with `win/<version>/`. Idempotent: values that already contain a '/' are left untouched.
// Usage: node scripts/fix-latest-yml.js [path/to/latest.yml]
const fs = require('fs');
const path = require('path');

function fixLatestYml(text) {
  const m = /^version:\s*['"]?([0-9A-Za-z.\-+]+)['"]?\s*$/m.exec(text);
  if (!m) throw new Error('latest.yml has no version: line');
  const prefix = `win/${m[1]}/`;
  let changed = 0;
  const out = text.replace(/^(\s*(?:-\s+)?(?:url|path):\s*)(['"]?)([^'"\r\n]+?)\2(\s*)$/gm, (all, lead, q, val, tail) => {
    if (val.includes('/') || !/\.(exe|blockmap|msi|zip)$/i.test(val)) return all;
    changed++;
    return `${lead}${q}${prefix}${val}${q}${tail}`;
  });
  return { text: out, changed };
}

if (require.main === module) {
  const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist', 'latest.yml'));
  const src = fs.readFileSync(file, 'utf8');
  const { text, changed } = fixLatestYml(src);
  if (changed) fs.writeFileSync(file, text);
  console.log(`[fix-latest-yml] ${file}: ${changed ? `rewrote ${changed} path(s)` : 'already correct'}`);
}

module.exports = { fixLatestYml };
