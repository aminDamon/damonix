#!/usr/bin/env node
/**
 * Repair of inflated Codex records in the usage ledger.
 *
 * On a resumed thread the Codex CLI reports the THREAD total in `turn.completed.usage`; before turnCounts() in
 * src/main/providers/codex-runtime.js that total was stored as the turn's usage. Each ledger record is matched to a turn in
 * the local Codex rollout files (all three token counts plus the finish time); a record that holds the thread total is
 * rewritten as "total of this turn minus total before it". Records that are already right or have no matching turn are left
 * alone, so running it twice changes nothing. Only `in`, `out` and `cr` of usageLedger raw records are changed: the credit
 * meter, the per-chat usage table and everything else in the store stay as they are.
 *
 * Usage:
 *   node scripts/repair-codex-ledger.js            preview, writes nothing
 *   node scripts/repair-codex-ledger.js --apply    back up, then repair (close the app completely first)
 * Options: --data-dir <userData folder> (repeatable), --codex-home <folder>
 * Backups go to %USERPROFILE%\damonix-backups\codex-ledger-<time>\.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { CODEX_PRICE, CODEX_DEFAULT_PRICE } = require('../src/main/providers/codex-runtime');

const APP_DIRS = ['damonix', 'damon-agent', 'Damon Agent'].flatMap((name) => [name, `${name}-dev`]);
// A ledger record is written when the turn finishes: at most this far from the rollout's end-of-turn event.
const MATCH_BEFORE_MS = 3000;
const MATCH_AFTER_MS = 60000;

const counts = (u) => ({ input: u?.input_tokens || 0, cached: u?.cached_input_tokens || 0, output: u?.output_tokens || 0 });
const same = (a, b) => a.input === b.input && a.cached === b.cached && a.output === b.output;

function defaultDataDirs() {
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return APP_DIRS.map((name) => path.join(base, name)).filter((dir) => fs.existsSync(path.join(dir, 'config.json')));
}

function listFiles(dir, extension) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  return entries.flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return listFiles(full, extension);
    return e.name.endsWith(extension) ? [full] : [];
  });
}

/** Every finished turn of one rollout: { end, total, prev } (thread totals after and before it). */
function parseTurns(text) {
  const turns = [];
  let total = null;
  let current = null;
  for (const line of text.split('\n')) {
    if (!/"(?:token_count|task_started|task_complete|turn_aborted)"/.test(line)) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (record?.type !== 'event_msg') continue;
    const p = record.payload || {};
    if (p.type === 'task_started') current = { prev: total, total: null };
    const reported = p.type === 'token_count' ? p.info?.total_token_usage : null;
    if (reported && Number.isFinite(reported.input_tokens) && Number.isFinite(reported.output_tokens)) {
      total = reported;
      if (current) current.total = reported;
    }
    if ((p.type === 'task_complete' || p.type === 'turn_aborted') && current) {
      if (current.total) turns.push({ end: Date.parse(record.timestamp), total: counts(current.total), prev: counts(current.prev) });
      current = null;
    }
  }
  return turns;
}

function readTurns(codexHome) {
  return ['sessions', 'archived_sessions']
    .flatMap((sub) => listFiles(path.join(codexHome, sub), '.jsonl'))
    .flatMap((file) => parseTurns(fs.readFileSync(file, 'utf8')));
}

/** Decide, without changing anything, which of the ledger records hold a thread total. */
function planRecords(records, turns) {
  const used = new Set();
  const plan = { codex: 0, correct: 0, unmatched: 0, fixes: [] };
  records.forEach((r, index) => {
    if (r?.provider !== 'codex') return;
    plan.codex += 1;
    const stored = { input: r.in + r.cr, cached: r.cr, output: r.out };
    let best = null;
    for (const turn of turns) {
      if (used.has(turn)) continue;
      const gap = r.ts - turn.end;
      if (!(gap >= -MATCH_BEFORE_MS && gap <= MATCH_AFTER_MS)) continue;
      const delta = {
        input: turn.total.input - turn.prev.input,
        cached: turn.total.cached - turn.prev.cached,
        output: turn.total.output - turn.prev.output,
      };
      const exact = same(stored, delta);
      if (!exact && !same(stored, turn.total)) continue;
      if (!best || Math.abs(gap) < Math.abs(best.gap)) best = { turn, gap, delta, exact };
    }
    const d = best?.delta;
    // A total that went backwards cannot be turned into a per-turn value: treat it as unmatched.
    if (!best || (!best.exact && !(d.cached >= 0 && d.output >= 0 && d.input >= d.cached))) { plan.unmatched += 1; return; }
    used.add(best.turn);
    if (best.exact) { plan.correct += 1; return; }
    plan.fixes.push({ index, before: r, after: { ...r, in: d.input - d.cached, cr: d.cached, out: d.output } });
  });
  return plan;
}

