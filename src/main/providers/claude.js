const { run, looksMissing } = require('./detect');

const id = 'claude';
const label = 'Claude Code';
const loginArgs = ['auth', 'login'];

// -> { id, label, installed, loggedIn, version, account, error? }
async function detect(bin = 'claude') {
  const v = await run(bin, ['--version']);
  if (v.code !== 0 || looksMissing(v)) return { id, label, installed: false, loggedIn: false, version: null, account: null, error: 'not installed' };
  const version = (v.stdout.match(/\d+\.\d+\.\d+\S*/) || [v.stdout])[0] || null;
  const s = await run(bin, ['auth', 'status']);
  let loggedIn = false, account = null;
  try {
    const j = JSON.parse(s.stdout);
    loggedIn = !!j.loggedIn;
    account = j.email || j.orgName || null;
  } catch { loggedIn = s.code === 0 && /logged in/i.test(s.stdout) && !/not logged/i.test(s.stdout); }
  return { id, label, installed: true, loggedIn, version, account, ...(loggedIn ? {} : { error: 'not logged in' }) };
}

module.exports = { id, label, loginArgs, detect };
