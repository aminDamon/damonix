// Serialise read-modify-write per project (the stores used to be synchronous, hence atomic) and retry a whole
// operation when the server reports a conflict. Both are safe because every retried operation re-reads fresh data.
const MAX_ATTEMPTS = 4;

async function withConflictRetry(fn, attempts = MAX_ATTEMPTS) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (err) {
      if (!(err && err.code === 'CONFLICT') || i >= attempts) throw err;
    }
  }
}

class KeyedLock {
  constructor() { this.tails = new Map(); }
  run(key, fn) {
    const prev = this.tails.get(key) || Promise.resolve();
    const out = prev.then(() => fn(), () => fn());
    const tail = out.then(() => {}, () => {});
    this.tails.set(key, tail);
    tail.then(() => { if (this.tails.get(key) === tail) this.tails.delete(key); });
    return out;
  }
}

module.exports = { withConflictRetry, KeyedLock, MAX_ATTEMPTS };
