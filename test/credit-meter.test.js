const test = require('node:test');
const assert = require('node:assert');
const { createCreditMeter, creditsFor } = require('../src/main/credit-meter');

const memStore = () => { const m = {}; return { get: (k) => m[k], set: (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); } }; };

test('Claude / API-key: costUsd x10 credits, in integer milli-credits', () => {
  assert.strictEqual(creditsFor({ provider: 'claude', costKnown: true, costUsd: 0.1 }), 1000);
  assert.strictEqual(creditsFor({ provider: 'anthropic', costKnown: true, costUsd: 0.0123 }), 123);
  assert.strictEqual(creditsFor({ provider: 'claude', costKnown: true, costUsd: 0 }), 0);
});

test('Codex: tokens x model price x safety factor, rounded up', () => {
  // gpt-5: 1M in ($2.5) + 1M out ($10) = $12.5 -> x1.25 = $15.625 -> 156250 mc
  assert.strictEqual(creditsFor({ provider: 'codex', costKnown: false, costUsd: 0, model: 'gpt-5', input: 500000, cacheRead: 500000, output: 1000000 }), 156250);
  // unknown model falls back to the default price; always rounded up
  assert.strictEqual(creditsFor({ provider: 'codex', costKnown: false, costUsd: 0, model: 'x', input: 1, output: 0 }), 1);
});

test('record deducts the lease, tracks shortfall and queues an outbox record; ack removes it', () => {
  const store = memStore();
  const m = createCreditMeter({ store, newRef: (() => { let i = 0; return () => `r${++i}`; })() });
  m.setLease(1500);
  m.record({ provider: 'claude', costKnown: true, costUsd: 0.1, sessionId: 's', agent: 'coding' });
  m.record({ provider: 'claude', costKnown: true, costUsd: 0.1 });
  assert.deepStrictEqual(m.state(), { leaseMc: 0, spentMc: 2000, shortfallMc: 500, outbox: 2 });
  assert.deepStrictEqual(m.pending().map((r) => r.ref), ['r1', 'r2']);
  assert.strictEqual(m.record({ provider: 'claude', costKnown: true, costUsd: 0 }), null);
  m.ack(['r1']);
  assert.deepStrictEqual(m.pending().map((r) => r.ref), ['r2']);
  const again = createCreditMeter({ store }); // persisted
  assert.strictEqual(again.state().outbox, 1);
});

test('sink: records are handed to the external outbox and the local lease is not deducted twice', () => {
  const got = [];
  const m = createCreditMeter({ store: memStore(), sink: (r) => { got.push(r); return { ok: true }; }, newRef: () => 'x1' });
  m.setLease(5000);
  m.record({ provider: 'claude', costKnown: true, costUsd: 0.1 });
  assert.deepStrictEqual(got, [{ ref: 'x1', costMc: 1000 }]);
  assert.deepStrictEqual(m.state(), { leaseMc: 5000, spentMc: 1000, shortfallMc: 0, outbox: 0 });
  // sink refusing (license off / invalid) -> falls back to the meter's own outbox and lease
  const f = createCreditMeter({ store: memStore(), sink: () => ({ ok: false }) });
  f.setLease(400);
  f.record({ provider: 'claude', costKnown: true, costUsd: 0.1 });
  assert.deepStrictEqual(f.state(), { leaseMc: 0, spentMc: 1000, shortfallMc: 600, outbox: 1 });
});
