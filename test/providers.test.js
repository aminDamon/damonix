const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const dir = path.join(__dirname, '..', 'src', 'main', 'providers');
const detectPath = require.resolve(path.join(dir, 'detect.js'));
const real = require(detectPath);

// Swap `run` in the detect module for a scripted fake, then load claude/codex fresh so they bind to it.
function loadWithFakeRun(script) {
  const calls = [];
  const fakeRun = async (bin, args) => {
    const cli = args[0]?.endsWith('@openai\\codex\\bin\\codex.js') ? 'codex' : path.basename(bin, '.exe');
    if (cli === 'codex' && args[0]?.endsWith('codex.js')) args = args.slice(1);
    calls.push([cli, ...args].join(' '));
    const r = script(bin, args);
    return { stdout: '', stderr: '', ...r };
  };
  require.cache[detectPath].exports = { ...real, run: fakeRun };
  for (const f of ['claude.js', 'codex.js']) delete require.cache[require.resolve(path.join(dir, f))];
  const mods = { claude: require(path.join(dir, 'claude.js')), codex: require(path.join(dir, 'codex.js')) };
  return { ...mods, calls };
}
test.after(() => {
  require.cache[detectPath].exports = real;
  for (const f of ['claude.js', 'codex.js']) delete require.cache[require.resolve(path.join(dir, f))];
});

const { resolveActive, buildState, IDS, login } = require(path.join(dir, 'index.js'));
const P = (installed, loggedIn) => ({ installed, loggedIn });
const results = (c, x) => ({ claude: c, codex: x });

test('resolveActive auto: no provider ready', () => {
  assert.equal(resolveActive(results(P(false, false), P(false, false)), 'auto'), null);
  assert.equal(resolveActive(results(P(true, false), P(false, false)), 'auto'), 'claude');
  assert.equal(resolveActive(results(P(false, false), P(true, false)), 'auto'), 'codex');
  assert.equal(resolveActive(results(P(true, false), P(true, false)), 'auto'), 'claude');
});

test('resolveActive auto: one ready wins, even if the other is installed', () => {
  assert.equal(resolveActive(results(P(true, false), P(true, true)), 'auto'), 'codex');
  assert.equal(resolveActive(results(P(true, true), P(true, false)), 'auto'), 'claude');
  assert.equal(resolveActive(results(P(false, false), P(true, true)), 'auto'), 'codex');
});

test('resolveActive auto: both ready -> claude', () => {
  assert.equal(resolveActive(results(P(true, true), P(true, true)), 'auto'), 'claude');
});

test('resolveActive: manual choice overrides readiness', () => {
  assert.equal(resolveActive(results(P(true, true), P(true, true)), 'codex'), 'codex');
  assert.equal(resolveActive(results(P(true, true), P(false, false)), 'codex'), 'codex');
  assert.equal(resolveActive(results(P(false, false), P(true, true)), 'claude'), 'claude');
});

test('resolveActive: invalid or missing choice behaves like auto', () => {
  const r = results(P(false, false), P(true, true));
  for (const c of ['bogus', '', null, undefined, 42]) assert.equal(resolveActive(r, c), 'codex');
  assert.equal(resolveActive(r), 'codex');
  assert.deepEqual(IDS, ['claude', 'codex', 'anthropic', 'openai-compatible', 'google-genai']);
});

test('buildState shape and normalisation', () => {
  const r = results({ installed: true, loggedIn: true, label: 'Claude Code' }, P(false, false));
  const s = buildState(r, 'auto');
  assert.deepEqual(Object.keys(s).sort(), ['active', 'activeReady', 'checkedAt', 'choice', 'needsChoice', 'providers']);
  assert.equal(s.choice, 'auto');
  assert.equal(s.active, 'claude');
  assert.equal(s.activeReady, true);
  assert.equal(s.providers, r);
  assert.equal(typeof s.checkedAt, 'number');

  assert.equal(buildState(r, 'nonsense').choice, 'auto');
  const manual = buildState(r, 'codex');
  assert.equal(manual.choice, 'codex');
  assert.equal(manual.active, 'codex');
  assert.equal(manual.activeReady, false);

  // Both ready in auto mode and never asked: the UI asks once.
  const both = results(P(true, true), P(true, true));
  assert.equal(buildState(both, 'auto').needsChoice, true);
  assert.equal(buildState(both, 'auto', true).needsChoice, false);
  assert.equal(buildState(both, 'codex').needsChoice, false);
  assert.equal(s.needsChoice, false);

  const none = buildState(results(P(false, false), P(false, false)), 'auto');
  assert.equal(none.active, null);
  assert.equal(none.activeReady, false);
});

test('login rejects unknown providers', () => {
  const r = login('nope');
  assert.equal(r.ok, false);
  assert.match(r.error, /Unknown provider/);
});

test('claude.detect: not installed', async () => {
  const { claude, calls } = loadWithFakeRun(() => ({ code: null, error: 'not-found' }));
  const d = await claude.detect('claude');
  assert.equal(d.installed, false);
  assert.equal(d.loggedIn, false);
  assert.equal(d.error, 'not installed');
  assert.deepEqual(calls, ['claude --version']);
});

