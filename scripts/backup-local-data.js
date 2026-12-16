#!/usr/bin/env node
/**
 * Full export of the app's local data (cabinet, tests, chats, settings, per-user files) to a
 * backup archive OUTSIDE the app's userData folder. Run before any central-server migration
 * (checklist [0d3e9061] phase 0) so the pre-migration state can be restored if something goes wrong.
 *
 * Usage:
 *   node scripts/backup-local-data.js [outDir]
 *   node scripts/backup-local-data.js --restore <backup.zip> [--force]
 *
 * outDir defaults to %USERPROFILE%\damonix-backups (i.e. outside D:\damon-agent and outside
 * the Electron userData folder), so a backup never gets caught by project git ops or app reinstalls.
 *
 * What gets backed up (mirrors what user-store.js / index.js persist on disk):
 *   <userData>\config.json         root electron-store: auth registry + legacy owner (aminDamon) data
 *                                   (cabinet, tests, chats, settings, schedules, ...)
 *   <userData>\users\u-*.json      per-user electron-store files (same shape, isolated per account)
 *   <userData>\attachments\**      cabinet/chat file attachments referenced from the stores
 *   <userData>\agent-skills\**     installed agent skills (if any)
 *
 * No Electron dependency: userData is resolved the same way Electron does on each OS, without
 * requiring the Electron module (so this can run as a plain `node` script, e.g. in CI or a cron job).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const APP_NAME = 'damonix'; // must match package.json "name" (Electron's app.getPath('userData') folder name)
const LEGACY_APP_NAMES = ['damon-agent', 'Damon Agent']; // pre-rename folders; src/main/userdata-compat.js keeps using them

function userDataBase() {
  const plat = process.platform;
  if (plat === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  if (plat === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

function resolveUserDataDir() {
  const base = userDataBase();
  const current = path.join(base, APP_NAME);
  if (fs.existsSync(path.join(current, 'config.json'))) return current;
  for (const legacy of LEGACY_APP_NAMES) {
    const dir = path.join(base, legacy);
    if (fs.existsSync(path.join(dir, 'config.json'))) return dir;
  }
  // No data anywhere: prefer an existing legacy folder (e.g. restore target), else the new name.
  for (const legacy of LEGACY_APP_NAMES) {
    const dir = path.join(base, legacy);
    if (fs.existsSync(dir) && !fs.existsSync(current)) return dir;
  }
  return current;
}

function defaultBackupRoot() {
  return path.join(os.homedir(), 'damonix-backups');
}

/** Recursively collect files under dir, returning paths relative to dir (posix-style). */
function walk(dir, baseDir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return out;
    throw err;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(abs, baseDir));
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, abs).split(path.sep).join('/'));
    }
  }
  return out;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Build a minimal, dependency-free ZIP (store-only, no compression, no external zip binary).
 * Chosen over tar.gz so Windows users can open the backup with Explorer without extra tools.
 */
function buildZip(files /* [{ name, data }] */) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const size = data.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // flags: UTF-8 name
    localHeader.writeUInt16LE(0, 8); // method: stored
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralStart = offset;
  const centralBuf = Buffer.concat(centralParts);
  const centralSize = centralBuf.length;

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, end]);
}

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function doBackup(outDir) {
  const userDataDir = resolveUserDataDir();
  if (!fs.existsSync(userDataDir)) {
    console.error(`No userData folder found at ${userDataDir}. Nothing to back up.`);
    process.exit(1);
  }

  const INCLUDE = ['config.json', 'users', 'attachments', 'agent-skills'];
  const files = [];
  const manifest = { createdAt: new Date().toISOString(), userDataDir, files: [] };

  for (const entry of INCLUDE) {
    const abs = path.join(userDataDir, entry);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (stat.isFile()) {
      const data = fs.readFileSync(abs);
      files.push({ name: entry.split(path.sep).join('/'), data });
      manifest.files.push({ path: entry, sha256: sha256(data), bytes: data.length });
    } else if (stat.isDirectory()) {
      for (const rel of walk(abs, userDataDir)) {
        const data = fs.readFileSync(path.join(userDataDir, rel));
        files.push({ name: rel, data });
        manifest.files.push({ path: rel, sha256: sha256(data), bytes: data.length });
      }
    }
  }

  if (files.length === 0) {
    console.error('Found the userData folder but no backupable files inside it (config.json / users / attachments / agent-skills).');
    process.exit(1);
  }

  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  files.push({ name: 'backup-manifest.json', data: manifestBuf });

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(outDir, `damonix-backup-${stamp}.zip`);
  const zipBuf = buildZip(files);
  fs.writeFileSync(outPath, zipBuf);

  console.log(`Backup written: ${outPath}`);
  console.log(`  ${files.length - 1} data file(s), ${Math.round(zipBuf.length / 1024)} KB total`);
  console.log(`  source: ${userDataDir}`);
  console.log('Verify integrity any time with: node scripts/backup-local-data.js --verify "' + outPath + '"');
  return outPath;
}

