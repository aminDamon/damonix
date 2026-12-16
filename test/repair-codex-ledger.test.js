const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { repair, isAppRunning } = require('../scripts/repair-codex-ledger');

const usage = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output });
const T0 = Date.parse('2026-11-28T10:00:00.000Z');
const event = (ms, payload) => JSON.stringify({ timestamp: new Date(ms).toISOString(), type: 'event_msg', payload });
const rec = (ts, input, cached, output, extra = {}) => ({ ts, session: 's', project: null, agent: 'coding', model: 'gpt-6-sol', provider: 'codex', in: input - cached, out: output, cw: 0, cr: cached, turns: 1, cost: 0, costKnown: false, ...extra });

// One thread with three turns; Codex reports the thread total after each of them.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dmx-repair-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  const day = path.join(codexHome, 'sessions', '2026', '11', '28');
  fs.mkdirSync(day, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const totals = [usage(100, 40, 10), usage(260, 120, 25), usage(500, 300, 45)];
  const lines = totals.flatMap((total, i) => [
    event(T0 + i * 600000, { type: 'task_started' }),
    event(T0 + i * 600000 + 1000, { type: 'token_count', info: { total_token_usage: total } }),
    event(T0 + i * 600000 + 2000, { type: 'task_complete' }),
  ]);
  fs.writeFileSync(path.join(day, 'rollout-x.jsonl'), `${lines.join('\n')}\n`);
  const end = (i) => T0 + i * 600000 + 2500;
  const claude = rec(end(1), 260, 120, 25, { provider: 'claude' });
  const store = {
    other: { keep: true },
    creditMeter: { spentMc: 5 },
    usageLedger: { v: 1, daily: [], records: [
      rec(end(0), 100, 40, 10), // first turn: already right
      rec(end(1), 260, 120, 25), // thread total: inflated
      rec(end(2), 240, 180, 20), // recorded per turn by the fixed code
      rec(end(2) + 3600000, 999, 0, 9), // no matching turn: untouched
      claude,
    ] },
  };
  const file = path.join(dataDir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(store, undefined, '\t'));
  return { file, store, opts: { dataDirs: [dataDir], codexHome, backupRoot: path.join(root, 'backups'), isRunning: () => false } };
}

test('preview reports the inflated record and writes nothing', (t) => {
  const { file, opts } = fixture(t);
  const before = fs.readFileSync(file, 'utf8');
  const result = repair(opts);
  const [r] = result.files;
  assert.deepStrictEqual([r.codex, r.correct, r.fixes.length, r.unmatched], [4, 2, 1, 1]);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.strictEqual(fs.existsSync(opts.backupRoot), false);
});

test('apply backs up, rewrites only the inflated token counts and is idempotent', (t) => {
  const { file, store, opts } = fixture(t);
  const before = fs.readFileSync(file, 'utf8');
  const result = repair({ ...opts, apply: true });
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  const fixed = after.usageLedger.records[1];
  assert.deepStrictEqual([fixed.in, fixed.cr, fixed.out], [80, 80, 15]);
  store.usageLedger.records[1] = fixed;
  assert.deepStrictEqual(after, store);
  assert.strictEqual(fs.readFileSync(result.files[0].backup, 'utf8'), before);
  assert.strictEqual(repair({ ...opts, apply: true }).files[0].fixes.length, 0);
});

test('apply refuses while the app is running', (t) => {
  const { file, opts } = fixture(t);
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => repair({ ...opts, apply: true, isRunning: () => true }), /running/i);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
});

test('a leftover lock file that nobody holds does not count as running', (t) => {
  const { opts } = fixture(t);
  assert.strictEqual(isAppRunning(opts.dataDirs[0]), false);
  if (process.platform !== 'win32') return;
  fs.writeFileSync(path.join(opts.dataDirs[0], 'lockfile'), '');
  assert.strictEqual(isAppRunning(opts.dataDirs[0]), false);
});
