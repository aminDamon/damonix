'use strict';
/**
 * Bash/PowerShell tool for the API-key runtimes. No CLI wraps this for them (unlike claude-runtime.js,
 * where the real `claude` binary runs the command itself), so this is a plain child_process.exec scoped
 * to the project's cwd, with the same output-length cap the CLI path applies via HYGIENE_ENV.
 */
const { exec, execFile, spawn } = require('child_process');

const MAX_OUTPUT_CHARS = 12000; // matches claude-runtime.js's HYGIENE_ENV.BASH_MAX_OUTPUT_LENGTH
const TIMEOUT_MS = 120000;

const TOOL_DEFS = [
  { name: 'Bash', description: 'Run a shell command in the project directory.', input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
];

function makeBashTool(projectPath, shellCommands) {
  return {
    Bash(input, id) {
      return new Promise((resolve) => {
        const command = String(input.command || '');
        if (!command.trim()) return resolve({ ok: false, text: 'No command given.' });
        const windows = process.platform === 'win32';
        let cancellation;
        // On Unix the separate process group lets cancellation reach the shell's children.
        const child = windows
          ? exec(command, { cwd: projectPath, timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, finish)
          : spawn(command, { cwd: projectPath, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        const cancel = () => {
          if (cancellation) return cancellation;
          if (!child.pid || child.exitCode != null || child.signalCode != null) return false;
          if (windows) {
            cancellation = new Promise((done) => {
              execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, (err) => done(!err));
            });
          } else {
            try { process.kill(-child.pid, 'SIGKILL'); } catch { return false; }
            cancellation = Promise.resolve(true);
          }
          return cancellation;
        };
        if (id) shellCommands?.set(id, cancel);
        if (!windows) {
          let stdout = '';
          let stderr = '';
          let error;
          const timer = setTimeout(() => {
            error = { killed: true };
            cancel();
          }, TIMEOUT_MS);
          child.stdout.on('data', (chunk) => { if (stdout.length <= MAX_OUTPUT_CHARS) stdout += chunk; });
          child.stderr.on('data', (chunk) => { if (stderr.length <= MAX_OUTPUT_CHARS) stderr += chunk; });
          child.on('error', (err) => { error = err; });
          child.on('close', (code, signal) => {
            clearTimeout(timer);
            finish(error || (code === 0 ? null : { code, message: `Command exited with ${signal || code}.` }), stdout, stderr);
          });
        }
        async function finish(err, stdout, stderr) {
          if (id) shellCommands?.delete(id);
          if (cancellation && !err?.killed && await cancellation) return resolve({ ok: false, text: 'Cancelled by the user.' });
          let out = String(stdout || '') + (stderr ? `\n${stderr}` : '');
          if (out.length > MAX_OUTPUT_CHARS) out = out.slice(0, MAX_OUTPUT_CHARS) + '\n…(truncated)';
          if (err && err.killed) return resolve({ ok: false, text: `Command timed out after ${TIMEOUT_MS / 1000}s.\n${out}` });
          resolve({ ok: !err || err.code === 0, text: out || (err ? err.message : '(no output)') });
        }
      });
    },
  };
}

module.exports = { TOOL_DEFS, makeBashTool };
