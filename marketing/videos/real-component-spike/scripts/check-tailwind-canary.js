'use strict';
// Programmatic Tailwind check (checklist item 6): builds src/video.css, renders ONE still of the TailwindCanary composition with the
// kit's Remotion + Chrome, and verifies the pixel colours (bg-accent on the left, dark:bg-surface-2 on the right).
//   node scripts/check-tailwind-canary.js [--without-css] [--keep <file.png>] [--json]
//   exit 0 = Tailwind applied, 1 = pixels wrong (Tailwind NOT applied), 2 = tooling error (build/render/decode)
//   --without-css writes an empty video.css first: the NEGATIVE control, it must exit 1.
// Run from anywhere; the render runs inside backend/video-kit (react + remotion exist once, like the spike's own config).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildVideoCss } = require('./build-video-css');
const { decodePng, pixelAt, colorNear } = require('./visual-lib');

const SPIKE = path.resolve(__dirname, '..');
const REPO = path.resolve(SPIKE, '..', '..', '..');
const KIT = path.join(REPO, 'backend', 'video-kit');
const EXPECTED = Object.freeze({ accent: [245, 158, 11], darkVariant: [26, 26, 26] });

/** Pure verdict from a decoded still (also used by the unit test). */
function judgeCanary(img) {
  const y = Math.floor(img.height / 2);
  const left = pixelAt(img, Math.floor(img.width * 0.25), y);
  const right = pixelAt(img, Math.floor(img.width * 0.75), y);
  const failed = [];
  if (!colorNear(left, EXPECTED.accent)) failed.push(`bg-accent: got rgb(${left}), expected rgb(${EXPECTED.accent})`);
  if (!colorNear(right, EXPECTED.darkVariant)) failed.push(`dark:bg-surface-2: got rgb(${right}), expected rgb(${EXPECTED.darkVariant})`);
  return { ok: failed.length === 0, left, right, failed };
}

async function main(argv) {
  const without = argv.includes('--without-css');
  const keepAt = argv.includes('--keep') ? path.resolve(argv[argv.indexOf('--keep') + 1]) : null;
  const cssFile = path.join(SPIKE, 'src', 'video.css');
  let tailwindVersion = null;
  if (without) fs.writeFileSync(cssFile, '/* negative control: Tailwind disabled */\n');
  else { const b = await buildVideoCss({ repoRoot: REPO, spikeSrc: path.join(SPIKE, 'src') }); fs.writeFileSync(cssFile, b.css); tailwindVersion = b.tailwindVersion; }

  const png = keepAt || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tw-canary-')), 'canary.png');
  const cli = path.join(KIT, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
  if (!fs.existsSync(cli)) throw new Error(`kit is not installed (${cli} missing)`);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [cli, 'still', path.join(SPIKE, 'src', 'index.ts'), 'TailwindCanary', png, '--config', path.join(SPIKE, 'remotion.config.ts'), '--frame', '0', '--image-format', 'png', '--log', 'error'],
    { cwd: KIT, encoding: 'utf8', timeout: 5 * 60 * 1000, env: process.env });
  if (r.status !== 0) throw new Error(`remotion still failed (exit ${r.status}): ${String(r.stderr || r.stdout).slice(-600)}`);
  const verdict = judgeCanary(decodePng(fs.readFileSync(png)));
  let chrome = null;
  try { chrome = require(path.join(KIT, 'scripts', 'chrome-lib.js')).findChrome({ kitDir: KIT, env: process.env }); } catch { /* version is metadata only */ }
  return { ...verdict, tailwindVersion, withoutCss: without, renderMs: Date.now() - t0, chrome, png: keepAt };
}

module.exports = { judgeCanary, EXPECTED };

if (require.main === module) {
  main(process.argv.slice(2)).then((v) => {
    if (process.argv.includes('--json')) console.log(JSON.stringify(v));
    else console.log(v.ok ? `PASS Tailwind applied (rgb(${v.left}) | rgb(${v.right}), ${v.renderMs} ms)` : `FAIL Tailwind NOT applied:\n  - ${v.failed.join('\n  - ')}`);
    process.exit(v.ok ? 0 : 1);
  }).catch((e) => { console.error(`check-tailwind-canary: ${e.message}`); process.exit(2); });
}
