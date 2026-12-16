'use strict';
/**
 * Connectors for founder employees: remote (HTTP + OAuth) MCP servers the app knows by their official address
 * (MCP_CONNECTORS: ElevenLabs, invideo). They are not npm packages, so they never go through the installer.
 *
 * A founder employee runs with --strict-mcp-config, which hides the user's own Claude Code servers. When aminDamon grants
 * a connector, the employee's --mcp-config gets the user's OWN registration of that server copied from ~/.claude.json
 * (same name + url), so Claude Code reuses the login the user already did. Only the official url is accepted.
 */
const fs = require('fs');
const path = require('path');
const { MCP_CONNECTORS } = require('../shared/constants');

/** The connector for a name / source given by aminDamon ("elevenlabs", "connector:elevenlabs"), or null. */
function connectorFor(name, source = '') {
  const pick = (s) => String(s || '').trim().toLowerCase().replace(/^connector:/, '');
  const src = pick(source);
  const n = pick(name);
  if (source && src !== 'connector' && !MCP_CONNECTORS[src]) return null; // an npm/git source: not a connector
  return MCP_CONNECTORS[src] || MCP_CONNECTORS[n] || null;
}

/** All mcpServers maps of ~/.claude.json: user scope first, then the per-folder ("local") scopes. Never throws. */
function registrations(homeDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude.json'), 'utf8'));
    return [j.mcpServers || {}, ...Object.values(j.projects || {}).map((p) => (p && p.mcpServers) || {})];
  } catch { return []; }
}

/** The user's Claude Code registration of this connector (official url only), or null. */
function registrationOf(homeDir, connector) {
  for (const servers of registrations(homeDir)) {
    const sv = servers[connector.name];
    if (sv && sv.url === connector.url && (!sv.type || sv.type === 'http')) return { ...sv, type: 'http' };
  }
  return null;
}

/** { name: config } for the connector names in `names` that the user registered; unknown / unregistered ones are skipped. */
function serversFor(homeDir, names) {
  const out = {};
  for (const n of names || []) {
    const c = MCP_CONNECTORS[n];
    const reg = c && registrationOf(homeDir, c);
    if (reg) out[c.name] = reg;
  }
  return out;
}

/** One line per connector for aminDamon's company block: name, what it does, and whether the user connected it. */
function statusLines(homeDir) {
  return Object.values(MCP_CONNECTORS).map((c) => `  - ${c.name} (${c.label}): ${c.use} — ${registrationOf(homeDir, c) ? 'CONNECTED by the user' : 'not connected yet'}`);
}

module.exports = { connectorFor, registrationOf, serversFor, statusLines, MCP_CONNECTORS };