/** True while an app instance holds its userData folder (Windows keeps `lockfile` open exclusively). */
function isAppRunning(dataDir) {
  try { fs.lstatSync(path.join(dataDir, 'SingletonLock')); return true; } catch { /* not a macOS/Linux instance */ }
  try {
    fs.closeSync(fs.openSync(path.join(dataDir, 'lockfile'), 'r+'));
    return false;
  } catch (err) { return err.code !== 'ENOENT'; }
}

function sum(records) {
  const t = { input: 0, cached: 0, output: 0, usd: 0 };
  for (const r of records) {
    if (r?.provider !== 'codex') continue;
    const price = CODEX_PRICE[r.model] || CODEX_DEFAULT_PRICE;
    t.input += r.in + r.cr;
    t.cached += r.cr;
    t.output += r.out;
    t.usd += ((r.in + r.cr) * price.input + r.out * price.output) / 1_000_000;
  }
  return t;
}

function repair({
  dataDirs = defaultDataDirs(),
  codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  backupRoot = path.join(os.homedir(), 'damonix-backups'),
  apply = false,
  isRunning = isAppRunning,
  now = new Date(),
} = {}) {
  const assertClosed = (dir) => {
    if (isRunning(dir)) throw new Error(`The app is still running (${dir}). Close it completely, then run again. Nothing was written for this folder.`);
  };
  const turns = readTurns(codexHome);
  const files = [];
  dataDirs.forEach((dir, dirIndex) => {
    const stores = [path.join(dir, 'config.json'), ...listFiles(path.join(dir, 'users'), '.json')];
    for (const file of stores) {
      if (!fs.existsSync(file)) continue;
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const records = data?.usageLedger?.records;
      if (!Array.isArray(records)) continue;
      const plan = planRecords(records, turns);
      const aggregated = (data.usageLedger.daily || []).filter((a) => a?.provider === 'codex').length;
      if (!plan.codex && !aggregated) continue;
      const repaired = records.slice();
      for (const fix of plan.fixes) repaired[fix.index] = fix.after;
      files.push({ file, dir, dirIndex, data, repaired, aggregated, before: sum(records), after: sum(repaired), ...plan });
    }
  });

  if (apply) {
    const pending = files.filter((f) => f.fixes.length);
    for (const f of pending) assertClosed(f.dir);
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    // Every backup is written before the first store is touched.
    for (const f of pending) {
      f.backup = path.join(backupRoot, `codex-ledger-${stamp}`, `${f.dirIndex}-${path.basename(f.dir)}`, path.relative(f.dir, f.file));
      fs.mkdirSync(path.dirname(f.backup), { recursive: true });
      fs.copyFileSync(f.file, f.backup, fs.constants.COPYFILE_EXCL);
    }
    for (const f of pending) {
      assertClosed(f.dir);
      f.data.usageLedger.records = f.repaired;
      const tmp = `${f.file}.repair-tmp`;
      fs.writeFileSync(tmp, JSON.stringify(f.data, undefined, '\t')); // same format as electron-store
      fs.renameSync(tmp, f.file);
    }
  }
  return { turns: turns.length, files };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--data-dir' && argv[i + 1]) (options.dataDirs = options.dataDirs || []).push(path.resolve(argv[++i]));
    else if (arg === '--codex-home' && argv[i + 1]) options.codexHome = path.resolve(argv[++i]);
    else throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  const result = repair(options);
  const line = (label, t) => `  ${label}: input ${t.input} (cached ${t.cached}), output ${t.output}, estimated $${t.usd.toFixed(1)}`;
  console.log(`Codex turns found in rollout files: ${result.turns}`);
  if (!result.files.length) console.log('No Codex records in the usage ledger.');
  for (const f of result.files) {
    console.log(`\n${f.file}`);
    console.log(`  Codex records ${f.codex}: already right ${f.correct}, inflated ${f.fixes.length}, no matching turn (kept) ${f.unmatched}`);
    if (f.aggregated) console.log(`  ${f.aggregated} daily Codex totals are already aggregated and cannot be repaired.`);
    console.log(line('now  ', f.before));
    console.log(line('fixed', f.after));
    if (f.backup) console.log(`  repaired; backup: ${f.backup}`);
  }
  if (!options.apply) console.log('\nPreview only, nothing was written. Close the app completely, then run again with --apply.');
}

module.exports = { repair, planRecords, parseTurns, isAppRunning };

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exitCode = 1; }
}
