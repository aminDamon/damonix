'use strict';
// Chat image attachments: downscale before saving (token saving) and clean up old files.
const fs = require('fs');
const path = require('path');

const MAX_SIDE = 1568; // the API downsizes anything larger anyway, so extra pixels only cost latency/bandwidth
const JPEG_QUALITY = 85;
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

function defaultNativeImage() { return require('electron').nativeImage; }

/**
 * Downscale a pasted picture so its long side is <= MAX_SIDE. Returns { buf, ext, resized }.
 * Animated GIFs are left untouched (nativeImage would flatten them); anything that fails or does not
 * get smaller is returned unchanged. JPEG stays JPEG (q85), PNG/WebP become lossless PNG (keeps text/alpha).
 */
function optimizeImage(buf, mime, nativeImage = null) {
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[mime];
  const same = { buf, ext, resized: false };
  if (!ext || mime === 'image/gif') return same;
  try {
    const ni = (nativeImage || defaultNativeImage()).createFromBuffer(buf);
    if (!ni || ni.isEmpty()) return same;
    const { width, height } = ni.getSize();
    const long = Math.max(width, height);
    if (long <= MAX_SIDE) return same;
    const k = MAX_SIDE / long;
    const small = ni.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'best' });
    const outExt = mime === 'image/jpeg' ? 'jpg' : 'png';
    const out = outExt === 'jpg' ? small.toJPEG(JPEG_QUALITY) : small.toPNG();
    if (!out || !out.length || out.length >= buf.length) return same;
    return { buf: out, ext: outExt, resized: true };
  } catch {
    return same;
  }
}

/** Delete attachment files older than maxAgeMs (and empty session folders). Returns number of files removed. */
function cleanupOldAttachments(root, maxAgeMs = MAX_AGE_MS, now = Date.now()) {
  let removed = 0;
  let dirs;
  try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { return 0; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    try {
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        try { if (now - fs.statSync(p).mtimeMs > maxAgeMs) { fs.unlinkSync(p); removed++; } } catch { /* skip */ }
      }
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    } catch { /* skip */ }
  }
  return removed;
}

/** Remove all attachments of one chat. */
function removeSessionAttachments(root, sessionId) {
  try { fs.rmSync(path.join(root, String(sessionId || 'misc').replace(/[^A-Za-z0-9_-]/g, '_')), { recursive: true, force: true }); } catch { /* ignore */ }
}

function chatImagePaths(root, sessionId, message) {
  if (!root) return [];
  const section = String(message).match(/(?:^|\n)\[Attached images\]\r?\n((?:- [^\r\n]+(?:\r?\n|$))+)/);
  if (!section) return [];
  const dir = path.join(root, String(sessionId).replace(/[^A-Za-z0-9_-]/g, '_'));
  const images = new Set();
  for (const line of section[1].trimEnd().split(/\r?\n/)) {
    const file = line.slice(2);
    const name = path.basename(file);
    if (!/^img-\d+-[a-z0-9]+\.(?:png|jpe?g|gif|webp)$/i.test(name) || path.relative(dir, file) !== name) continue;
    try {
      if (path.relative(fs.realpathSync(dir), fs.realpathSync(file)) === name && fs.lstatSync(file).isFile()) images.add(file);
    } catch { /* expired or missing upload */ }
  }
  return [...images];
}

module.exports = { optimizeImage, cleanupOldAttachments, removeSessionAttachments, chatImagePaths, MAX_SIDE, MAX_AGE_MS };
