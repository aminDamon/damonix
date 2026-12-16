'use strict';
// Rename compatibility (damon-agent -> damonix).
// Electron derives the userData folder from the app name, so renaming the package would silently point the app at an
// empty folder and hide every existing account, chat, cabinet and license. This picks the folder that really holds the
// user's data: the new one when it has data, else a legacy one that has data, else the new name (fresh install).
const fs = require('fs');
const path = require('path');

const NEW_NAME = 'damonix';
const LEGACY_NAMES = ['damon-agent', 'Damon Agent'];
const MARKER = 'config.json'; // root electron-store file; present once the app has ever stored anything

function hasData(dir) {
  try { return fs.existsSync(path.join(dir, MARKER)); } catch { return false; }
}

/** @returns {string|null} legacy userData dir to keep using, or null when the default (new-name) dir should be used. */
function resolveLegacyUserData(appDataDir, { newName = NEW_NAME, legacyNames = LEGACY_NAMES } = {}) {
  if (!appDataDir) return null;
  if (hasData(path.join(appDataDir, newName))) return null;
  for (const legacy of legacyNames) {
    const dir = path.join(appDataDir, legacy);
    if (hasData(dir)) return dir;
  }
  return null;
}

/** Call once, early in the main process, before anything reads app.getPath('userData'). */
function applyUserDataCompat(app) {
  try {
    const legacy = resolveLegacyUserData(app.getPath('appData'));
    if (legacy) app.setPath('userData', legacy);
    return legacy;
  } catch (err) {
    console.warn('[userdata-compat] failed:', err.message);
    return null;
  }
}

module.exports = { resolveLegacyUserData, applyUserDataCompat, NEW_NAME, LEGACY_NAMES };
