'use strict';
/**
 * Multi-provider API key storage: one sealed record per provider id (anthropic, openai-compatible,
 * google-genai), same safeStorage pattern as email-connect.js's OAuth token and the original
 * anthropic-secrets.js. Only the base64 ciphertext is ever persisted; a plaintext key is returned only
 * via getKey(), the in-process accessor used to build outgoing API requests - never sent to the renderer.
 *
 * openai-compatible also carries `preset` (an id from providers/openai-presets.js) and, for the 'custom'
 * preset, a `baseURL` alongside the key - both plain (not secret), so they ride in the same record
 * unsealed next to `enc`.
 */
const KEY_PATTERNS = {
  anthropic: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
  'openai-compatible': /^.{10,}$/, // no fixed prefix across OpenAI/OpenRouter/DeepSeek/Groq/Together/custom
  'google-genai': /^.{10,}$/,
};

function createApiKeyStore({ getRecord, setRecord, safeStorage }) {
  const canEncrypt = () => !!(safeStorage && safeStorage.isEncryptionAvailable());
  const seal = (plain) => safeStorage.encryptString(plain).toString('base64');
  const unseal = (enc) => safeStorage.decryptString(Buffer.from(enc, 'base64'));

  function status(providerId) {
    const r = getRecord(providerId);
    return { ok: true, hasKey: !!(r && r.enc), encryption: canEncrypt(), preset: (r && r.preset) || null, baseURL: (r && r.baseURL) || null };
  }

  function setKey(providerId, raw, extra = {}) {
    if (!canEncrypt()) return { ok: false, error: 'Secure storage (OS encryption) is not available; refusing to store the key.' };
    const key = String(raw || '').trim();
    const re = KEY_PATTERNS[providerId];
    if (!re || !re.test(key)) return { ok: false, error: 'That does not look like a valid API key.' };
    const rec = { enc: seal(key) };
    if (extra.preset) rec.preset = String(extra.preset);
    if (extra.baseURL) rec.baseURL = String(extra.baseURL).trim();
    setRecord(providerId, rec);
    return status(providerId);
  }

  function clearKey(providerId) {
    setRecord(providerId, null);
    return status(providerId);
  }

  /** Plaintext key + any non-secret config (preset/baseURL) for building an outgoing request. Never sent to the renderer. */
  function getConfig(providerId) {
    const r = getRecord(providerId);
    if (!r || !r.enc) return null;
    try { return { key: unseal(r.enc), preset: r.preset || null, baseURL: r.baseURL || null }; } catch { return null; }
  }

  return { status, setKey, clearKey, getConfig };
}

module.exports = { createApiKeyStore, KEY_PATTERNS };
