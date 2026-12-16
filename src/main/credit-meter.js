// Client-side credit meter for the license system. Turns each finished turn into credits, deducts the local lease and
// queues a record in an outbox for the server (credit_ledger is unique on (user_id, ref), so `ref` is the idempotency key).
//
// Units: integer milli-credits (mc; 1 credit = 1000 mc), the same unit as server/src/plans.js (CREDITS_PER_USD = 10).
// Pricing:
//   - Claude and API-key providers: real costUsd of the turn x 10 credits.
//   - Codex: the CLI reports no real cost (agent-manager emits costKnown:false / costUsd:0), so credits come from tokens x
//     the model's CODEX_PRICE x CODEX_SAFETY, rounded UP. Cached input tokens are billed as input (conservative).
// This accumulator is deliberately separate from goal.spentUsd and the Usage table: those stay real money only.
// Pure logic + an injectable store (get/set); no Electron, no network. Flushing the outbox is done by the server link.

const crypto = require('crypto');
const { CODEX_PRICE, CODEX_DEFAULT_PRICE } = require('./providers/codex-runtime');

const CREDITS_PER_USD = 10;
const MC_PER_CREDIT = 1000;
const CODEX_SAFETY = 1.25; // Codex price is an estimate: bill 25% above it
const OUTBOX_MAX = 5000; // hard cap so a long offline period cannot grow the store forever
const STORE_KEY = 'creditMeter';

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
/** Round away float noise (0.1*10*1000 = 1000.0000000000001) before ceil so exact amounts do not gain a milli-credit. */
const ceilMc = (x) => Math.ceil(Math.round(x * 1e6) / 1e6);

/** Milli-credits for one usage event (the payload of AgentManager's 'usage' event). Always an integer >= 0. */
function creditsFor(u) {
  if (!u) return 0;
  if (u.provider === 'codex' || u.costKnown === false) {
    const price = CODEX_PRICE[u.model] || CODEX_DEFAULT_PRICE;
    const inTok = num(u.input) + num(u.cacheRead) + num(u.cacheWrite);
    const usd = (inTok * price.input + num(u.output) * price.output) / 1_000_000;
    return ceilMc(usd * CODEX_SAFETY * CREDITS_PER_USD * MC_PER_CREDIT);
  }
  return ceilMc(num(u.costUsd) * CREDITS_PER_USD * MC_PER_CREDIT);
}

/**
 * `sink({ ref, costMc })` (optional) hands each record to a persistent outbox owned by someone else (the license client, whose
 * balance already minus its pending outbox = the live lease). When it returns { ok: true } the record is NOT kept in this
 * meter's own outbox and the local lease is not touched (no double deduction). Without a sink, or when it refuses / throws,
 * the meter keeps the record in its own outbox and deducts its own local lease as a fallback.
 */
function createCreditMeter({ store, sink = null, now = Date.now, newRef = () => crypto.randomUUID() } = {}) {
  const fresh = () => ({ leaseMc: 0, spentMc: 0, shortfallMc: 0, outbox: [] });
  let st = fresh();
  const load = () => {
    st = fresh();
    try {
      const saved = store && typeof store.get === 'function' ? store.get(STORE_KEY) : null;
      if (saved && typeof saved === 'object') st = { ...fresh(), ...saved, outbox: Array.isArray(saved.outbox) ? saved.outbox : [] };
    } catch { /* corrupt entry: start fresh */ }
  };
  load();
  const save = () => { if (store && typeof store.set === 'function') store.set(STORE_KEY, st); };

  return {
    creditsFor,
    /** Re-read from the store (the per-user store was switched on sign-in / sign-out). */
    reload: load,
    /** Meter one turn: deduct the lease (clamped at 0, the overrun goes to shortfallMc) and queue the record. Returns it (null when 0 mc). */
    record(u) {
      const mc = creditsFor(u);
      if (mc <= 0) return null;
      st.spentMc += mc;
      const rec = {
        ref: newRef(), at: now(), mc,
        sessionId: u.sessionId || null, taskId: u.taskId || null, agent: u.agent || null,
        provider: u.provider || null, model: u.model || null,
        tokens: { input: num(u.input), cacheWrite: num(u.cacheWrite), cacheRead: num(u.cacheRead), output: num(u.output) },
      };
      let delegated = false;
      if (typeof sink === 'function') {
        try { const r = sink({ ref: rec.ref, costMc: mc }); delegated = !!(r && r.ok); } catch { delegated = false; }
      }
      if (delegated) { save(); return rec; }
      const used = Math.min(st.leaseMc, mc);
      st.leaseMc -= used;
      st.shortfallMc += mc - used;
      st.outbox.push(rec);
      if (st.outbox.length > OUTBOX_MAX) st.outbox.splice(0, st.outbox.length - OUTBOX_MAX);
      save();
      return rec;
    },
    /** Replace the local lease (credits granted by the server), in mc. */
    setLease(mc) { st.leaseMc = Math.max(0, Math.floor(Number(mc) || 0)); save(); },
    /** Records not yet acknowledged by the server, oldest first. */
    pending(limit = 100) { return st.outbox.slice(0, limit); },
    /** Drop records the server accepted (by ref). */
    ack(refs) { const done = new Set(refs || []); st.outbox = st.outbox.filter((r) => !done.has(r.ref)); save(); },
    state() { return { leaseMc: st.leaseMc, spentMc: st.spentMc, shortfallMc: st.shortfallMc, outbox: st.outbox.length }; },
  };
}

module.exports = { createCreditMeter, creditsFor, CREDITS_PER_USD, MC_PER_CREDIT, CODEX_SAFETY, OUTBOX_MAX };
