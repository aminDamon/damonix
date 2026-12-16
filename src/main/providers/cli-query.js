const { spawn } = require('child_process');
const { createInterface } = require('readline');

// One read-only protocol exchange. No prompt or model turn is sent to either CLI.
function queryCli(command, args, first, onReply, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(command.bin, [...command.prefix, ...args], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    let finished = false;
    const timer = setTimeout(() => finish(null), timeoutMs);
    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.destroy();
      child.kill();
      resolve(result);
    }
    const send = (payload) => child.stdin.write(JSON.stringify(payload) + '\n');
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdin.on('error', () => finish(null));
    lines.on('line', (line) => {
      if (finished) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply) onReply(reply, send, finish);
    });
    send(first);
  });
}

module.exports = { queryCli };
