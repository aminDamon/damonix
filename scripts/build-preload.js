// Bundles src/main/preload.js (+ src/shared/constants.js) into one file, src/main/preload.bundle.js.
// The window runs with sandbox:true, where a preload may only require('electron') and a few built-ins, so a relative
// require('../shared/constants') is not allowed. rolldown ships with vite, so no extra dependency is needed.
const path = require('path');

async function main() {
  const { rolldown } = require('rolldown');
  const root = path.resolve(__dirname, '..');
  const bundle = await rolldown({
    input: path.join(root, 'src/main/preload.js'),
    platform: 'node',
    external: ['electron'],
    logLevel: 'warn',
  });
  await bundle.write({ file: path.join(root, 'src/main/preload.bundle.js'), format: 'cjs', sourcemap: false });
  await bundle.close();
  console.log('[preload] built src/main/preload.bundle.js');
}

main().catch((e) => { console.error('[preload] build failed:', e); process.exit(1); });
