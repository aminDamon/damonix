'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Scheduler, computeNext, sanitize } = require('../src/main/scheduler');

const memStore = () => { const d = {}; return { get: (k) => d[k], set: (k, v) => { d[k] = v; } }; };
const flush = () => new Promise((r) => setImmediate(r));

test('computeNext: interval, daily, once', () => {
  assert.strictEqual(computeNext({ kind: 'interval', everyMinutes: 5 }, 1000), 1000 + 300000);
  const from = new Date(2026, 0, 1, 10, 0, 0).getTime();
  assert.strictEqual(computeNext({ kind: 'daily', time: '09:30' }, from), new Date(2026, 0, 2, 9, 30).getTime());
  assert.strictEqual(computeNext({ kind: 'daily', time: '11:00' }, from), new Date(2026, 0, 1, 11, 0).getTime());
  assert.strictEqual(computeNext({ kind: 'once', runAt: 5 }, 10), null);
});

test('sanitize rejects bad input', () => {
  assert.throws(() => sanitize({ kind: 'x', prompt: 'a' }, 0), /kind/);
  assert.throws(() => sanitize({ kind: 'daily', prompt: ' ', time: '09:00' }, 0), /prompt/);
  assert.throws(() => sanitize({ kind: 'daily', prompt: 'a', time: '25:00' }, 0), /HH:MM/);
  assert.throws(() => sanitize({ kind: 'interval', prompt: 'a', everyMinutes: 0 }, 0), /everyMinutes/);
  assert.throws(() => sanitize({ kind: 'once', prompt: 'a', runAt: 5 }, 10), /future/);
});

test('tick runs due once-schedule exactly once and records status', async () => {
  let now = 1000; const runs = [];
  const s = new Scheduler(memStore(), { now: () => now, run: async (x) => { runs.push(x.prompt); return { ok: true }; } });
  const item = s.create('S1', { kind: 'once', prompt: 'hi', runAt: 2000 });
  s.tick(); assert.strictEqual(runs.length, 0);
  now = 2500; s.tick(); s.tick(); await flush();
  assert.deepStrictEqual(runs, ['hi']);
  const got = s.list()[0];
  assert.strictEqual(got.id, item.id);
  assert.strictEqual(got.enabled, false);
  assert.strictEqual(got.lastStatus, 'ok');
});

test('interval does not stack while running and waits when canRun is false', async () => {
  let now = 0; let n = 0; let release; let allow = false;
  const s = new Scheduler(memStore(), { now: () => now, canRun: () => allow, run: () => { n++; return new Promise((r) => { release = r; }); } });
  s.create('S1', { kind: 'interval', prompt: 'p', everyMinutes: 1 });
  now = 61000; s.tick(); assert.strictEqual(n, 0); // no slot: stays due
  allow = true; s.tick(); assert.strictEqual(n, 1);
  now = 130000; s.tick(); assert.strictEqual(n, 1); // still running
  release({ ok: false, error: 'boom' }); await flush();
  assert.strictEqual(s.list()[0].lastStatus, 'error');
  assert.strictEqual(s.list()[0].lastError, 'boom');
  s.tick(); assert.strictEqual(n, 2);
});

test('update toggle, remove, removeForSession', () => {
  const s = new Scheduler(memStore(), { now: () => 0, run: async () => ({ ok: true }) });
  const a = s.create('S1', { kind: 'daily', prompt: 'p', time: '08:00' });
  s.create('S2', { kind: 'daily', prompt: 'q', time: '08:00' });
  assert.strictEqual(s.update(a.id, { enabled: false }).nextRunAt, null);
  assert.ok(s.update(a.id, { enabled: true }).nextRunAt > 0);
  s.removeForSession('S2'); assert.strictEqual(s.list().length, 1);
  assert.strictEqual(s.remove(a.id), true);
  assert.strictEqual(s.update('nope', {}), null);
});
