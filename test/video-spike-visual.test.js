'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const SPIKE = path.join(__dirname, '..', 'marketing', 'videos', 'real-component-spike');
const { decodePng, pixelAt, colorNear, ssim } = require(path.join(SPIKE, 'scripts', 'visual-lib'));
const { judgeCanary } = require(path.join(SPIKE, 'scripts', 'check-tailwind-canary'));
const { compareReference } = require(path.join(SPIKE, 'scripts', 'compare-reference'));
const { extractRootBlock } = require(path.join(SPIKE, 'scripts', 'build-video-css'));

// Minimal RGBA PNG encoder (filter 0). fn(x,y) -> [r,g,b].
function png(w, h, fn) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = fn(x, y); const o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = 255; }
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(Buffer.concat([Buffer.from(t), d])) : 0); return Buffer.concat([len, Buffer.from(t), d, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const split = (l, r) => (x) => (x < 32 ? l : r);
const OK_LEFT = [245, 158, 11]; const OK_RIGHT = [26, 26, 26];
const canary = (l, r) => decodePng(png(64, 32, (x) => split(l, r)(x)));
const noise = (seed) => decodePng(png(64, 64, (x, y) => { const v = ((x * 7 + y * 13 + seed * 31) % 256); return [v, v, v]; }));

test('decodePng/pixelAt read the exact colours; garbage is rejected', () => {
  const img = canary(OK_LEFT, OK_RIGHT);
  assert.deepStrictEqual(pixelAt(img, 5, 5), OK_LEFT);
  assert.deepStrictEqual(pixelAt(img, 50, 5), OK_RIGHT);
  assert.throws(() => pixelAt(img, 64, 0), /outside/);
  assert.throws(() => decodePng(Buffer.from('nope')), /not a PNG/);
  assert.strictEqual(colorNear([246, 158, 10], OK_LEFT), true);
  assert.strictEqual(colorNear([0, 0, 0], OK_LEFT), false);
});

test('Tailwind canary verdict: applied passes, disabled (black frame) fails with a reason per tile', () => {
  assert.strictEqual(judgeCanary(canary(OK_LEFT, OK_RIGHT)).ok, true);
  const off = judgeCanary(canary([0, 0, 0], [0, 0, 0]));
  assert.strictEqual(off.ok, false);
  assert.strictEqual(off.failed.length, 2);
  assert.match(off.failed[0], /bg-accent/);
  // only the dark: variant missing (class "dark" not applied) is caught too
  assert.match(judgeCanary(canary(OK_LEFT, [255, 255, 255])).failed[0], /dark:bg-surface-2/);
});

test('ssim: identical = 1, small change stays high, a missing-styles frame is far below 0.98', () => {
  const a = noise(1);
  assert.strictEqual(ssim(a, noise(1)), 1);
  assert.ok(ssim(canary(OK_LEFT, OK_RIGHT), canary([0, 0, 0], [0, 0, 0])) < 0.5);
  assert.ok(ssim(a, noise(9)) < 0.98);
  assert.throws(() => ssim(a, canary(OK_LEFT, OK_RIGHT)), /size mismatch/);
});

test('compareReference: needs a USER-approved reference, takes the MIN over frames, a Chrome change only warns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssim-ref-'));
  const ref = path.join(dir, 'ref'); const cand = path.join(dir, 'cand'); fs.mkdirSync(ref); fs.mkdirSync(cand);
  const put = (d, name, b) => fs.writeFileSync(path.join(d, name), b);
  const good = png(64, 32, (x) => split(OK_LEFT, OK_RIGHT)(x));
  put(ref, 'f0.png', good); put(ref, 'f1.png', good);
  put(cand, 'f0.png', good); put(cand, 'f1.png', good);
  const meta = (o) => fs.writeFileSync(path.join(ref, 'reference.json'), JSON.stringify({ approvedAt: '2026-11-24', chrome: '158.0.1', frames: ['f0.png', 'f1.png'], ...o }));
  meta({ approved: false });
  assert.throws(() => compareReference(ref, cand), /not approved by the user/);
  meta({ approved: true });
  fs.writeFileSync(path.join(cand, 'candidate.json'), JSON.stringify({ chrome: '159.0.0' }));
  let r = compareReference(ref, cand);
  assert.deepStrictEqual([r.ok, r.visualSimilarity], [true, 1]);
  assert.match(r.warnings[0], /re-approve/);
  put(cand, 'f1.png', png(64, 32, () => [0, 0, 0])); // Tailwind off in ONE frame
  r = compareReference(ref, cand);
  assert.strictEqual(r.ok, false);
  assert.ok(r.visualSimilarity < 0.98 && r.perFrame[0].ssim === 1);
  meta({ approved: true, frames: ['../x.png'] });
  assert.throws(() => compareReference(ref, cand), /plain file name/);
});

test('build-video-css: the :root token block is taken from the app stylesheet and must carry --accent-rgb', () => {
  const real = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles', 'index.css'), 'utf8');
  assert.match(extractRootBlock(real), /--accent-rgb:\s*245 158 11/);
  assert.throws(() => extractRootBlock([':root {', '  --bg: #000;', '}'].join('\n')), /--accent-rgb/);
  assert.throws(() => extractRootBlock('body{}'), /no :root/);
});
