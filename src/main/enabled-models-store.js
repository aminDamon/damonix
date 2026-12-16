'use strict';
/**
 * Per-provider set of model ids the user has manually enabled in the Provider settings tab (see
 * ProviderPanel.jsx's model catalog list). Empty by default - no model is enabled until the user turns
 * one on. Persisted the same way as api-key-secrets.js's records: one plain (non-secret) object in the
 * per-user settings store, keyed by provider id -> array of enabled model ids.
 */
function createEnabledModelsStore({ getRecord, setRecord }) {
  function list(providerId) {
    const r = getRecord(providerId);
    return Array.isArray(r) ? r : [];
  }

  function setEnabled(providerId, modelId, enabled) {
    const cur = new Set(list(providerId));
    if (enabled) cur.add(modelId); else cur.delete(modelId);
    const next = [...cur];
    setRecord(providerId, next);
    return next;
  }

  return { list, setEnabled };
}

module.exports = { createEnabledModelsStore };
