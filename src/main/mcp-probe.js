'use strict';
const { spawn } = require('child_process');

/**
 * Starts an installed stdio MCP server once and does the MCP handshake (initialize -> notifications/initialized ->
 * tools/list), so "installed" means "it starts and answers with its tools", not only "npm install exited 0".
 * Never throws; resolves { ok: true, tools: [names] } or { ok: false, error } and always kills the process.
 *
 * server: { command, args, env } as written to --mcp-config; "${VAR}" in env values is filled from `vars` (stored
 * secrets), exactly like Claude Code expands them for the agent. A variable without a value stays unset, and the
 * error says which one is missing.
 */
const PROBE_TIMEOUT_MS = 25000;
const PROTOCOL = '2025-06-18';

function expandEnv(env, vars) {
  const out = {};
  const missing = [];
  for (const [k, v] of Object.entries(env || {})) {
    const m = /^\$\{([A-Za-z0-9_]+)\}$/.exec(String(v));
    if (!m) { out[k] = String(v); continue; }
    if (vars && vars[m[1]]) out[k] = vars[m[1]];
    else missing.push(k);
  }
  return { env: out, missing };
}

const tail = (s, n = 3) => String(s || '').trim().split(/\r?\n/).filter(Boolean).slice(-n).join(' | ').slice(0, 400);

function probeStdio(server, { vars = {}, baseEnv = {}, timeoutMs = PROBE_TIMEOUT_MS, spawnFn = spawn } = {}) {
  return new Promise((resolve) => {
    if (!server || !server.command) { resolve({ ok: false, error: 'no command to start' }); return; }
    const { env, missing } = expandEnv(server.env, vars);
    let child;
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* closed */ }
      try { child.kill(); } catch { /* gone */ }
      const hint = missing.length && !r.ok ? ` (not set: ${missing.join(', ')})` : '';
      resolve(r.ok ? r : { ...r, error: `${r.error}${hint}` });
    };
    const timer = setTimeout(() => finish({ ok: false, error: `no answer within ${Math.round(timeoutMs / 1000)}s${stderr ? `: ${tail(stderr)}` : ''}` }), timeoutMs);
    const sendMsg = (obj) => { try { child.stdin.write(`${JSON.stringify(obj)}\n`); } catch { /* exit is reported */ } };
    try {
      child = spawnFn(server.command, server.args || [], { env: { ...baseEnv, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) { finish({ ok: false, error: err.message }); return; }
    child.on('error', (err) => finish({ ok: false, error: err.message }));
    child.on('exit', (code) => finish({ ok: false, error: `the server exited (code ${code})${stderr ? `: ${tail(stderr)}` : ''}` }));
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(-4000); });
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
      let i;
      while ((i = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, i).trim();
        stdout = stdout.slice(i + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; } // servers sometimes log to stdout: skip non-JSON lines
        if (msg.id === 1) {
          if (msg.error) { finish({ ok: false, error: `initialize failed: ${msg.error.message || 'error'}` }); return; }
          sendMsg({ jsonrpc: '2.0', method: 'notifications/initialized' });
          sendMsg({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        } else if (msg.id === 2) {
          if (msg.error) { finish({ ok: false, error: `tools/list failed: ${msg.error.message || 'error'}` }); return; }
          const tools = (msg.result && Array.isArray(msg.result.tools) ? msg.result.tools : []).map((t) => String(t && t.name)).filter(Boolean);
          finish({ ok: true, tools: tools.slice(0, 200) });
          return;
        }
      }
    });
    sendMsg({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'damonix-install-check', version: '1.0.0' } } });
  });
}

module.exports = { probeStdio, expandEnv, PROBE_TIMEOUT_MS };
