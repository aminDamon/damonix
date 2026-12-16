const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const MAX_CMD_CHARS = 2000;
const MAX_OUT_CHARS = 4000;
const MAX_PER_TASK = 200;

const clip = (s, n) => (s.length > n ? { text: s.slice(0, n), cut: true } : { text: s, cut: false });

/** A shell tool_use block -> command description, or null when it is not a shell command. */
function extractCommand(block) {
  if (!block || block.type !== 'tool_use' || !SHELL_TOOLS.has(block.name) || !block.id) return null;
  const inp = block.input || {};
  if (typeof inp.command !== 'string' || !inp.command.trim()) return null;
  const c = clip(inp.command, MAX_CMD_CHARS);
  return {
    toolUseId: block.id,
    tool: block.name,
    command: c.text,
    commandTruncated: c.cut,
    description: typeof inp.description === 'string' ? inp.description.slice(0, 300) : '',
    background: !!inp.run_in_background,
  };
}

/**
 * Tracks the shell commands agents run, per task: `running` until the tool_result arrives, then `done` or
 * `failed` with the (clipped) output. `onUpdate(record)` fires after every change.
 */
class CommandTracker {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.cmds = new Map(); // `${sessionId}::${taskId}::${toolUseId}` -> record
    this.byTool = new Map(); // toolUseId -> key
  }

  add({ sessionId, taskId, agent, cancelScope }, cmd) {
    const prefix = `${sessionId}::${taskId}::`;
    const key = prefix + cmd.toolUseId;
    if (this.cmds.has(key)) return;
    const rec = { id: cmd.toolUseId, sessionId, taskId, agent, cancelScope, ...cmd, status: 'running', output: '', outputTruncated: false, startedAt: Date.now(), updatedAt: Date.now() };
    this.cmds.set(key, rec);
    this.byTool.set(cmd.toolUseId, key);
    // keep memory bounded: drop the oldest finished commands of this task
    const mine = [...this.cmds.entries()].filter(([k, r]) => k.startsWith(prefix) && r.status !== 'running');
    if (mine.length > MAX_PER_TASK) mine.slice(0, mine.length - MAX_PER_TASK).forEach(([k, r]) => { this.cmds.delete(k); this.byTool.delete(r.toolUseId); });
    this.onUpdate({ ...rec });
  }

  get(sessionId, taskId, id) {
    return this.cmds.get(`${sessionId}::${taskId}::${id}`);
  }

  stop(rec, status, output) {
    if (rec.status !== 'running') return;
    this.byTool.delete(rec.toolUseId);
    Object.assign(rec, { status, output, finishedAt: Date.now() });
    rec.updatedAt = rec.finishedAt;
    this.onUpdate({ ...rec });
  }

  stopAgent(sessionId, taskId, agent, prefix, selected) {
    for (const rec of this.cmds.values()) {
      if (rec.sessionId !== sessionId || rec.taskId !== taskId || rec.agent !== agent || !rec.id.startsWith(prefix)) continue;
      const cancelled = rec === selected;
      this.stop(rec, cancelled ? 'cancelled' : 'failed', cancelled ? 'Cancelled by the user.' : 'Agent execution ended before a command result arrived.');
    }
  }

  resolve(results) {
    for (const r of results) {
      const key = this.byTool.get(r.toolUseId);
      const rec = key && this.cmds.get(key);
      if (!rec) continue;
      this.byTool.delete(r.toolUseId);
      const o = clip(r.text || '', MAX_OUT_CHARS);
      rec.status = r.isError ? 'failed' : 'done';
      rec.output = o.text;
      rec.outputTruncated = o.cut;
      rec.finishedAt = Date.now();
      rec.updatedAt = rec.finishedAt;
      this.onUpdate({ ...rec });
    }
  }

  clearTask(sessionId, taskId) {
    const prefix = `${sessionId}::${taskId}::`;
    for (const [k, rec] of this.cmds) {
      if (!k.startsWith(prefix)) continue;
      this.stop(rec, 'failed', 'Task ended before a command result arrived.');
      this.byTool.delete(rec.toolUseId);
      this.cmds.delete(k);
    }
  }
}

module.exports = { extractCommand, CommandTracker, SHELL_TOOLS };
