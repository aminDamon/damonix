'use strict';
/**
 * Live model list per API-key provider (anthropic, openai-compatible, google-genai), fetched from the
 * provider's own /models endpoint with the user's stored key - not the hardcoded MODEL_CATALOG in
 * shared/constants.js (that one only seeds the free-text model field and aminDamon's AUTO_PICK guide).
 * Used by the Provider settings tab so the user can see and enable/disable every model the account can
 * actually reach (e.g. OpenRouter's ~600), with context length and $/token pricing as the provider reports
 * them. Cached in memory per (provider, key, baseURL) for CACHE_TTL_MS so re-opening the panel is instant.
 */
const https = require('https');

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // cacheKey -> { at, value: { ok, models } }

function get(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: 15000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('Bad JSON from provider: ' + e.message)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
  });
}

/** OpenAI-Chat-Completions-compatible endpoints (OpenRouter/OpenAI/DeepSeek/Groq/Together/custom) all serve GET {baseURL}/models. */
async function fetchOpenAiCompatible({ key, baseURL }) {
  const base = String(baseURL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
  const json = await get(`${base}/models`, { Authorization: `Bearer ${key}` });
  const list = json.data || json.models || [];
  return list.map((m) => ({
    id: m.id || m.name,
    label: m.name || m.id,
    contextLength: m.context_length || m.context_window || null,
    pricing: m.pricing
      ? { prompt: Number(m.pricing.prompt) || 0, completion: Number(m.pricing.completion) || 0 }
      : null,
  })).filter((m) => m.id);
}

async function fetchAnthropic({ key }) {
  const json = await get('https://api.anthropic.com/v1/models?limit=1000', { 'x-api-key': key, 'anthropic-version': '2023-06-01' });
  const list = json.data || [];
  return list.map((m) => ({ id: m.id, label: m.display_name || m.id, contextLength: null, pricing: null }));
}

async function fetchGoogleGenai({ key }) {
  const json = await get(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=1000`, {});
  const list = json.models || [];
  return list
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => ({ id: String(m.name || '').replace(/^models\//, ''), label: m.displayName || m.name, contextLength: m.inputTokenLimit || null, pricing: null }));
}

const FETCHERS = { anthropic: fetchAnthropic, 'openai-compatible': fetchOpenAiCompatible, 'google-genai': fetchGoogleGenai };

/** { ok, models: [{id,label,contextLength,pricing}] } | { ok:false, error }. `cfg` is apiKeyStore.getConfig(providerId)'s shape. */
async function fetchModels(providerId, cfg, { force = false } = {}) {
  const fetcher = FETCHERS[providerId];
  if (!fetcher) return { ok: false, error: `No model catalog for provider "${providerId}".` };
  if (!cfg || !cfg.key) return { ok: false, error: 'No API key saved for this provider.' };
  const cacheKey = `${providerId}::${cfg.key}::${cfg.baseURL || ''}`;
  const hit = cache.get(cacheKey);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  let value;
  try {
    const models = (await fetcher(cfg)).sort((a, b) => a.id.localeCompare(b.id));
    value = { ok: true, models };
  } catch (e) {
    value = { ok: false, error: e.message };
  }
  cache.set(cacheKey, { at: Date.now(), value });
  return value;
}

function clearCache() { cache.clear(); }

module.exports = { fetchModels, clearCache };
