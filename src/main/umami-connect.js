'use strict';
/**
 * Umami Analytics connection for the seo and marketing agents.
 * - The user supplies their own Umami instance URL, an API token (Settings -> API Keys -> Add API Key in Umami;
 *   never a username/password) and the website id to report on.
 * - The token is encrypted with Electron safeStorage (Windows DPAPI / Credential-Manager-backed) before it touches disk.
 * - Agents never see the token directly from the renderer; it reaches them only via their own process env, set by
 *   agentEnv() when the MCP server for that agent is spawned (mirrors the email bridge's per-agent env pattern).
 */
const dns = require('dns');
const net = require('net');
const https = require('https');
const http = require('http');

function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    return true;
  }
  const low = ip.toLowerCase();
  if (low === '::1') return false;
  if (low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd')) return false;
  if (low.startsWith('::ffff:')) return isPublicIp(low.slice(7));
  return true;
}

function resolvePinned(hostname) {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
      if (err || !addrs || !addrs.length) return reject(new Error('cannot resolve host'));
      if (!addrs.every((a) => isPublicIp(a.address))) return reject(new Error('private or local addresses are not allowed'));
      resolve(addrs[0].address);
    });
  });
}

/** Pinned HTTP(S) request so the hostname cannot be swapped out between validation and the actual connection. */
async function pinnedRequest(urlStr, opts = {}, allowPrivate = false) {
  const u = new URL(urlStr);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http/https URLs are allowed');
  const ip = allowPrivate ? u.hostname : await resolvePinned(u.hostname);
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        host: ip,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + (u.search || ''),
        method: opts.method || 'GET',
        headers: { ...(opts.headers || {}), host: u.host },
        servername: u.protocol === 'https:' ? u.hostname : undefined,
        timeout: 10000,
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let body;
          try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
          resolve({ status: res.statusCode, body });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function createUmamiService({ getRecord, setRecord, safeStorage, fetchImpl }) {
  const request = fetchImpl || pinnedRequest;
  const canEncrypt = () => !!(safeStorage && safeStorage.isEncryptionAvailable());
  const seal = (obj) => safeStorage.encryptString(JSON.stringify(obj)).toString('base64');
  const unseal = (enc) => JSON.parse(safeStorage.decryptString(Buffer.from(enc, 'base64')));

  function status() {
    const r = getRecord();
    return { ok: true, connected: !!(r && r.enc), url: (r && r.url) || null, websiteId: (r && r.websiteId) || null };
  }

  async function connect({ url, token, websiteId } = {}) {
    if (!canEncrypt()) return { ok: false, error: 'Secure storage (OS encryption) is not available; refusing to store the token.' };
    url = String(url || '').trim().replace(/\/+$/, '');
    token = String(token || '').trim();
    websiteId = String(websiteId || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, error: 'Enter a valid Umami instance URL (http:// or https://).' };
    if (!token) return { ok: false, error: 'An API token is required.' };
    if (!websiteId) return { ok: false, error: 'A website id is required.' };
    let res;
    try {
      res = await request(`${url}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
      return { ok: false, error: `Could not reach ${url}: ${e.message}` };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, error: 'Umami rejected the API token.' };
    if (res.status >= 400) return { ok: false, error: `Umami API error (${res.status}).` };
    setRecord({ url, websiteId, enc: seal({ token }) });
    return status();
  }

  function disconnect() {
    setRecord(null);
    return status();
  }

  /** Env vars for an agent process whose profile has umamiMcp: true. Empty object when not connected. */
  function agentEnv() {
    const r = getRecord();
    if (!r || !r.enc || !canEncrypt()) return {};
    try {
      const { token } = unseal(r.enc);
      return { DAMON_UMAMI_URL: r.url, DAMON_UMAMI_TOKEN: token, DAMON_UMAMI_WEBSITE_ID: r.websiteId };
    } catch {
      return {};
    }
  }

  function isConnected() {
    const r = getRecord();
    return !!(r && r.enc);
  }

  return { status, connect, disconnect, agentEnv, isConnected };
}

module.exports = { createUmamiService, isPublicIp, resolvePinned, pinnedRequest };
