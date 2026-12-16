const test = require('node:test');
const assert = require('node:assert/strict');
const { createUsageLedger, dayOf, projectKey, STORE_KEY } = require('../src/main/usage-ledger');
const TokenWatcher = require('../src/main/token-watcher');

const fakeStore = (initial = {}) => {
  const data = { ...initial };
  return { get: (k) => data[k], set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); }, data }; // JSON round trip = what electron-store does
};
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0, 0).getTime(); // local time: day buckets are the user's day
const DAY = 24 * 60 * 60 * 1000;
const ev = (extra = {}) => ({ sessionId: 's1', agent: 'coding', input: 10, output: 20, cacheWrite: 100, cacheRead: 1000, turns: 1, costUsd: 0.5, costKnown: true, provider: 'claude', model: 'claude-sonnet-5', ...extra });

function make(opts = {}) {
  const clock = { t: at(2026, 3, 15) };
  const store = opts.store || fakeStore();
  const ledger = createUsageLedger({ store, now: () => clock.t, resolveProject: opts.resolveProject || (() => 'D:\\work\\site'), ...opts.extra });
  return { clock, store, ledger };
}

test('record stores the turn with project, model, provider and tokens', () => {
  const { ledger } = make();
  const r = ledger.record(ev());
  assert.equal(r.session, 's1');
  assert.equal(r.project, 'D:\\work\\site');
  assert.equal(r.agent, 'coding');
  assert.equal(r.model, 'claude-sonnet-5');
  assert.equal(r.provider, 'claude');
  assert.deepEqual([r.in, r.out, r.cw, r.cr, r.turns, r.cost], [10, 20, 100, 1000, 1, 0.5]);
  const [row] = ledger.rows();
  assert.equal(row.day, dayOf(at(2026, 3, 15)));
  assert.equal(row.hour, 12);
});

test('empty or agent-less events are ignored; bad numbers become 0', () => {
  const { ledger } = make();
  assert.equal(ledger.record(null), null);
  assert.equal(ledger.record({ sessionId: 's1' }), null);
  assert.equal(ledger.record(ev({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, costUsd: 0 })), null);
  const r = ledger.record(ev({ input: 'x', output: -5, cacheWrite: NaN, cacheRead: undefined, costUsd: 0.1 }));
  assert.deepEqual([r.in, r.out, r.cw, r.cr], [0, 0, 0, 0]);
  assert.equal(ledger.size().raw, 1);
});

test('turns without a reported cost or pricing rule remain cost-unknown', () => {
  const { ledger } = make();
  ledger.record(ev({ costKnown: false, costUsd: 9, turns: 3 }));
  const [row] = ledger.rows();
  assert.equal(row.cost, 0);
  assert.equal(row.naTurns, 3);
});

test('historical Codex tokens yield estimated spend before and after compaction', () => {
  const { ledger, clock } = make();
  ledger.record(ev({ provider: 'codex', model: 'gpt-5', costKnown: false, costUsd: 0, input: 100000, cacheRead: 100000, output: 10000 }));
  for (const age of [0, 91]) {
    ledger.compact(clock.t + age * DAY);
    const [row] = ledger.rows();
    assert.equal(row.cost, 0.6);
    assert.equal(row.estimated, true);
    assert.equal(row.naTurns, 0);
  }
});

test('records persist through the store and reload() reads them back', () => {
  const { ledger, store } = make();
  ledger.record(ev());
  ledger.flush();
  assert.equal(store.data[STORE_KEY].records.length, 1);
  const again = createUsageLedger({ store });
  assert.equal(again.rows().length, 1);
  // sign-in as another user: the store now holds nothing, reload() drops the old user's rows
  const other = fakeStore();
  const sw = { get: (k) => cur.get(k), set: (k, v) => cur.set(k, v) };
  let cur = store;
  const l = createUsageLedger({ store: sw });
  assert.equal(l.rows().length, 1);
  cur = other;
  l.reload();
  assert.equal(l.rows().length, 0);
});

test('a corrupt stored value starts an empty ledger instead of throwing', () => {
  for (const bad of ['oops', 42, [], { records: 'x', daily: null }]) {
    const l = createUsageLedger({ store: fakeStore({ [STORE_KEY]: bad }) });
    assert.deepEqual(l.rows(), []);
  }
});

