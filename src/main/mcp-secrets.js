'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Secrets the user typed for an installed MCP server (API keys / tokens named in the install record's envKeys).
 * Stored encrypted with the OS key store (Electron safeStorage: DPAPI on Windows, Keychain on macOS), one file
 * `mcp-secrets.json` = { <server name>: { <KEY>: base64(ciphertext) } }. Values never go to an agent prompt, a log or
 * an --mcp-config file: they reach only the environment of the agent processes that were granted the server
 * (install-store.js mcpEnvFor), which Claude Code expands into the server's ${...} env references.
 *
 * crypto: { isEncryptionAvailable(), encryptString(s) -> Buffer, decryptString(Buffer) -> string } (safeStorage).
 */
const MAX_VALUE = 4096;

class McpSecrets {
  constructor(file, crypto) { this.file = file; this.crypto = crypto; }

  _read() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
    } catch { return {}; }
  }

  _write(d) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  available() {
    try { return !!(this.crypto && this.crypto.isEncryptionAvailable()); } catch { return false; }
  }

  /** Merge values for one server: a non-empty string sets the key, '' or null removes it. Only `allowed` keys are kept. */
  set(name, values, allowed) {
    const entries = Object.entries(values || {}).filter(([k]) => !allowed || allowed.includes(k));
    if (!entries.length) return this.keys(name);
    if (entries.some(([, v]) => v) && !this.available()) throw new Error('Secure storage (OS key store) is not available, so the key was not saved.');
    const d = this._read();
    const cur = { ...(d[name] || {}) };
    for (const [k, v] of entries) {
      const s = v == null ? '' : String(v).trim();
      if (!s) { delete cur[k]; continue; }
      if (s.length > MAX_VALUE) throw new Error(`${k} is too long.`);
      cur[k] = this.crypto.encryptString(s).toString('base64');
    }
    if (Object.keys(cur).length) d[name] = cur; else delete d[name];
    this._write(d);
    return Object.keys(cur);
  }

  /** { KEY: value } for one server; a value that cannot be decrypted (another OS user / reinstall) is skipped. */
  get(name) {
    const cur = this._read()[name] || {};
    const out = {};
    for (const [k, v] of Object.entries(cur)) {
      try { out[k] = this.crypto.decryptString(Buffer.from(String(v), 'base64')); } catch { /* unreadable: treat as not set */ }
    }
    return out;
  }

  /** Names of the keys that are set (never the values): for the UI. */
  keys(name) { return Object.keys(this._read()[name] || {}); }

  remove(name) {
    const d = this._read();
    if (!(name in d)) return;
    delete d[name];
    this._write(d);
  }
}

module.exports = { McpSecrets };
