'use strict';

const path = require('node:path');
const { createHash } = require('node:crypto');
const { Script } = require('node:vm');
const asar = require('@electron/asar');

module.exports = function verifyAppAsar({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== 'win32') return;

  const archive = path.join(appOutDir, 'resources', 'app.asar');
  const main = path.join('src', 'main', 'index.js');
  for (const entry of asar.listPackage(archive)) {
    const name = entry.slice(1);
    if (name.split(path.sep)[0] !== 'src') continue;

    const metadata = asar.statFile(archive, name);
    if (!metadata.integrity || metadata.unpacked) continue;

    const contents = asar.extractFile(archive, name);
    const hash = createHash('sha256').update(contents).digest('hex');
    if (hash !== metadata.integrity.hash) {
      throw new Error(`app.asar integrity mismatch for ${name}. Rebuild after source edits finish.`);
    }
  }

  new Script(asar.extractFile(archive, main).toString('utf8'), { filename: main });
};
