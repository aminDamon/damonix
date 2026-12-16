'use strict';
/**
 * Certificate pinning for the Damon server while it has no domain (docs/logic/server/server.md "Deploy").
 *
 * The server serves a self-signed certificate with its IP in the SAN. For the pinned origin the app trusts ONLY
 * that certificate (`ca: [PEM]`, so no system CA is accepted for it) and still verifies the IP against the SAN.
 * Any other origin (the loopback dev server, a test server) goes through plain `fetch` / `ws` untouched.
 *
 * Moving to a real domain later: set PUBLIC_SERVER_URL to the https:// domain, drop PINNED_SERVER and this module's
 * `ca` handling; the system CA store is then used as usual.
 *
 * Renewal: the cert is valid until 2031-11-19; replacing it means shipping an updated PEM below with a new app build.
 */
const https = require('https');

// [FREE-BUILD] The real server origin and its pinned certificate were removed from the open-source code (sharing and
// licensing are off, so nothing connects here). To run your own Damon server, set your https origin and its PEM.
const PINNED_SERVER = {
  origin: 'https://damon-server.invalid:4180',
  certPem: '',
};

const REQUEST_TIMEOUT_MS = 20000;

function originOf(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

/** createPinnedTransport({ origin, certPem }) -> { fetch, wsOptions(url), appliesTo(url) }. Injectable for tests. */
function createPinnedTransport({ origin = PINNED_SERVER.origin, certPem = PINNED_SERVER.certPem } = {}) {
  const pinnedOrigin = originOf(origin);
  const appliesTo = (url) => !!pinnedOrigin && originOf(String(url)) === pinnedOrigin;
  let agent = null;
  const getAgent = () => agent || (agent = new https.Agent({ ca: [certPem], keepAlive: true }));

  /** fetch-compatible subset (status, ok, headers.get, json, text) used by ServerClient / server-link. */
  function pinnedFetch(url, init = {}) {
    if (!appliesTo(url)) return globalThis.fetch(url, init);
    return new Promise((resolve, reject) => {
      const body = init.body == null ? null : Buffer.from(String(init.body));
      const headers = { ...(init.headers || {}) };
      if (body) headers['content-length'] = String(body.length);
      const req = https.request(url, { method: init.method || 'GET', headers, agent: getAgent(), rejectUnauthorized: true }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            ok: res.statusCode >= 200 && res.statusCode < 300,
            headers: { get: (k) => { const v = res.headers[String(k).toLowerCase()]; return Array.isArray(v) ? v.join(', ') : (v == null ? null : v); } },
            text: async () => text,
            json: async () => JSON.parse(text),
          });
        });
      });
      req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('request to the Damon server timed out')));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }

  /** Options for `new (require('ws'))(url, opts)`: the pinned cert as the only CA when the url is the pinned origin. */
  const wsOptions = (url) => (appliesTo(url) ? { ca: [certPem], handshakeTimeout: REQUEST_TIMEOUT_MS } : { handshakeTimeout: REQUEST_TIMEOUT_MS });

  return { fetch: pinnedFetch, wsOptions, appliesTo };
}

const defaultTransport = createPinnedTransport();

/** `new PinnedWebSocket(url)`: ws client (the `ws` package) with the pin applied; same event API as the browser WebSocket. */
function PinnedWebSocket(url) {
  const WS = require('ws');
  return new WS(url, defaultTransport.wsOptions(String(url).replace(/^ws/i, 'http')));
}

module.exports = {
  PINNED_SERVER,
  PINNED_SERVER_URL: PINNED_SERVER.origin,
  createPinnedTransport,
  pinnedFetch: defaultTransport.fetch,
  PinnedWebSocket,
};
