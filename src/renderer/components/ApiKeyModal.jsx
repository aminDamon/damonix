import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

const TITLES = {
  anthropic: 'Anthropic API Key',
  'openai-compatible': 'OpenAI-compatible API Key',
  'google-genai': 'Google AI Studio (Gemini) API Key',
};
const PLACEHOLDERS = {
  anthropic: 'sk-ant-...',
  'openai-compatible': 'API key',
  'google-genai': 'AIza...',
};

// Enter/replace/clear a direct API key for one provider (anthropic, openai-compatible, google-genai),
// safeStorage-encrypted on the main side (src/main/api-key-secrets.js). The plaintext key never comes
// back from the main process after saving. openai-compatible also lets the user pick a preset (OpenRouter/
// OpenAI/DeepSeek/Groq/Together/Custom URL - src/main/providers/openai-presets.js) and, for Custom, enter
// the base URL itself.
export default function ApiKeyModal({ api, providerId, status, onClose, onChanged }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [presets, setPresets] = useState([]);
  const [preset, setPreset] = useState(status?.preset || 'openrouter');
  const [baseURL, setBaseURL] = useState(status?.baseURL || '');
  const isOpenAiCompatible = providerId === 'openai-compatible';

  useEffect(() => {
    if (!isOpenAiCompatible) return;
    api.apiKey.presets().then((r) => { if (r?.ok) setPresets(r.presets); }).catch(() => {});
  }, [api, isOpenAiCompatible]);

  const save = async () => {
    setBusy(true); setError('');
    try {
      const extra = isOpenAiCompatible ? { preset, baseURL: preset === 'custom' ? baseURL.trim() : undefined } : undefined;
      const r = await api.apiKey.set(providerId, value.trim(), extra);
      if (!r?.ok) { setError(r?.error || 'Could not save the key.'); return; }
      setValue('');
      onChanged?.(r);
      onClose();
    } finally { setBusy(false); }
  };

  const clear = async () => {
    setBusy(true); setError('');
    try {
      const r = await api.apiKey.clear(providerId);
      onChanged?.(r);
      onClose();
    } finally { setBusy(false); }
  };

  return (
    <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div className="w-[420px] max-w-[94vw] max-h-[90dvh] overflow-y-auto rounded-xl border border-line bg-surface-2 p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="text-[14px] text-text">{TITLES[providerId] || 'API Key'}</div>
          <button onClick={onClose} className="text-text-mute hover:text-text"><X size={16} /></button>
        </div>
        <div className="text-[11px] text-text-mute">
          Used instead of a CLI to run agents directly against this provider's API. Stored encrypted on this device only.
        </div>
        {isOpenAiCompatible && (
          <div className="space-y-2">
            <select value={preset} onChange={(e) => setPreset(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-[13px] text-text outline-none focus:border-accent">
              {presets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            {preset === 'custom' && (
              <input
                value={baseURL}
                onChange={(e) => setBaseURL(e.target.value)}
                placeholder="https://your-endpoint/v1"
                className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-[13px] text-text outline-none focus:border-accent"
              />
            )}
          </div>
        )}
        <input
          type="password"
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={PLACEHOLDERS[providerId] || 'API key'}
          className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-[13px] text-text outline-none focus:border-accent"
        />
        {error && <div className="text-[11px] text-error">{error}</div>}
        <div className="flex items-center justify-between gap-2 pt-1">
          {status?.hasKey ? (
            <button onClick={clear} disabled={busy} className="text-[12px] text-error hover:text-error disabled:opacity-50">Clear saved key</button>
          ) : <span />}
          <button onClick={save} disabled={busy || !value.trim() || (isOpenAiCompatible && preset === 'custom' && !baseURL.trim())} className="btn-glow h-8 px-3 rounded-lg text-[12px] text-black disabled:opacity-50">
            {status?.hasKey ? 'Replace key' : 'Save key'}
          </button>
        </div>
      </div>
    </div>
  );
}
