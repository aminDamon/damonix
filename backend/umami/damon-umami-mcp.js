#!/usr/bin/env node
'use strict';
/**
 * Minimal stdio MCP server exposing Umami Analytics as dedicated tools (no Bash needed, so the agent never has to
 * touch DAMON_UMAMI_TOKEN). Reads DAMON_UMAMI_URL / DAMON_UMAMI_TOKEN / DAMON_UMAMI_WEBSITE_ID from its own environment.
 * Newline-delimited JSON-RPC 2.0, no dependencies. Run with ELECTRON_RUN_AS_NODE=1 under Electron.
 *
 * Umami's API is a plain token: POST /api/auth/login once to get it (done by src/main/umami-connect.js at connect
 * time), then every later call sends it as "Authorization: Bearer <token>". This server never logs in itself.
 *
 * DNS-rebinding protection: the host is resolved once per request and every connection (including any redirect) is
 * made to that pinned IP literal, never re-resolving the name mid-request (same approach as damon_scrape.py /
 * damon-email-mcp.js's bridge, adapted here because the Umami URL is user-supplied and may be self-hosted).
 */
const https = require('https');
const http = require('http');
const dns = require('dns');
const net = require('net');
const { buildCampaignReport } = require('./campaign-report');

const RANGE = {
  type: 'object',
  properties: {
    startAt: { type: 'string', description: 'ISO date/time, start of range' },
    endAt: { type: 'string', description: 'ISO date/time, end of range' },
  },
  required: ['startAt', 'endAt'],
};

const TOOLS = [
  { name: 'umami_stats', description: 'Summary metrics (visits, pageviews, bounce rate, avg duration) for a date range.', inputSchema: RANGE, route: 'stats' },
  { name: 'umami_pageviews', description: 'Pageview time series for a date range.', inputSchema: RANGE, route: 'pageviews' },
  { name: 'umami_top_pages', description: 'Top URLs by pageviews for a date range.', inputSchema: RANGE, route: 'top_pages' },
  { name: 'umami_referrers', description: 'Top referrer sources for a date range.', inputSchema: RANGE, route: 'referrers' },
  { name: 'umami_events', description: 'Custom event counts (e.g. CTA clicks) for a date range.', inputSchema: RANGE, route: 'events' },
  {
    name: 'umami_campaign_report',
    description: 'Standard campaign report: snapshot before vs after the campaign launch, traffic sources, CTA click events and conversion-rate change. Returns JSON plus a "markdown" field you can save as a .md file under marketing/reports/.',
    inputSchema: {
      type: 'object',
      properties: {
        campaign: { type: 'string', description: 'Campaign name' },
        startAt: { type: 'string', description: 'ISO date/time of the campaign launch (the baseline is the period right before it)' },
        endAt: { type: 'string', description: 'ISO date/time end of the campaign (default: now)' },
        baselineDays: { type: 'number', description: 'Length of the before period in days (default: same length as the campaign, max 90)' },
        ctaEvents: { type: 'array', items: { type: 'string' }, description: 'Umami custom event names that are CTA clicks (default: top events)' },
        conversionEvents: { type: 'array', items: { type: 'string' }, description: 'Umami custom event names that count as a conversion (signup, purchase, ...)' },
      },
      required: ['campaign', 'startAt'],
    },
    handler: (args) => buildCampaignReport((route, range) => callApi(route, range), args),
  },
];

function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10) return false;
    if (a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 0) return false;
    if (a >= 224) return false; // multicast/reserved
    return true;
  }
  const low = ip.toLowerCase();
  if (low === '::1') return false;
  if (low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd')) return false; // link-local / unique-local
  if (low.startsWith('::ffff:')) return isPublicIp(low.slice(7)); // ipv4-mapped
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

/** Fetch with the resolved host pinned to its validated IP (one hop; Umami's own API has no redirects to chase). */
async function pinnedFetch(urlStr, opts) {
  const u = new URL(urlStr);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http/https URLs are allowed');
  const allowLocal = process.env.DAMON_UMAMI_ALLOW_PRIVATE === '1';
  const ip = allowLocal ? u.hostname : await resolvePinned(u.hostname);
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        host: ip,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + (u.search || ''),
        method: opts.method || 'GET',
        headers: { ...(opts.headers || {}), host: u.host },
        servername: u.protocol === 'https:' ? u.hostname : undefined, // TLS still verifies against the hostname, not the IP
        timeout: 15000,
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; if (raw.length > 2 * 1024 * 1024) req.destroy(); });
        res.on('end', () => {
          let body;
          try { body = raw ? JSON.parse(raw) : {}; } catch { body = { raw }; }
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

function missingEnv() {
  const url = process.env.DAMON_UMAMI_URL;
  const token = process.env.DAMON_UMAMI_TOKEN;
  if (!url || !token) return 'Umami is not connected in this session. Connect it from Settings or Clear context and retry.';
  return null;
}

async function callApi(route, args) {
  const err = missingEnv();
  if (err) return { ok: false, code: 'NOT_CONNECTED', error: err };
  const url = process.env.DAMON_UMAMI_URL.replace(/\/+$/, '');
  const token = process.env.DAMON_UMAMI_TOKEN;
  const websiteId = process.env.DAMON_UMAMI_WEBSITE_ID || (args && args.websiteId);
  if (!websiteId) return { ok: false, code: 'NO_WEBSITE', error: 'No Umami website id is configured for this project.' };
  const startAt = Date.parse(args && args.startAt);
  const endAt = Date.parse(args && args.endAt);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) return { ok: false, code: 'BAD_RANGE', error: 'startAt and endAt must be valid ISO date strings.' };

  const q = new URLSearchParams({ startAt: String(startAt), endAt: String(endAt) });
  const PATHS = {
    stats: `/api/websites/${websiteId}/stats?${q}`,
    pageviews: `/api/websites/${websiteId}/pageviews?${q}`,
    top_pages: `/api/websites/${websiteId}/metrics?${new URLSearchParams({ ...Object.fromEntries(q), type: 'url' })}`,
    referrers: `/api/websites/${websiteId}/metrics?${new URLSearchParams({ ...Object.fromEntries(q), type: 'referrer' })}`,
    events: `/api/websites/${websiteId}/metrics?${new URLSearchParams({ ...Object.fromEntries(q), type: 'event' })}`,
  };
  const path = PATHS[route];
  if (!path) return { ok: false, code: 'BAD_ROUTE', error: 'Unknown Umami route.' };
  try {
    const res = await pinnedFetch(url + path, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) return { ok: false, code: 'UNAUTHORIZED', error: 'Umami rejected the API token.' };
    if (res.status >= 400) return { ok: false, code: 'HTTP_' + res.status, error: `Umami API error (${res.status})` };
    return { ok: true, data: res.body };
  } catch (e) {
    return { ok: false, code: 'NETWORK', error: e.message };
  }
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'damon-umami', version: '1.0.0' } } });
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ route, handler, ...t }) => t) } });
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === (params && params.name));
    if (!tool) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } });
    const r = tool.handler ? await tool.handler(params.arguments) : await callApi(tool.route, params.arguments);
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r) }], isError: r && r.ok === false } });
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
}

let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf8');
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)).catch(() => {}); } catch { /* ignore malformed */ }
  }
});
process.stdin.on('end', () => process.exit(0));

module.exports = { isPublicIp, resolvePinned };