test('Clear context (tokenWatcher.resetSession) does not touch the ledger', () => {
  const store = fakeStore();
  const watcher = new TokenWatcher(store);
  const { ledger } = make({ store });
  const e = ev();
  watcher.recordRealUsage('s1', 'coding', e);
  ledger.record(e);
  watcher.resetSession('s1');
  assert.equal(watcher.getStats('s1').totalTokens, 0);
  ledger.flush();
  assert.equal(store.data[STORE_KEY].records.length, 1);
  assert.equal(ledger.rows().length, 1);
});

test('the project is frozen into the record: it survives the chat being deleted', () => {
  let projects = { s1: 'D:\\work\\site' };
  const { ledger } = make({ resolveProject: (sid) => projects[sid] || null });
  ledger.record(ev());
  projects = {}; // chat deleted
  ledger.record(ev({ sessionId: 's1' }));
  const rows = ledger.rows();
  assert.equal(rows[0].project, 'D:\\work\\site');
  assert.equal(rows[1].project, null);
});

test('a throwing resolveProject does not lose the record', () => {
  const { ledger } = make({ resolveProject: () => { throw new Error('boom'); } });
  assert.equal(ledger.record(ev()).project, null);
  assert.equal(ledger.rows().length, 1);
});

test('compaction folds records older than 90 days into daily aggregates and keeps totals exact', () => {
  const { ledger, clock } = make();
  const old = at(2025, 11, 1, 9); // > 90 days before 2026-03-15
  clock.t = old; ledger.record(ev({ costUsd: 0.25 }));
  clock.t = old + 3600e3; ledger.record(ev({ costUsd: 0.75, input: 5, output: 5, cacheWrite: 0, cacheRead: 0 })); // same day, same key -> merged
  clock.t = old; ledger.record(ev({ agent: 'docs', costUsd: 1 }));                                               // other agent -> own aggregate
  clock.t = at(2026, 3, 10); ledger.record(ev({ costUsd: 2 }));                                                   // recent: stays raw
  clock.t = at(2026, 3, 15);
  ledger.compact(); // (record() already compacts once the calendar day changes; an explicit call is a no-op here)
  assert.deepEqual(ledger.size(), { raw: 1, daily: 2 });
  const rows = ledger.rows();
  const sum = (f) => rows.reduce((s, r) => s + r[f], 0);
  assert.ok(Math.abs(sum('cost') - 4) < 1e-9);
  assert.equal(sum('turns'), 4);
  assert.equal(sum('in'), 10 + 5 + 10 + 10);
  const merged = rows.find((r) => r.agent === 'coding' && r.hour === null);
  assert.equal(merged.day, '2025-11-01');
  assert.ok(Math.abs(merged.cost - 1) < 1e-9);
  assert.equal(ledger.compact(), 0); // idempotent
});

test('aggregates keep session, project and cost-unknown turns', () => {
  const { ledger, clock } = make();
  clock.t = at(2025, 10, 1);
  ledger.record(ev({ sessionId: 'sA', costKnown: false, costUsd: 0, turns: 2 }));
  clock.t = at(2026, 3, 15);
  ledger.compact();
  const [row] = ledger.rows();
  assert.equal(row.session, 'sA');
  assert.equal(row.project, 'D:\\work\\site');
  assert.equal(row.naTurns, 2);
  assert.equal(row.hour, null);
});

test('old raw records already in the store are compacted when the ledger loads', () => {
  const store = fakeStore();
  const a = createUsageLedger({ store, now: () => at(2025, 6, 1), resolveProject: () => 'p' });
  a.record(ev());
  a.flush();
  const b = createUsageLedger({ store, now: () => at(2026, 3, 15) });
  assert.deepEqual(b.size(), { raw: 0, daily: 1 });
});

test('compaction runs again when the calendar day changes (long-running app)', () => {
  const { ledger, clock } = make();
  clock.t = at(2026, 3, 15);
  ledger.record(ev());
  clock.t = at(2026, 3, 15) + 95 * DAY; // the record is now older than 90 days and a new day has started
  ledger.record(ev({ sessionId: 's2' }));
  assert.deepEqual(ledger.size(), { raw: 1, daily: 1 });
});

test('projectKey treats Windows paths case- and slash-insensitively but keeps POSIX case', () => {
  assert.equal(projectKey('D:\\Work\\Site\\'), projectKey('d:/work/site'));
  assert.notEqual(projectKey('/home/Me/app'), projectKey('/home/me/app'));
  assert.equal(projectKey(null), '');
});
