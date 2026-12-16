'use strict';
const { UsageCalibrator } = require('../usage-calibration');
const { tokensOf } = require('../autopilot-store');

// Each sampler owns its readings, open segments and mission trackers. Codex
// calibration measures Damonix turns in budget tokens, without inventing a price.
function createQuotaFeed({ provider, readLimits, store, active, now, log }) {
  let tokens = 0;
  let previous = provider();
  const samplers = {};
  for (const id of ['claude', 'codex']) {
    samplers[id] = new UsageCalibrator({
      provider: id, store, active, now, log, enabled: () => provider() === id,
      readLimits: () => readLimits(id),
      scanner: id === 'codex' ? { scan() { const spend = tokens; tokens = 0; return { tokens: spend, usd: 0 }; } } : null,
    });
  }
  const current = () => samplers[provider()];
  return {
    record(turn) { if (turn.provider === 'codex') tokens += tokensOf(turn); },
    switched() {
      if (previous === provider()) return false;
      previous = provider();
      const sampler = current();
      if (sampler) {
        sampler.state.last = sampler.state.latest = null;
        sampler.lastTry = 0;
      }
      tokens = 0;
      return true;
    },
    view: () => current()?.view() || { latest: null, rates: {}, error: null },
    sample: () => current()?.sample() || Promise.resolve(null),
    tracker: (id) => current()?.tracker(id),
    track: (id) => current()?.track(id),
    untrack: (id) => Object.values(samplers).forEach((sampler) => sampler.untrack(id)),
    onChange(fn) {
      const subs = Object.values(samplers).map((s) => s.onChange(() => { if (s === current()) fn(); }));
      return () => subs.forEach((off) => off());
    },
    start: () => Object.values(samplers).forEach((s) => s.start()),
    stop: () => Object.values(samplers).forEach((s) => s.stop()),
  };
}
module.exports = { createQuotaFeed };
