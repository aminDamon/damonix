const { run, looksMissing } = require('./detect');
const { commandFor } = require('./codex-runtime');

const id = 'codex';
const label = 'Codex';
const loginArgs = ['login'];

async function detect(bin = 'codex') {
  const cli = commandFor(bin);
  const invoke = (args) => run(cli.bin, [...cli.prefix, ...args], 8000, false);
  const v = await invoke(['--version']);
  if (v.code !== 0 || looksMissing(v)) return { id, label, installed: false, loggedIn: false, version: null, account: null, error: 'not installed' };
  const version = (v.stdout.match(/\d+\.\d+\.\d+\S*/) || [v.stdout])[0] || null;
  const s = await invoke(['login', 'status']);
  const text = `${s.stdout}\n${s.stderr}`;
  const loggedIn = s.code === 0 && /logged in/i.test(text) && !/not logged/i.test(text);
  const account = loggedIn ? ((text.match(/using\s+(.+)/i) || [])[1] || '').trim() || null : null;
  return { id, label, installed: true, loggedIn, version, account, ...(loggedIn ? {} : { error: 'not logged in' }) };
}

module.exports = { id, label, loginArgs, detect };
