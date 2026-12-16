import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, AlertCircle } from 'lucide-react';

const fmtPrice = (perToken) => {
  if (!perToken) return '—';
  const per1M = perToken * 1_000_000;
  return per1M >= 1 ? `$${per1M.toFixed(2)}/M` : `$${per1M.toFixed(3)}/M`;
};
const fmtCtx = (n) => (n ? (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)) : '—');

// Full live model list for one connected API-key provider (fetched from the provider's own /models endpoint -
// see main/providers/model-catalog.js), with a manual enable/disable checkbox per model. Nothing is enabled by
// default; aminDamon's auto model-pick only draws from the enabled set (src/main/orchestrator.js applyPick).
export default function ModelCatalogPanel({ api, providerId }) {
  const [models, setModels] = useState(null);
  const [enabled, setEnabled] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState(null);

  const load = async (force = false) => {
    setLoading(true); setError('');
    try {
      const r = await api.modelCatalog.get(providerId, { force });
      if (!r?.ok) { setError(r?.error || 'Could not load models.'); setModels(null); return; }
      setModels(r.models);
      setEnabled(new Set(r.enabled || []));
    } catch (e) {
      setError(e.message || 'Could not load models.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [providerId]);

  const toggle = async (modelId) => {
    const next = !enabled.has(modelId);
    setBusyId(modelId);
    setEnabled((prev) => { const s = new Set(prev); if (next) s.add(modelId); else s.delete(modelId); return s; });
    try {
      const r = await api.modelCatalog.setEnabled(providerId, modelId, next);
      if (r?.ok) setEnabled(new Set(r.enabled));
    } finally {
      setBusyId(null);
    }
  };

  const filtered = useMemo(() => {
    if (!models) return [];
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => m.id.toLowerCase().includes(q) || (m.label || '').toLowerCase().includes(q));
  }, [models, query]);

  return (
    <div className="border-t border-white/[0.06] px-3.5 py-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] text-text-mute">
          {models ? `${enabled.size} enabled of ${models.length} models` : 'Loading models…'}
        </div>
        <button onClick={() => load(true)} disabled={loading} className="flex items-center gap-1 text-[11px] text-text-dim hover:text-text disabled:opacity-50">
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-1.5 text-[11px] text-warning">
          <AlertCircle size={12} /> {error}
        </div>
      )}

      {models && models.length > 0 && (
        <>
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-mute" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${models.length} models…`}
              className="w-full rounded-lg border border-border bg-bg pl-7 pr-2.5 py-1.5 text-[12px] text-text outline-none focus:border-accent"
            />
          </div>
          <div className="max-h-64 overflow-y-auto rounded-lg border border-white/[0.06] divide-y divide-white/[0.05]">
            {filtered.map((m) => {
              const isOn = enabled.has(m.id);
              return (
                <label key={m.id} className="flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-white/[0.03] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isOn}
                    disabled={busyId === m.id}
                    onChange={() => toggle(m.id)}
                    className="shrink-0 accent-accent"
                  />
                  <div className="min-w-0 flex-1">
                    <div className={`text-[12px] truncate ${isOn ? 'text-text' : 'text-text-dim'}`}>{m.label || m.id}</div>
                    <div className="text-[10px] text-text-mute truncate">{m.id}</div>
                  </div>
                  <div className="text-[10px] text-text-mute text-right shrink-0 w-24">
                    {m.pricing ? <>{fmtPrice(m.pricing.prompt)} in</> : '—'}
                  </div>
                  <div className="text-[10px] text-text-mute text-right shrink-0 w-20">ctx {fmtCtx(m.contextLength)}</div>
                </label>
              );
            })}
            {filtered.length === 0 && <div className="px-2.5 py-3 text-[11px] text-text-mute text-center">No models match "{query}".</div>}
          </div>
        </>
      )}

      {models && models.length === 0 && !error && (
        <div className="text-[11px] text-text-mute">This provider returned no models.</div>
      )}

      <div className="text-[10px] text-text-mute leading-relaxed">
        No model is enabled by default. aminDamon only auto-picks a model (to save credits) from the ones you enable here;
        you can still choose any model manually per agent regardless of this list.
      </div>
    </div>
  );
}
