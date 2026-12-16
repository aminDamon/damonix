const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_TAIL_BYTES = 2 * 1024 * 1024;

/** Read only the local rollout belonging to this Codex thread. */
function readCodexContext(threadId, home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  if (!/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[\da-f]{4}-[\da-f]{12}$/i.test(threadId || '')) return {};
  // Codex uses UUIDv7. The rollout directory is dated in local time.
  const timestamp = Number.parseInt(threadId.slice(0, 13).replace('-', ''), 16);
  for (const offset of [0, -1, 1]) {
    const d = new Date(timestamp);
    d.setDate(d.getDate() + offset);
    const dir = path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    try {
      const name = fs.readdirSync(dir).find((file) => file.endsWith(`-${threadId}.jsonl`));
      if (name) return readTail(path.join(dir, name));
    } catch { /* optional local telemetry */ }
  }
  return {};
}

function readTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const bytes = Buffer.alloc(Math.min(size, MAX_TAIL_BYTES));
    const read = fs.readSync(fd, bytes, 0, bytes.length, size - bytes.length);
    const lines = bytes.toString('utf8', 0, read).split('\n');
    const meta = {};
    let currentTurn = true;
    for (let i = lines.length - 1; i >= 0; i--) {
      // Tool output can dominate a rollout. Only decode records that carry telemetry.
      if (!/"(?:turn_context|token_count|task_started|ContextCompaction|compacted)"/.test(lines[i])) continue;
      let record;
      try { record = JSON.parse(lines[i]); } catch { continue; }
      const p = record?.payload;
      if (!meta.model && record?.type === 'turn_context' && typeof p?.model === 'string') {
        meta.model = p.model;
      }
      if (currentTurn && !meta.compactedAt && (record?.type === 'compacted' ||
          (record?.type === 'event_msg' && p?.type === 'item_completed' && p.item?.type === 'ContextCompaction'))) {
        meta.compactedAt = record.timestamp;
      }
      if (record?.type === 'event_msg' && p?.type === 'token_count') {
        const info = p.info;
        const tokens = info?.last_token_usage?.total_tokens;
        const window = info?.model_context_window;
        if (!meta.context && Number.isFinite(tokens) && tokens > 0) meta.context = tokens;
        if (!meta.window && Number.isFinite(window) && window > 0) meta.window = window;
        const total = info?.total_token_usage;
        if (!meta.totalUsage && Number.isFinite(total?.input_tokens) && Number.isFinite(total.output_tokens)) meta.totalUsage = total;
      }
      if (record?.type === 'event_msg' && p?.type === 'task_started') currentTurn = false;
      if (!currentTurn && meta.context && meta.model) break;
    }
    return meta;
  } finally { fs.closeSync(fd); }
}

module.exports = { readCodexContext };
