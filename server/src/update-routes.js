'use strict';
// Self-hosted electron-updater feed (provider: generic, see electron-builder.yml and src/main/auto-update.js).
// Layout on disk (config.updatesDir, default server/data/updates):
//   latest.yml              generic provider's feed file (version + path + sha512 of the newest installer)
//   win/<version>/*         versioned installer artifacts (NSIS exe, .blockmap) uploaded by `electron-builder --publish always`
//   archive/<version>/*     previous releases (installer, blockmap, latest.yml snapshot) for rollback, see scripts/archive-update.js
// latest.yml must never be cached (electron-updater polls it to detect new versions); exe/blockmap are large,
// immutable once uploaded (the version is in the path) and must advertise Range support so resumable/differential
// downloads work. Mounted from app.js via registerUpdateRoutes().
const fs = require('fs');
const path = require('path');

const VERSION_SEG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FILE_SEG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RANGE_EXT = new Set(['.exe', '.blockmap']);

function registerUpdateRoutes(app, { config, fail }) {
  const root = path.resolve(config.updatesDir);
  // Kill switch: while <updatesDir>/UPDATES_DISABLED exists, latest.yml and win/* answer 404 (+ x-damon-updates: disabled), so
  // clients find no update and fail silently. Toggle with `node scripts/archive-update.js disable|enable`. archive/* stays readable.
  const killed = () => fs.existsSync(path.join(root, 'UPDATES_DISABLED'));
  const killCheck = (reply) => { if (killed()) { reply.header('x-damon-updates', 'disabled'); reply.header('cache-control', 'no-cache, no-store, must-revalidate'); return fail(404, 'updates disabled'); } return null; };

  // Fastify does not serve Range itself; exe/blockmap need it for resumable/differential downloads
  // (electron-updater's differential downloader issues Range requests against the blockmap and exe).
  const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

  function send(req, reply, filePath, { noCache = false, rangeable = false } = {}) {
    let stat;
    try { stat = fs.statSync(filePath); } catch { return fail(404, 'not found'); } // fail() always throws; return guards future refactors
    if (!stat.isFile()) return fail(404, 'not found');
    reply.header('last-modified', stat.mtime.toUTCString());
    if (noCache) reply.header('cache-control', 'no-cache, no-store, must-revalidate');
    else reply.header('cache-control', 'public, max-age=31536000, immutable');
    if (rangeable) reply.header('accept-ranges', 'bytes');

    const rangeHeader = rangeable ? req.headers.range : undefined;
    const m = rangeHeader ? RANGE_RE.exec(rangeHeader) : null;
    if (rangeHeader && !m) { reply.header('content-range', `bytes */${stat.size}`); return fail(416, 'invalid range'); }
    if (m) {
      let start = m[1] === '' ? undefined : Number(m[1]);
      let end = m[2] === '' ? undefined : Number(m[2]);
      if (start === undefined && end === undefined) { reply.header('content-range', `bytes */${stat.size}`); return fail(416, 'invalid range'); }
      if (start === undefined) { start = stat.size - end; end = stat.size - 1; } // suffix range: bytes=-N
      else if (end === undefined || end > stat.size - 1) end = stat.size - 1;
      if (start > end || start < 0 || start >= stat.size) { reply.header('content-range', `bytes */${stat.size}`); return fail(416, 'invalid range'); }
      reply.code(206);
      reply.header('content-range', `bytes ${start}-${end}/${stat.size}`);
      reply.header('content-length', String(end - start + 1));
      return reply.send(fs.createReadStream(filePath, { start, end }));
    }
    reply.header('content-length', String(stat.size));
    return reply.send(fs.createReadStream(filePath));
  }

  // Same feed under two mounts so DAMON_UPDATE_URL can be the server origin or <origin>/updates with NO proxy path
  // rewrite: <origin>/latest.yml + <origin>/win/<ver>/..., or <origin>/updates/latest.yml + <origin>/updates/win/<ver>/...
  // (the fixed upload path is /updates/win/<ver>/). electron-builder writes only the basename into latest.yml, so
  // scripts/fix-latest-yml.js (run by `npm run build`) prefixes url/path with win/<ver>/; the server never rewrites them.
  // Rollback: archive/<version>/ (kept by scripts/archive-update.js) is served read-only with the same headers.
  for (const prefix of ['', '/updates']) {
    app.get(`${prefix}/latest.yml`, async (req, reply) => {
      killCheck(reply);
      reply.header('content-type', 'text/yaml; charset=utf-8');
      return send(req, reply, path.join(root, 'latest.yml'), { noCache: true });
    });

    for (const dir of ['win', 'archive']) {
      app.get(`${prefix}/${dir}/:version/:file`, async (req, reply) => {
        const { version, file } = req.params;
        if (!VERSION_SEG.test(version) || !FILE_SEG.test(file)) return fail(400, 'invalid path');
        const filePath = path.join(root, dir, version, file);
        if (path.relative(root, filePath).startsWith('..')) return fail(400, 'invalid path');
        if (dir === 'win') killCheck(reply);
        const ext = path.extname(file).toLowerCase();
        if (ext === '.exe' || ext === '.blockmap') reply.header('content-type', 'application/octet-stream');
        else if (ext === '.yml') reply.header('content-type', 'text/yaml; charset=utf-8');
        return send(req, reply, filePath, { noCache: ext === '.yml', rangeable: RANGE_EXT.has(ext) });
      });
    }
  }
}

module.exports = { registerUpdateRoutes };
