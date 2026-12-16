// Generates build/icons/icon.png (256) and icon.ico (256..16) from src/assets/icon.svg.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const pngToIco = require('png-to-ico');

const root = path.join(__dirname, '..');
const svgPath = path.join(root, 'src/assets/icon.svg');
const outDir = path.join(root, 'build/icons');
const SIZES = [256, 128, 64, 48, 32, 16];

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const svg = fs.readFileSync(svgPath);
  const pngs = await Promise.all(
    SIZES.map((s) => sharp(svg, { density: 384 }).resize(s, s).png().toBuffer())
  );
  fs.writeFileSync(path.join(outDir, 'icon.png'), pngs[0]);
  fs.writeFileSync(path.join(outDir, 'icon.ico'), await pngToIco(pngs));
  console.log(`icons written to ${outDir} (${SIZES.join(', ')})`);
})().catch((e) => { console.error('build-icons failed:', e); process.exit(1); });