/** Minimal ZIP reader (store-only entries, matches buildZip's format) for --restore / --verify. */
function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const eocdSig = 0x06054b50;
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === eocdSig) { eocdOffset = i; break; }
  }
  if (eocdOffset === -1) throw new Error('Not a valid zip file (no end-of-central-directory record found)');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralStart = buf.readUInt32LE(eocdOffset + 16);

  const entries = [];
  let p = centralStart;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt central directory');
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    entries.push({ name, crc, size, localOffset });
    p += 46 + nameLen;
  }

  for (const entry of entries) {
    const lp = entry.localOffset;
    const lNameLen = buf.readUInt16LE(lp + 26);
    const lExtraLen = buf.readUInt16LE(lp + 28);
    const dataStart = lp + 30 + lNameLen + lExtraLen;
    entry.data = buf.slice(dataStart, dataStart + entry.size);
  }
  return entries;
}

function doVerify(zipPath) {
  const entries = readZipEntries(zipPath);
  let bad = 0;
  for (const e of entries) {
    const actual = crc32(e.data);
    if (actual !== e.crc) { console.error(`CRC mismatch: ${e.name}`); bad++; }
  }
  console.log(`${entries.length} entries checked, ${bad} corrupt.`);
  if (bad > 0) process.exit(1);
  console.log('Backup integrity OK.');
}

const RESTORE_TOP_LEVEL = ['config.json', 'users', 'attachments', 'agent-skills'];

/**
 * Validate a zip entry name and resolve it to a path guaranteed to stay inside userDataDir.
 * Mirrors the containment check in src/main/fs-guard.js (resolveInProject): reject absolute
 * paths, drive letters, NUL bytes, backslashes (zip names are always '/'-separated; a literal
 * backslash would be treated as a literal character on POSIX but a separator on Windows, so it
 * is rejected outright) and any real '..' segment, then re-check the resolved path is inside
 * the root (defends against TOCTOU/symlink tricks, not just string-level '..').
 */
function safeEntryDest(userDataDir, name) {
  if (typeof name !== 'string' || !name || name.length > 1024 || name.includes('\0')) {
    throw new Error(`Refusing to restore: invalid entry name ${JSON.stringify(name)}.`);
  }
  if (name.includes('\\')) {
    throw new Error(`Refusing to restore: entry name contains a backslash: ${JSON.stringify(name)}.`);
  }
  if (path.posix.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`Refusing to restore: absolute/drive path in entry name: ${JSON.stringify(name)}.`);
  }
  const segments = name.split('/');
  for (const seg of segments) {
    if (seg === '..') throw new Error(`Refusing to restore: '..' segment in entry name: ${JSON.stringify(name)}.`);
    if (seg === '' || seg === '.') throw new Error(`Refusing to restore: invalid path segment in entry name: ${JSON.stringify(name)}.`);
  }

  const root = path.resolve(userDataDir);
  const dest = path.resolve(root, ...segments);
  const rel = path.relative(root, dest);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing to restore: entry resolves outside userData: ${JSON.stringify(name)}.`);
  }
  return dest;
}

function clearRestoreTargets(userDataDir) {
  for (const entry of RESTORE_TOP_LEVEL) {
    const abs = path.join(userDataDir, entry);
    fs.rmSync(abs, { recursive: true, force: true });
  }
}

function doRestore(zipPath, force) {
  const userDataDir = resolveUserDataDir();
  const entries = readZipEntries(zipPath).filter((e) => e.name !== 'backup-manifest.json');
  if (entries.length === 0) throw new Error('Backup archive has no data files.');

  if (fs.existsSync(userDataDir) && !force) {
    console.error(`Refusing to restore: ${userDataDir} already exists. Re-run with --force to replace its config.json / users / attachments / agent-skills with the backup's contents.`);
    console.error('(Close the app first so it is not writing to the store while you restore.)');
    process.exit(1);
  }

  for (const e of entries) {
    const actual = crc32(e.data);
    if (actual !== e.crc) throw new Error(`Refusing to restore: corrupt entry ${e.name} (CRC mismatch).`);
  }

  // Resolve and validate every destination up front, before touching disk.
  const destinations = entries.map((e) => ({ dest: safeEntryDest(userDataDir, e.name), data: e.data }));

  if (force && fs.existsSync(userDataDir)) clearRestoreTargets(userDataDir);

  for (const { dest, data } of destinations) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }

  console.log(`Restored ${entries.length} file(s) into ${userDataDir}`);
  console.log('Start the app to verify. If it was running during restore, restart it.');
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--restore') {
    const zipPath = args[1];
    const force = args.includes('--force');
    if (!zipPath) { console.error('Usage: node scripts/backup-local-data.js --restore <backup.zip> [--force]'); process.exit(1); }
    doRestore(path.resolve(zipPath), force);
    return;
  }
  if (args[0] === '--verify') {
    const zipPath = args[1];
    if (!zipPath) { console.error('Usage: node scripts/backup-local-data.js --verify <backup.zip>'); process.exit(1); }
    doVerify(path.resolve(zipPath));
    return;
  }
  const outDir = args[0] ? path.resolve(args[0]) : defaultBackupRoot();
  doBackup(outDir);
}

if (require.main === module) main();

module.exports = {
  resolveUserDataDir,
  defaultBackupRoot,
  buildZip,
  readZipEntries,
  crc32,
  safeEntryDest,
  clearRestoreTargets,
  doBackup,
  doVerify,
  doRestore,
};
