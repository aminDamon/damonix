'use strict';
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { commandFor } = require('./providers/codex-runtime');
const { ELEVENLABS_MCP } = require('../shared/constants');

const MCP_NAME = 'invideo';
const MCP_URL = 'https://mcp.invideo.io/mcp';
const SITE_URL = 'https://invideo.io';
const claudeAddArgs = (name, url) => ['mcp', 'add', '--transport', 'http', '--scope', 'user', name, url];
const ADD_ARGS = claudeAddArgs(MCP_NAME, MCP_URL);
const TIMEOUT_MS = 30 * 1000;
const CHECK_TIMEOUT_MS = 45 * 1000;
const BIN_RE = /^[A-Za-z0-9_.:\\/ ()-]{1,260}$/;

/** The claude binary from settings, or the plain name when it looks unsafe (it is run through a shell on Windows). */
function safeBin(bin) {
  const b = String(bin || '').trim();
  return BIN_RE.test(b) && !b.includes('..') ? b : 'claude';
}

/** On Windows the command runs through cmd.exe: wrap a path containing spaces/parentheses in double quotes. */
function quoteBin(b, platform = process.platform) {
  return platform === 'win32' && /[ ()]/.test(b) ? '"' + b + '"' : b;
}

/** Reads a user-scope server from ~/.claude.json. Never throws. */
function readRegistration(homeDir, name = MCP_NAME, url = MCP_URL) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude.json'), 'utf8'));
    const sv = j && j.mcpServers && j.mcpServers[name];
    if (!sv) return { registered: false, url: null, urlOk: false };
    return { registered: true, url: sv.url || null, urlOk: sv.url === url && (!sv.type || sv.type === 'http') };
  } catch { return { registered: false, url: null, urlOk: false }; }
}

/** Parses the "Status:" line of `claude mcp get <name>`. */
function parseStatus(out) {
  const line = String(out || '').split(/\r?\n/).find((l) => /^\s*Status:/i.test(l));
  if (!line) return { state: 'unknown', detail: '' };
  if (/needs?\s+auth/i.test(line)) return { state: 'needs-auth', detail: line.trim() };
  if (/fail|✗|error/i.test(line)) return { state: 'failed', detail: line.trim() };
  if (/connected|✓/i.test(line)) return { state: 'connected', detail: line.trim() };
  return { state: 'unknown', detail: line.trim() };
}

