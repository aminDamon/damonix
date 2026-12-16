const { spawn } = require('child_process');

// Runs `bin args` (fixed, non-user arguments only) and resolves { code, stdout, stderr, error? }. Never rejects.
// shell:true on Windows so .cmd shims (npm-installed CLIs) resolve.
function run(bin, args, timeoutMs = 8000, shell = process.platform === 'win32') {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, child;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve({ stdout: out.trim(), stderr: err.trim(), ...r }); } };
    const timer = setTimeout(() => { try { child && child.kill(); } catch { /* ignore */ } finish({ code: null, error: 'timeout' }); }, timeoutMs);
    try {
      child = spawn(bin, args, { shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { return finish({ code: null, error: e.message }); }
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish({ code: null, error: e.code === 'ENOENT' ? 'not-found' : e.message }));
    child.on('close', (code) => finish({ code }));
  });
}

// cmd.exe reports a missing command as exit code 1 with a "not recognized" message, not ENOENT.
const looksMissing = (r) => r.error === 'not-found' || /not recognized|command not found|No such file/i.test(r.stderr || '');

// Open a visible terminal running `bin args` so the user can finish an interactive login.
function openTerminal(bin, args) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '""', 'cmd', '/k', bin, ...args], { shell: true, detached: true, stdio: 'ignore', windowsHide: false }).unref();
  } else if (process.platform === 'darwin') {
    spawn('osascript', ['-e', `tell application "Terminal" to do script "${[bin, ...args].join(' ')}"`], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('x-terminal-emulator', ['-e', bin, ...args], { detached: true, stdio: 'ignore' }).unref();
  }
}

module.exports = { run, looksMissing, openTerminal };
