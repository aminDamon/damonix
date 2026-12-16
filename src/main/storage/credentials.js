// Credentials provider STUB for server-backed projects. Real Electron-side login is a later phase; until then the
// token is injected directly (tests) with set(). get(serverUrl) -> { serverUrl, token }.
const { normUrl } = require('./bindings');

class MemoryCredentials {
  constructor(initial = {}) {
    this.map = new Map();
    for (const [url, token] of Object.entries(initial)) this.set(url, token);
  }
  set(serverUrl, token) { this.map.set(normUrl(serverUrl), token); }
  clear(serverUrl) { this.map.delete(normUrl(serverUrl)); }
  async get(serverUrl) {
    const url = normUrl(serverUrl);
    const token = this.map.get(url);
    if (!token) { const e = new Error(`not signed in to ${url}`); e.code = 'NO_CREDENTIALS'; throw e; }
    return { serverUrl: url, token };
  }
}

module.exports = { MemoryCredentials };
