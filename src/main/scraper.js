/**
 * Node bridge to the internal Python scraping service (backend/scraper/damon_scrape.py).
 * No MCP: the service is a local CLI. Agents call it through Bash (see blog prompt, env DAMON_SCRAPER_PY);
 * the app can call it with `scrape()`.
 */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const MAX_URLS = 5;

function scraperScriptPath() {
  const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'backend', 'scraper', 'damon_scrape.py') : null;
  if (packaged && fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, '..', '..', 'backend', 'scraper', 'damon_scrape.py');
}

/** Normalises and validates a request. Returns { ok, value } or { ok:false, error }. */
function validateScrapeRequest(req) {
  if (!req || typeof req !== 'object') return { ok: false, error: 'request must be an object' };
  const urls = Array.isArray(req.urls) ? req.urls : typeof req.url === 'string' ? [req.url] : null;
  if (!urls || !urls.length || urls.length > MAX_URLS) return { ok: false, error: `urls must have 1-${MAX_URLS} items` };
  for (const u of urls) {
    let p;
    try { p = new URL(u); } catch { return { ok: false, error: `bad url: ${String(u).slice(0, 80)}` }; }
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return { ok: false, error: 'only http/https urls' };
  }
  const maxChars = req.maxChars == null ? undefined : req.maxChars;
  if (maxChars !== undefined && (typeof maxChars !== 'number' || !Number.isFinite(maxChars) || maxChars <= 0)) return { ok: false, error: 'maxChars must be a positive number' };
  return { ok: true, value: { urls, maxChars, links: !!req.links, cache: req.cache !== false } };
}

function pythonCandidates() {
  const c = [];
  if (process.env.DAMON_PYTHON) c.push([process.env.DAMON_PYTHON, []]);
  if (process.platform === 'win32') c.push(['py', ['-3']]);
  c.push(['python', []], ['python3', []]);
  return c;
}

function runWith([bin, pre], payload, timeoutMs, env) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, [...pre, '-I', scraperScriptPath(), '--json'], { windowsHide: true, env });
    let out = '', err = '', done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
    const timer = setTimeout(() => { proc.kill(); finish(reject, Object.assign(new Error('scraper timed out'), { code: 'TIMEOUT' })); }, timeoutMs);
    proc.stdout.on('data', (d) => { out += d; if (out.length > 4e6) proc.kill(); });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => finish(reject, e));
    proc.on('close', () => {
      try { finish(resolve, JSON.parse(out)); }
      catch { finish(reject, Object.assign(new Error(`scraper gave no valid JSON: ${err.slice(0, 200)}`), { code: 'BAD_OUTPUT' })); }
    });
    proc.stdin.on('error', () => {});
    proc.stdin.end(JSON.stringify(payload));
  });
}

/** Runs the scraper. Always resolves to { ok, ... } (never throws). */
async function scrape(req, { timeoutMs = 60000, env = process.env } = {}) {
  const v = validateScrapeRequest(req);
  if (!v.ok) return { ok: false, code: 'BAD_REQUEST', error: v.error };
  let lastErr;
  for (const cand of pythonCandidates()) {
    try { return await runWith(cand, v.value, timeoutMs, env); }
    catch (e) {
      lastErr = e;
      if (e.code !== 'ENOENT') break; // interpreter exists but failed: don't try others
    }
  }
  const missing = lastErr && lastErr.code === 'ENOENT';
  return { ok: false, code: missing ? 'NO_PYTHON' : (lastErr && lastErr.code) || 'FAILED', error: missing ? 'Python 3 not found (set DAMON_PYTHON)' : String(lastErr && lastErr.message) };
}

module.exports = { scrape, validateScrapeRequest, scraperScriptPath, MAX_URLS };
