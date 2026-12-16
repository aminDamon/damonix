'use strict';
/**
 * Stock media + captions connection for the video agent.
 * - The user supplies their own API keys (Pexels, Pixabay, Freesound, ElevenLabs); each is optional.
 * - Keys are encrypted with Electron safeStorage before they touch disk and never leave the main process.
 * - The agent reaches the tools through a local bridge (127.0.0.1, random port, per-run bearer token passed only to
 *   the video process env), forwarded by the damon_media MCP server (backend/stock/damon-media-mcp.js).
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const { createMediaTools } = require('./media-tools');

const PROVIDERS = {
  pexels: { label: 'Pexels', site: 'https://www.pexels.com/api/' },
  pixabay: { label: 'Pixabay', site: 'https://pixabay.com/api/docs/' },
  freesound: { label: 'Freesound', site: 'https://freesound.org/apiv2/apply/' },
  elevenlabs: { label: 'ElevenLabs', site: 'https://elevenlabs.io/app/settings/api-keys' },
};
const KEY_RE = /^[A-Za-z0-9_-]{10,200}$/;
const VERIFY_TIMEOUT_MS = 15 * 1000;

// One cheap authenticated request per stock provider. ElevenLabs keys can be limited to speech-to-text only, so there
// is no harmless call that every valid key may make: it is checked on first use.
const VERIFY = {
  pexels: (key) => ['https://api.pexels.com/v1/search?query=nature&per_page=1', { Authorization: key }, [401, 403]],
  pixabay: (key) => [`https://pixabay.com/api/?${new URLSearchParams({ key, q: 'nature', per_page: '3' })}`, {}, [400, 401, 403]],
  freesound: (key) => ['https://freesound.org/apiv2/search/?query=rain&page_size=1&fields=id', { Authorization: `Token ${key}` }, [401, 403]],
};

function createMediaService({ getRecord, setRecord, safeStorage, fetchImpl = fetch, isProjectRoot }) {
  let bridge = null;
  const canEncrypt = () => !!(safeStorage && safeStorage.isEncryptionAvailable());

  /** { provider: key } decrypted; {} when nothing is saved or it cannot be read. */
  function keys() {
    const r = getRecord();
    if (!r || !r.enc || !canEncrypt()) return {};
    try { return JSON.parse(safeStorage.decryptString(Buffer.from(r.enc, 'base64'))); } catch { return {}; }
  }
  function writeKeys(next) {
    setRecord(Object.keys(next).length ? { enc: safeStorage.encryptString(JSON.stringify(next)).toString('base64') } : null);
  }

  function status() {
    const k = keys();
    return { ok: true, providers: Object.fromEntries(Object.keys(PROVIDERS).map((p) => [p, !!k[p]])) };
  }
  const hasKeys = () => Object.keys(keys()).length > 0;

  async function saveKey({ provider, key } = {}) {
    if (!Object.prototype.hasOwnProperty.call(PROVIDERS, provider)) return { ok: false, error: 'Unknown provider.' };
    if (!canEncrypt()) return { ok: false, error: 'Secure storage (OS encryption) is not available; refusing to store the key.' };
    const value = String(key || '').trim();
    if (!KEY_RE.test(value)) return { ok: false, error: 'This does not look like an API key.' };
    let warning = null;
    if (VERIFY[provider]) {
      const [url, headers, rejected] = VERIFY[provider](value);
      try {
        const res = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS) });
        if (rejected.includes(res.status)) return { ok: false, error: `${PROVIDERS[provider].label} rejected this API key.` };
        if (!res.ok) warning = `Saved, but ${PROVIDERS[provider].label} answered HTTP ${res.status}, so the key is not verified.`;
      } catch {
        warning = `Saved, but ${PROVIDERS[provider].label} could not be reached, so the key is not verified.`;
      }
    }
    writeKeys({ ...keys(), [provider]: value });
    return { ...status(), ...(warning ? { warning } : {}) };
  }

  function removeKey({ provider } = {}) {
    if (!Object.prototype.hasOwnProperty.call(PROVIDERS, provider)) return { ok: false, error: 'Unknown provider.' };
    const next = keys();
    delete next[provider];
    if (canEncrypt()) writeKeys(next);
    return status();
  }

  const tools = createMediaTools({ getKey: (p) => keys()[p] || null, fetchImpl });
  const ACTIONS = { stock_search: (args) => tools.search(args), stock_download: tools.download, transcribe_audio: tools.transcribe };

  async function runTool(action, args, root) {
    let real = null;
    try { real = fs.realpathSync.native(String(root || '')); } catch { /* refused below */ }
    if (!root || !real || !isProjectRoot(real)) return { ok: false, code: 'UNKNOWN_ROOT', error: 'This folder is not an open Damonix project.' };
    try { return await ACTIONS[action](args || {}, real); } catch (e) { return { ok: false, code: e.code || 'ERROR', error: e.message }; }
  }

  function startBridge() {
    if (bridge) return Promise.resolve(bridge);
    const token = crypto.randomBytes(32).toString('base64url');
    const server = http.createServer((req, res) => {
      const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
      const port = server.address().port;
      const a = Buffer.from(String(req.headers.authorization || '')), b = Buffer.from(`Bearer ${token}`);
      if (req.headers.host !== `127.0.0.1:${port}` || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return reply(401, { ok: false, error: 'Unauthorized.' });
      const action = req.method === 'POST' && req.url.startsWith('/media/') ? req.url.slice(7).split('?')[0] : '';
      if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return reply(404, { ok: false, error: 'Unknown action.' });
      const chunks = [];
      let size = 0;
      req.on('data', (c) => { size += c.length; if (size > 20000) req.destroy(); else chunks.push(c); });
      req.on('end', async () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return reply(400, { ok: false, error: 'Invalid JSON.' }); }
        reply(200, await runTool(action, body && body.args, body && body.root));
      });
    });
    return new Promise((resolve) => {
      server.on('error', () => resolve(null));
      server.listen(0, '127.0.0.1', () => { bridge = { server, port: server.address().port, token }; resolve(bridge); });
    });
  }

  /** Env vars for the video process: the bridge address only, never a provider key. */
  function agentEnv() {
    return bridge && hasKeys() ? { DAMON_MEDIA_URL: `http://127.0.0.1:${bridge.port}/media`, DAMON_MEDIA_TOKEN: bridge.token } : {};
  }

  function stop() { try { bridge && bridge.server.close(); } catch { /* ignore */ } bridge = null; }

  return { status, saveKey, removeKey, hasKeys, runTool, startBridge, agentEnv, stop };
}

module.exports = { createMediaService, PROVIDERS };