// Only the main process supplies the fixed server name, endpoint and site. The provider owns OAuth.
function createVideoMcp(name, url, site, { homeDir, getClaudeBin = () => 'claude', getCodexBin = () => 'codex', getProvider = () => 'claude', openExternal, onRegistered = () => {}, platform = process.platform, exec = execFile, launch = spawn } = {}) {
  const bin = () => safeBin(getClaudeBin());
  // Always resolves: spawn can also throw synchronously (e.g. when Windows is out of memory).
  const run = (file, args, options) => new Promise((resolve) => {
    const done = (err, stdout, stderr) => resolve({ err, out: String(stdout || ''), errOut: String(stderr || '') });
    try { exec(file, args, options, done); } catch (err) { done(err); }
  });

  const runClaude = (args, timeout) => run(quoteBin(bin(), platform), args, { timeout, windowsHide: true, shell: platform === 'win32' });

  const runCodex = (args, timeout = TIMEOUT_MS) => {
    const cli = commandFor(getCodexBin() || 'codex');
    return run(cli.bin, [...cli.prefix, 'mcp', ...args], { timeout, windowsHide: true });
  };

  async function codexStatus() {
    const { err, out } = await runCodex(['list', '--json']); // probes each server's auth: takes several seconds
    let server;
    try {
      if (err) throw err;
      server = JSON.parse(out).find((entry) => entry.name === name);
    } catch {
      return { provider: 'codex', registered: false, url: null, urlOk: false, state: 'unknown', error: 'Could not read the Codex MCP configuration.' };
    }
    const registeredUrl = server?.transport?.url || null;
    const auth = String(server?.auth_status || '').replace(/_/g, '').toLowerCase();
    const state = ['oauth', 'bearertoken'].includes(auth) ? 'connected' : auth === 'notloggedin' ? 'needs-auth' : 'unknown';
    const urlOk = registeredUrl === url;
    return { provider: 'codex', registered: !!server, url: registeredUrl, urlOk, state: server?.enabled === false ? 'failed' : urlOk ? state : 'unknown' };
  }

  const claudeStatus = () => readRegistration(homeDir, name, url);
  const unsupported = { ok: false, error: `Switch to Claude Code or Codex to connect ${name}.` };
  const status = () => {
    const provider = getProvider();
    if (provider === 'codex') return codexStatus();
    if (provider === 'claude') return claudeStatus();
    return { provider, registered: false, unsupported: true, error: unsupported.error };
  };

  async function check() {
    const st = await status();
    if (st.provider === 'codex' || st.unsupported) return st;
    if (!st.urlOk) return { ...st, state: 'unknown', detail: '' };
    // `get` health-checks only this server. `list` checks every configured one and can outlast the timeout.
    const r = await runClaude(['mcp', 'get', name], CHECK_TIMEOUT_MS);
    const health = parseStatus(r.out);
    if (health.state === 'unknown') {
      const reason = r.err?.killed ? 'timed out' : 'did not return a login state';
      const tail = r.errOut.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 200);
      const error = `The ${name} login check ${reason}. Press Refresh to try again.${tail ? ` (${tail})` : ''}`;
      return { ...st, ...health, detail: health.detail || 'claude mcp get failed', error };
    }
    if (health.state === 'connected') onRegistered(name);
    return { ...st, ...health };
  }

  async function register() {
    const st = await status();
    if (st.error) return { ok: false, error: st.error };
    const codex = st.provider === 'codex';
    if (st.urlOk) {
      if (codex) return { ok: true, already: true, status: st };
      onRegistered(name);
      return { ok: true, already: true };
    }
    if (st.registered && !st.urlOk) {
      // Never silently replace a server the user configured under the same name with another URL.
      return { ok: false, error: `A server named "${name}" already exists with a different configuration. Remove it first.` };
    }
    if (codex) {
      const r = await runCodex(['add', name, '--url', url]);
      // Codex can save the configuration before attempting OAuth. Check the saved
      // URL even if add exits with an error or times out while waiting for login.
      const saved = await codexStatus();
      if (saved.urlOk) return { ok: true, already: false, status: saved };
      return { ok: false, error: saved.error || (r.err?.killed
        ? `Codex timed out before the ${name} registration could be verified. Refresh to check its status.`
        : `Codex did not save the official ${name} MCP address. Check that its configuration is writable, then try again.`) };
    }
    const r = await runClaude(claudeAddArgs(name, url), TIMEOUT_MS);
    if (!claudeStatus().urlOk) {
      const msg = (r.errOut || r.out || (r.err && r.err.message) || '').trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 300);
      return { ok: false, error: msg || `Could not register the ${name} MCP server with Claude Code.` };
    }
    onRegistered(name);
    return { ok: true, already: false };
  }

  /** Opens an interactive Claude Code terminal on /mcp; Claude Code itself opens the browser for the OAuth step. */
  function authorize() {
    const provider = getProvider();
    if (provider === 'codex') return authorizeCodex();
    if (provider !== 'claude') return unsupported;
    if (!claudeStatus().urlOk) return { ok: false, error: `Register the official ${name} server first.` };
    if (platform !== 'win32') return { ok: false, manual: true, error: `Open a terminal, run "claude", then type /mcp and choose ${name}.` };
    try {
      // Verbatim args, built by hand: inner `/s /k ""<bin>" /mcp"` makes cmd strip only the outer quote pair, so a bin path with spaces works.
      const p = launch('cmd.exe', ['/d', '/c', 'start', '""', 'cmd.exe', '/d', '/s', '/k', '"' + '"' + bin() + '" /mcp"'], { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true });
      if (p && p.unref) p.unref();
      if (p && p.on) p.on('error', () => {});
      return { ok: true };
    } catch (e) { return { ok: false, manual: true, error: 'Could not open a terminal: ' + e.message }; }
  }

  async function authorizeCodex() {
    if (!(await codexStatus()).urlOk) return { ok: false, error: `Register the official ${name} server first.` };
    const r = await runCodex(['login', name], 180000);
    return r.err
      ? { ok: false, error: `Codex could not complete ${name} login.` }
      : { ok: true, provider: 'codex' };
  }

  async function openSite() {
    try { await openExternal(site); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  }

  return { status, check, register, authorize, openSite };
}

const createInvideoMcp = (options) => createVideoMcp(MCP_NAME, MCP_URL, SITE_URL, options);
const createElevenLabsMcp = (options) => createVideoMcp(ELEVENLABS_MCP.name, ELEVENLABS_MCP.url, ELEVENLABS_MCP.site, options);

// Any approved remote MCP server (install-store "url:" source) uses the same register / check / login path.
const createRemoteMcp = (name, url, options) => createVideoMcp(name, url, url, options);

module.exports = { createInvideoMcp, createElevenLabsMcp, createRemoteMcp, safeBin, quoteBin, BIN_RE, readRegistration, parseStatus, MCP_NAME, MCP_URL, SITE_URL, ADD_ARGS };
