// electron-builder.yml `win.artifactName` is win/${version}/Damonix-Setup-${version}.exe. makensis (NSIS) does not
// create missing output folders ("Can't open output file"), so create dist/win/<version> before packaging.
const fs = require('fs');
const path = require('path');
const { version } = require('../package.json');
fs.mkdirSync(path.join(__dirname, '..', 'dist', 'win', version), { recursive: true });
