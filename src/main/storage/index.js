// Picks the backend for a project path (bindings.resolve) and bundles the shared plumbing for both stores.
const Bindings = require('./bindings');
const { MemoryCredentials } = require('./credentials');
const { ServerClient } = require('./server-client');
const { KeyedLock, withConflictRetry } = require('./retry');

/**
 * Shared runtime for CabinetStore: { bindings, client, lock }. `opts` (all optional):
 * { bindings, credentials, client, fetchImpl }. Without opts every project is local.
 */
function createRuntime(store, opts = {}) {
  const bindings = opts.bindings || new Bindings(store);
  const client = opts.client || new ServerClient({ credentials: opts.credentials || new MemoryCredentials(), fetchImpl: opts.fetchImpl });
  return { bindings, client, lock: new KeyedLock() };
}

/** Serialise per project and retry the whole read-modify-write on CONFLICT. */
const transaction = (rt, p, fn) => rt.lock.run(p, () => withConflictRetry(fn));

module.exports = { createRuntime, transaction, Bindings, MemoryCredentials, ServerClient };
