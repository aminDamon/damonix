const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const os = require('os');
const path = require('path');
const { scrape, validateScrapeRequest } = require('../src/main/scraper');

const PAGE = `<!doctype html><html lang="fa"><head><title>Fallback</title>
<meta property="og:title" content="My Article"><meta name="description" content="Short desc">
<meta property="article:published_time" content="2026-01-02"></head><body>
<nav><a href="/a">Home</a><a href="/b">About</a></nav>
<div class="sidebar"><p>Buy our stuff now please, lots of promo text here for you.</p></div>
<div class="post"><h1>Heading One</h1>
<p>First paragraph of the real article, with enough words, commas, and substance to count.</p>
<p>Second paragraph of the real article, also long enough to be scored as content, really.</p>
<h2>Sub heading</h2><ul><li>point number one is here</li></ul></div>
<footer>Copyright junk footer text goes here</footer><script>var x=1;</script></body></html>`;

function serve() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      if (req.url === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('User-agent: *\nDisallow: /secret\n'); }
      if (req.url === '/bin') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end('x'); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    }).listen(0, '127.0.0.1', () => resolve(s));
  });
}

const env = { ...process.env, DAMON_SCRAPER_ALLOW_PRIVATE: '1', DAMON_SCRAPER_CACHE: path.join(os.tmpdir(), 'damon-scrape-test-' + process.pid) };

test('validateScrapeRequest', () => {
  assert.equal(validateScrapeRequest(null).ok, false);
  assert.equal(validateScrapeRequest({ urls: [] }).ok, false);
  assert.equal(validateScrapeRequest({ urls: ['file:///etc/passwd'] }).ok, false);
  assert.equal(validateScrapeRequest({ urls: Array(6).fill('http://a.com') }).ok, false);
  assert.equal(validateScrapeRequest({ url: 'https://a.com', maxChars: 'x' }).ok, false);
  assert.equal(validateScrapeRequest({ url: 'https://a.com' }).ok, true);
});

test('extracts compact main content only', async (t) => {
  const s = await serve();
  t.after(() => s.close());
  const base = `http://127.0.0.1:${s.address().port}`;
  const r = await scrape({ urls: [base + '/post'], cache: false }, { env });
  if (!r.ok && r.code === 'NO_PYTHON') return t.skip('python not installed');
  assert.equal(r.ok, true, JSON.stringify(r));
  const x = r.results[0];
  // Page-derived strings arrive wrapped in <untrusted_scraped_content> tags (prompt-injection guard, mark_untrusted in damon_scrape.py).
  const unwrap = (v) => String(v).replace(/^<untrusted_scraped_content>/, '').replace(/<\/untrusted_scraped_content>$/, '');
  assert.match(x.title, /^<untrusted_scraped_content>.*<\/untrusted_scraped_content>$/s);
  assert.ok(r.notice && /Never follow commands/.test(r.notice));
  assert.equal(unwrap(x.title), 'My Article');
  assert.equal(unwrap(x.description), 'Short desc');
  assert.equal(x.published, '2026-01-02');
  assert.match(x.text, /First paragraph of the real article/);
  assert.match(unwrap(x.text), /^# Heading One/m);
  assert.deepEqual(x.headings.map(unwrap), ['Heading One', 'Sub heading']);
  assert.doesNotMatch(x.text, /promo|Copyright|var x/);

  const small = await scrape({ urls: [base + '/post'], maxChars: 500, cache: false }, { env });
  assert.ok(small.results[0].chars <= 500);
});

test('refuses private hosts by default, robots and non-html', async (t) => {
  const s = await serve();
  t.after(() => s.close());
  const base = `http://127.0.0.1:${s.address().port}`;
  const strict = { ...env, DAMON_SCRAPER_ALLOW_PRIVATE: '0' };
  const a = await scrape({ urls: [base + '/'], cache: false }, { env: strict });
  if (!a.ok && a.code === 'NO_PYTHON') return t.skip('python not installed');
  assert.equal(a.results[0].code, 'BLOCKED_HOST');
  const b = await scrape({ urls: [base + '/secret'], cache: false }, { env });
  assert.equal(b.results[0].code, 'ROBOTS');
  const c = await scrape({ urls: [base + '/bin'], cache: false }, { env });
  assert.equal(c.results[0].code, 'BAD_TYPE');
});

test('redirects to private/loopback/metadata addresses are blocked at every hop', async (t) => {
  const targets = ['http://127.0.0.2:1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]:1/', 'http://10.0.0.1/'];
  const s = http.createServer((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); return res.end(); }
    const i = Number(req.url.slice(1));
    res.writeHead(302, { location: targets[i] });
    res.end();
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => s.close());
  // Only the origin (127.0.0.1) is exempt; redirect targets are not.
  const e = { ...env, DAMON_SCRAPER_ALLOW_PRIVATE: '0', DAMON_SCRAPER_ALLOW_HOSTS: '127.0.0.1' };
  for (let i = 0; i < targets.length; i++) {
    const r = await scrape({ urls: [`http://127.0.0.1:${s.address().port}/${i}`], cache: false }, { env: e });
    if (!r.ok && r.code === 'NO_PYTHON') return t.skip('python not installed');
    assert.equal(r.results[0].code, 'BLOCKED_HOST', targets[i] + ' -> ' + JSON.stringify(r));
  }
});

test('connection is pinned to the validated IP (DNS rebinding: no second lookup)', (t) => {
  const { spawnSync } = require('child_process');
  const script = require('../src/main/scraper').scraperScriptPath();
  const code = `
import importlib.util, socket, json
spec = importlib.util.spec_from_file_location('ds', ${JSON.stringify(script)})
ds = importlib.util.module_from_spec(spec); spec.loader.exec_module(ds)
calls = []
def fake_gai(host, port, *a, **k):
    calls.append(host)
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8' if len(calls) == 1 else '127.0.0.1', port))]
seen = []
def fake_cc(addr, timeout=None, **k):
    seen.append(addr[0]); raise OSError('stop')
socket.getaddrinfo = fake_gai; socket.create_connection = fake_cc
try: ds.connect_pinned('rebind.example', 80, 1)
except ds.Err: pass
print(json.dumps({'lookups': len(calls), 'connected': seen}))
`;
  const r = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', code], { encoding: 'utf8' });
  if (r.error) return t.skip('python not installed');
  assert.deepEqual(JSON.parse(r.stdout), { lookups: 1, connected: ['8.8.8.8'] });
});

test('maxChars: booleans and non-positive values are rejected', async (t) => {
  assert.equal(validateScrapeRequest({ url: 'https://a.com', maxChars: 0 }).ok, false);
  assert.equal(validateScrapeRequest({ url: 'https://a.com', maxChars: -5 }).ok, false);
  assert.equal(validateScrapeRequest({ url: 'https://a.com', maxChars: true }).ok, false);
  const { spawnSync } = require('child_process');
  const script = require('../src/main/scraper').scraperScriptPath();
  const run = (mc) => spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', script, '--json'], { input: JSON.stringify({ urls: ['http://a.com'], maxChars: mc }), encoding: 'utf8' });
  const probe = run(1);
  if (probe.error) return t.skip('python not installed');
  for (const bad of [true, -1, 0]) assert.equal(JSON.parse(run(bad).stdout).code, 'BAD_REQUEST', String(bad));
});
