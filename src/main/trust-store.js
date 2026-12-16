// Per-agent trust score from the user's 👍/👎 feedback, persisted in electron-store.
// Shape: agentTrust = { [agentId]: { up, down } }
class TrustStore {
  constructor(store) {
    this.store = store;
  }

  getAll() {
    return this.store.get('agentTrust') || {};
  }

  // Votes the given agents up or down. `agents` = ids from the reply's hand-off trail.
  vote(agents, vote) {
    if (vote !== 'up' && vote !== 'down') throw new Error('vote must be "up" or "down"');
    const all = { ...this.getAll() };
    for (const id of new Set((agents || []).map(String))) {
      if (!id) continue;
      const cur = all[id] || { up: 0, down: 0 };
      all[id] = { ...cur, [vote]: cur[vote] + 1 };
    }
    this.store.set('agentTrust', all);
    return all;
  }

  reset() {
    this.store.set('agentTrust', {});
    return {};
  }
}

module.exports = TrustStore;
