const fs = require('fs');
const path = require('path');
const { queryCli } = require('./cli-query');
const { readAppServer } = require('./codex-runtime');

function claudeCommand(bin) {
  if (/\.[cm]?js$/i.test(bin)) return { bin: 'node', prefix: [bin] };
  if (process.platform === 'win32' && (bin === 'claude' || /(?:^|[\\/])claude\.cmd$/i.test(bin))) {
    const dirs = path.basename(bin) === bin ? (process.env.PATH || '').split(path.delimiter) : [path.dirname(bin)];
    for (const dir of dirs.filter(Boolean)) {
      const exe = path.join(dir, 'claude.exe');
      if (fs.existsSync(exe)) return { bin: exe, prefix: [] };
      if (!fs.existsSync(path.join(dir, 'claude.cmd'))) continue;
      const pkg = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
      for (const entry of ['bin/claude.exe', 'cli-wrapper.cjs', 'cli.js']) {
        const file = path.join(pkg, entry);
        if (fs.existsSync(file)) return /\.exe$/i.test(file) ? { bin: file, prefix: [] } : { bin: 'node', prefix: [file] };
      }
    }
  }
  return { bin, prefix: [] };
}

function addWindow(windows, label, used, reset) {
  if (!Number.isFinite(used) || used < 0) return;
  const date = reset == null ? NaN : new Date(reset).getTime();
  windows.push({ label, remaining: Math.max(0, 100 - used), resetsAt: Number.isFinite(date) ? date : null });
}

function claudeLimits(result) {
  const limits = result?.rate_limits;
  const windows = [];
  const labels = { five_hour: '5-hour', seven_day: 'Weekly', seven_day_opus: 'Weekly · Opus', seven_day_sonnet: 'Weekly · Sonnet', seven_day_oauth_apps: 'Weekly · OAuth apps' };
  for (const [key, label] of Object.entries(labels)) {
    const row = limits?.[key];
    addWindow(windows, label, row?.utilization, row?.resets_at);
  }
  for (const row of Array.isArray(limits?.model_scoped) ? limits.model_scoped : []) {
    if (typeof row?.display_name === 'string') addWindow(windows, 'Weekly · ' + row.display_name, row.utilization, row.resets_at);
  }
  if (limits?.extra_usage?.is_enabled) addWindow(windows, 'Monthly extra usage', limits.extra_usage.utilization);
  return { windows };
}

function durationLabel(minutes, fallback) {
  if (minutes === 10080) return 'Weekly';
  if (!Number.isFinite(minutes) || minutes <= 0) return fallback;
  if (minutes % 1440 === 0) return (minutes / 1440) + '-day';
  if (minutes % 60 === 0) return (minutes / 60) + '-hour';
  return minutes + '-minute';
}

function codexLimits(result) {
  const windows = [];
  const base = result?.rateLimits;
  const baseId = base?.limitId || 'codex';
  const buckets = { ...(base ? { [baseId]: base } : {}), ...result?.rateLimitsByLimitId };
  for (const [id, bucket] of Object.entries(buckets)) {
    for (const key of ['primary', 'secondary']) {
      const row = bucket?.[key];
      if (!row) continue;
      const label = durationLabel(row.windowDurationMins, key === 'primary' ? 'Primary limit' : 'Secondary limit');
      const name = id === 'codex' ? label : label + ' · ' + (bucket.limitName || id);
      addWindow(windows, name, row.usedPercent, Number.isFinite(row.resetsAt) ? row.resetsAt * 1000 : null);
    }
  }
  const credits = base?.credits ?? buckets.codex?.credits;
  const balance = credits?.unlimited ? 'Unlimited' : credits?.balance;
  return { windows, balance: typeof balance === 'string' && balance.trim() ? balance : null };
}

async function readAccountLimits(id, bins) {
  if (id === 'codex') {
    const result = await readAppServer(bins.codexBin || 'codex', 'account/rateLimits/read', {}, 20000);
    return codexLimits(result);
  }
  if (id !== 'claude') return { windows: [] };
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--strict-mcp-config', '--tools', '', '--setting-sources', 'user', '--settings', '{"disableAllHooks":true}'];
  const request = { type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } };
  const result = await queryCli(claudeCommand(bins.claudeBin || 'claude'), args, request, (reply, _send, finish) => {
    if (reply.type === 'control_response' && reply.response?.request_id === request.request_id) {
      finish(reply.response.subtype === 'success' ? reply.response.response : null);
    }
  }, 20000);
  return claudeLimits(result);
}

module.exports = { readAccountLimits, claudeLimits, codexLimits };
