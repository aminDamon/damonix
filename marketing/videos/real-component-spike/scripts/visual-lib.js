'use strict';
// Dependency-free image helpers for the real-component spike: PNG decode, pixel reads and a luma SSIM.
// Why not FFmpeg's ssim filter: the FFmpeg bundled with Remotion's compositor has no `ssim` filter (checked, 4.0.546), and a system
// FFmpeg is optional. Why not pixelmatch: it would be one more pinned dependency for a 60-line function.
const zlib = require('node:zlib');

const SSIM_WINDOW = 8;
const SSIM_STRIDE = 4;

/** Decodes a non-interlaced 8-bit PNG (gray, gray+alpha, RGB, RGBA, palette) to { width, height, rgba: Uint8Array }. */
function decodePng(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(sig)) throw new Error('not a PNG file');
  let pos = 8; let ihdr = null; let plte = null; let trns = null; const idat = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString('latin1', pos + 4, pos + 8); const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = data; else if (type === 'PLTE') plte = data; else if (type === 'tRNS') trns = data; else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!ihdr) throw new Error('PNG without IHDR');
  const width = ihdr.readUInt32BE(0); const height = ihdr.readUInt32BE(4); const depth = ihdr[8]; const ctype = ihdr[9]; const interlace = ihdr[12];
  if (depth !== 8) throw new Error(`unsupported PNG bit depth ${depth}`);
  if (interlace !== 0) throw new Error('interlaced PNG is not supported');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels) throw new Error(`unsupported PNG colour type ${ctype}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error('PNG data is truncated');
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]; const src = y * (stride + 1) + 1; const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[dst + x - channels] : 0;
      const b = y > 0 ? out[dst - stride + x] : 0;
      const c = x >= channels && y > 0 ? out[dst - stride + x - channels] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) throw new Error(`bad PNG filter ${f}`);
      out[dst + x] = v & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    let r; let g; let b; let a = 255;
    if (ctype === 6) { r = out[i * 4]; g = out[i * 4 + 1]; b = out[i * 4 + 2]; a = out[i * 4 + 3]; }
    else if (ctype === 2) { r = out[i * 3]; g = out[i * 3 + 1]; b = out[i * 3 + 2]; }
    else if (ctype === 0) { r = g = b = out[i]; }
    else if (ctype === 4) { r = g = b = out[i * 2]; a = out[i * 2 + 1]; }
    else { const k = out[i]; if (!plte) throw new Error('PNG palette missing'); r = plte[k * 3]; g = plte[k * 3 + 1]; b = plte[k * 3 + 2]; a = trns && k < trns.length ? trns[k] : 255; }
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a;
  }
  return { width, height, rgba };
}

/** [r,g,b] at (x,y). */
function pixelAt(img, x, y) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) throw new Error(`pixel (${x},${y}) is outside ${img.width}x${img.height}`);
  const i = (y * img.width + x) * 4;
  return [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]];
}

/** True when every channel is within `tolerance` of the expected colour. */
function colorNear(actual, expected, tolerance = 2) {
  return actual.length >= 3 && expected.every((e, i) => Math.abs(actual[i] - e) <= tolerance);
}

const lumaOf = (img) => {
  const l = new Float64Array(img.width * img.height);
  for (let i = 0; i < l.length; i++) l[i] = 0.299 * img.rgba[i * 4] + 0.587 * img.rgba[i * 4 + 1] + 0.114 * img.rgba[i * 4 + 2];
  return l;
};

/**
 * Mean SSIM on luma over 8x8 windows (stride 4), K1=0.01 K2=0.03, L=255. 1 = identical. Different sizes throw (a size change is
 * never "similar"). Images smaller than one window are compared as a single window.
 */
function ssim(a, b) {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`size mismatch ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const la = lumaOf(a); const lb = lumaOf(b); const w = a.width; const h = a.height;
  const C1 = (0.01 * 255) ** 2; const C2 = (0.03 * 255) ** 2;
  const win = Math.min(SSIM_WINDOW, w, h);
  let sum = 0; let n = 0;
  for (let y0 = 0; y0 + win <= h; y0 += SSIM_STRIDE) {
    for (let x0 = 0; x0 + win <= w; x0 += SSIM_STRIDE) {
      let ma = 0; let mb = 0;
      for (let y = 0; y < win; y++) for (let x = 0; x < win; x++) { const k = (y0 + y) * w + x0 + x; ma += la[k]; mb += lb[k]; }
      const N = win * win; ma /= N; mb /= N;
      let va = 0; let vb = 0; let cov = 0;
      for (let y = 0; y < win; y++) for (let x = 0; x < win; x++) { const k = (y0 + y) * w + x0 + x; const da = la[k] - ma; const db = lb[k] - mb; va += da * da; vb += db * db; cov += da * db; }
      va /= N - 1 || 1; vb /= N - 1 || 1; cov /= N - 1 || 1;
      sum += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n++;
    }
  }
  return n ? sum / n : 1;
}

module.exports = { decodePng, pixelAt, colorNear, ssim, SSIM_WINDOW, SSIM_STRIDE };
