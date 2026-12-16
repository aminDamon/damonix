'use strict';
// Solution B for Tailwind in Remotion: build src/video.css with the app's own Tailwind config BEFORE rendering.
// Remotion's webpack has no PostCSS/Tailwind step, and the app's tailwind.config.js `content` globs are relative to the cwd (so they
// match nothing when Remotion runs from backend/video-kit). This script therefore:
//   1. loads the app config and replaces `content` with ABSOLUTE globs (the spike src + the app's renderer components);
//   2. copies the `:root { --*-rgb ... }` token block from src/renderer/styles/index.css (the config reads rgb(var(--accent-rgb) / <alpha>));
//   3. compiles `@tailwind base/components/utilities` with the Tailwind that is installed next to the app (3.4.x, never v4);
//   4. writes src/video.css (generated, git-ignored). Dark mode is `class`: wrap the composition in className="dark".
// Usage: node scripts/build-video-css.js [--out <file>] [--root <repoRoot>]
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SPIKE = path.resolve(__dirname, '..');

function extractRootBlock(css) {
  const m = /^:root\s*\{[\s\S]*?^\}/m.exec(css);
  if (!m) throw new Error('no :root token block found in the app stylesheet');
  if (!/--accent-rgb\s*:/.test(m[0])) throw new Error('the :root block has no --accent-rgb channel variable');
  return m[0];
}

/** Returns { css, tailwindVersion }. `repoRoot` holds tailwind.config.js, node_modules/tailwindcss and src/renderer. */
async function buildVideoCss({ repoRoot = path.resolve(SPIKE, '..', '..', '..'), spikeSrc = path.join(SPIKE, 'src') } = {}) {
  const req = (name) => require(require.resolve(name, { paths: [repoRoot] }));
  const tailwindPkg = req('tailwindcss/package.json');
  if (!/^3\.4\./.test(tailwindPkg.version)) throw new Error(`Tailwind 3.4.x is required (found ${tailwindPkg.version})`);
  const postcss = req('postcss');
  const tailwind = req('tailwindcss');
  const cfgPath = path.join(repoRoot, 'tailwind.config.js');
  const cfg = (await import(pathToFileURL(cfgPath).href)).default;
  const slash = (p) => p.split(path.sep).join('/');
  const content = [`${slash(spikeSrc)}/**/*.{ts,tsx}`, `${slash(path.join(repoRoot, 'src', 'renderer', 'components'))}/**/*.{js,jsx}`];
  const tokens = extractRootBlock(fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'styles', 'index.css'), 'utf8'));
  const input = `@tailwind base;\n@tailwind components;\n@tailwind utilities;\n${tokens}\n`;
  const res = await postcss([tailwind({ ...cfg, content })]).process(input, { from: undefined });
  return { css: res.css, tailwindVersion: tailwindPkg.version };
}

module.exports = { buildVideoCss, extractRootBlock };

if (require.main === module) {
  const args = process.argv.slice(2);
  const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const out = path.resolve(val('--out') || path.join(SPIKE, 'src', 'video.css'));
  buildVideoCss({ repoRoot: val('--root') ? path.resolve(val('--root')) : undefined })
    .then(({ css, tailwindVersion }) => { fs.writeFileSync(out, css); console.log(`wrote ${out} (${css.length} bytes, tailwindcss ${tailwindVersion})`); })
    .catch((e) => { console.error(`build-video-css failed: ${e.message}`); process.exit(2); });
}