test('claude.detect: cmd.exe "not recognized" counts as missing', async () => {
  const { claude } = loadWithFakeRun(() => ({ code: 0, stderr: "'claude' is not recognized as an internal or external command" }));
  assert.equal((await claude.detect()).installed, false);
});

test('claude.detect: logged in via JSON status', async () => {
  const { claude, calls } = loadWithFakeRun((bin, args) => (args[0] === '--version'
    ? { code: 0, stdout: '2.1.319 (Claude Code)' }
    : { code: 0, stdout: JSON.stringify({ loggedIn: true, email: 'a@b.c' }) }));
  const d = await claude.detect('myclaude');
  assert.deepEqual([d.installed, d.loggedIn, d.version, d.account], [true, true, '2.1.319', 'a@b.c']);
  assert.equal(d.error, undefined);
  assert.deepEqual(calls, ['myclaude --version', 'myclaude auth status']);
});

test('claude.detect: installed but logged out', async () => {
  const { claude } = loadWithFakeRun((bin, args) => (args[0] === '--version'
    ? { code: 0, stdout: '2.0.0' }
    : { code: 1, stdout: JSON.stringify({ loggedIn: false }) }));
  const d = await claude.detect();
  assert.deepEqual([d.installed, d.loggedIn, d.error], [true, false, 'not logged in']);
});

test('claude.detect: non-JSON status falls back to text', async () => {
  const mk = (stdout, code) => loadWithFakeRun((bin, args) => (args[0] === '--version' ? { code: 0, stdout: '2.0.0' } : { code, stdout })).claude.detect();
  assert.equal((await mk('Logged in as x', 0)).loggedIn, true);
  assert.equal((await mk('Not logged in', 0)).loggedIn, false);
  assert.equal((await mk('', 1)).loggedIn, false);
});

test('codex.detect: not installed', async () => {
  const { codex } = loadWithFakeRun(() => ({ code: null, error: 'not-found' }));
  const d = await codex.detect();
  assert.deepEqual([d.installed, d.loggedIn, d.error], [false, false, 'not installed']);
});

test('codex.detect: logged in', async () => {
  const { codex, calls } = loadWithFakeRun((bin, args) => (args[0] === '--version'
    ? { code: 0, stdout: 'codex-cli 0.46.0' }
    : { code: 0, stderr: 'Logged in using ChatGPT' }));
  const d = await codex.detect();
  assert.deepEqual([d.installed, d.loggedIn, d.version, d.account], [true, true, '0.46.0', 'ChatGPT']);
  assert.deepEqual(calls, ['codex --version', 'codex login status']);
});

test('codex.detect: logged out (exit code and "Not logged in" text)', async () => {
  const a = loadWithFakeRun((bin, args) => (args[0] === '--version' ? { code: 0, stdout: '0.46.0' } : { code: 1, stderr: 'Not logged in' }));
  assert.equal((await a.codex.detect()).loggedIn, false);
  const b = loadWithFakeRun((bin, args) => (args[0] === '--version' ? { code: 0, stdout: '0.46.0' } : { code: 0, stdout: 'Not logged in' }));
  const d = await b.codex.detect();
  assert.deepEqual([d.installed, d.loggedIn, d.error], [true, false, 'not logged in']);
});

test('detect parses captured CLI output (fixtures)', async () => {
  const fs = require('fs');
  const fxt = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
  const { claude, codex } = loadWithFakeRun((bin, args) => {
    const a = args.join(' ');
    if (a === '--version') return { code: 0, stdout: bin === 'claude' ? '2.1.0 (Claude Code)' : 'codex-cli 0.46.0' };
    if (a === 'auth status') return { code: 0, stdout: fxt('claude-auth-status.json') };
    if (a === 'login status') return { code: 0, stdout: fxt('codex-login-status.txt') };
    return { code: 1 };
  });
  const c = await claude.detect('claude');
  assert.deepEqual([c.installed, c.loggedIn, c.account, c.version], [true, true, 'user@example.com', '2.1.0']);
  const x = await codex.detect('codex');
  assert.deepEqual([x.installed, x.loggedIn, x.version], [true, true, '0.46.0']);
});

test('detectAll caches for a short time unless forced', async () => {
  let n = 0;
  const { claude, codex } = loadWithFakeRun(() => { n++; return { code: 1, error: 'not-found' }; });
  void claude; void codex;
  delete require.cache[require.resolve(path.join(dir, 'index.js'))];
  const idx = require(path.join(dir, 'index.js'));
  await idx.detectAll({ claudeBin: 'c1', codexBin: 'x1' });
  const first = n;
  await idx.detectAll({ claudeBin: 'c1', codexBin: 'x1' });
  assert.equal(n, first);
  await idx.detectAll({ claudeBin: 'c1', codexBin: 'x1', force: true });
  assert.ok(n > first);
});
