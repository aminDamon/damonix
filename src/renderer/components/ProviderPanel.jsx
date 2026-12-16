import React, { useEffect, useState } from 'react';
import { RefreshCw, LogIn, KeyRound, CheckCircle2, AlertCircle, XCircle } from 'lucide-react';
import ApiKeyModal from './ApiKeyModal.jsx';
import ModelCatalogPanel from './ModelCatalogPanel.jsx';

const API_KEY_PROVIDER_IDS = ['anthropic', 'openai-compatible', 'google-genai'];
const CHOICES = [['auto', 'Auto'], ['claude', 'Claude'], ['codex', 'Codex'], ['anthropic', 'Anthropic'], ['openai-compatible', 'OpenAI-compat'], ['google-genai', 'Gemini']];
const ALL_PROVIDER_IDS = ['claude', 'codex', ...API_KEY_PROVIDER_IDS];
// Providers with their own live /models endpoint to list and enable/disable models against (see model-catalog.js).
const CATALOG_PROVIDER_IDS = API_KEY_PROVIDER_IDS;

export function providerStatus(p) {
  if (!p) return { text: 'checking…', cls: 'text-text-mute', Icon: AlertCircle };
  if (!p.installed) return { text: 'not installed', cls: 'text-text-mute', Icon: XCircle };
  if (!p.loggedIn) return { text: 'not logged in', cls: 'text-warning', Icon: AlertCircle };
  return { text: p.account ? `connected · ${p.account}` : 'connected', cls: 'text-success', Icon: CheckCircle2 };
}

// Header chip showing the active provider; click opens settings.
export function ProviderChip({ state, onClick }) {
  if (!state) return null;
  const p = state.active ? state.providers[state.active] : null;
  const ok = state.activeReady;
  return (
    <button onClick={onClick} title={p ? `${p.label}: ${providerStatus(p).text}` : 'No provider found'}
      className={`flex items-center gap-1.5 text-[12px] transition-colors ${ok ? 'text-success' : 'text-warning'} hover:text-accent`}>
      <span className={`w-1.5 h-1.5 rounded-full ${ok ? 'bg-success' : 'bg-warning'}`} />
      {p ? p.label : 'No provider'}
    </button>
  );
}

// Shows which model (+ effort) aminDamon runs with in this chat; tooltip lists every agent's model + effort.
// Click opens the model picker for Codex and API-key providers, or Settings for Claude Code.
export function ModelChip({ models, sessionId, onClick }) {
  const [open, setOpen] = useState(false);
  if (!models) return null;
  const tip = Object.entries(models.agents || {}).map(([a, m]) => `${a}: ${m.label}${m.effortLabel ? ` · ${m.effortLabel}` : ''}`).join('\n');
  const amin = models.amin || {};
  const canPick = models.provider === 'codex' || API_KEY_PROVIDER_IDS.includes(models.provider);
  return (
    <div className="relative">
      <button onClick={() => (canPick ? setOpen((v) => !v) : onClick?.())} title={tip} data-testid="amin-model-chip"
        className="flex items-center gap-1.5 text-[12px] text-text-dim hover:text-accent transition-colors">
        aminDamon · {amin.label}{amin.effortLabel ? ` · ${amin.effortLabel}` : ''}
      </button>
      {open && canPick && (
        <>
          <div className="fixed inset-0 z-[20]" onClick={() => setOpen(false)} />
          <div className="absolute bottom-6 left-0 z-[21] w-64 rounded-xl border border-line bg-surface shadow-2xl p-2 max-h-72 overflow-y-auto">
            <div className="px-1.5 pb-1.5 text-[10px] uppercase tracking-wider text-text-dim">aminDamon's default model</div>
            {(models.list || []).length === 0 && (
              <div className="px-1.5 py-2 text-[11px] text-text-mute">No model enabled yet for this provider — enable some in Settings → Provider → Models.</div>
            )}
            {(models.list || []).map((m) => (
              <button key={m.id} onClick={async () => { await window.damon?.models?.setChoice(sessionId, 'aminDamon', m.id); setOpen(false); }}
                className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-[12px] truncate ${amin.id === m.id ? 'bg-accent/15 text-text' : 'text-text-dim hover:bg-white/[0.06]'}`}>
                <span className="truncate">{m.label}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function AccountLimits({ providerId, api }) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    let active = true;
    async function load() {
      let result;
      try { result = await api?.provider?.limits?.(providerId); } catch { /* CLI unavailable */ }
      if (active) setSnapshot({ ...result, checkedAt: Date.now() });
    }
    load();
    return () => { active = false; };
  }, [providerId, api]);
  const hasData = !!(snapshot?.windows?.length || snapshot?.balance != null);
  return (
    <div className="space-y-2 border-t border-line px-3.5 py-2.5 text-[11px] text-text-dim" aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-text">Account limits</span>
        {hasData && <span>Checked {new Date(snapshot.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
      </div>
      {!snapshot && <div>Checking limits…</div>}
      {snapshot && !hasData && <div>Limits unavailable for this account. Use Re-check to try again.</div>}
      {snapshot?.windows?.map((row, i) => (
        <div key={row.label + i}>
          <div className="flex items-baseline justify-between gap-2">
            <span>{row.label}</span>
            <span className="tabular-nums text-text">{row.remaining.toLocaleString(undefined, { maximumFractionDigits: 2 })}% remaining</span>
          </div>
          <div className="my-1 h-1 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
            <div className={row.remaining <= 10 ? 'h-full bg-warning' : 'h-full bg-accent'} style={{ width: row.remaining + '%' }} />
          </div>
          {row.resetsAt != null && <div>Resets {new Date(row.resetsAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>}
        </div>
      ))}
      {snapshot?.balance != null && <div className="flex justify-between gap-2"><span>Credit balance</span><span className="tabular-nums text-text">{snapshot.balance}</span></div>}
    </div>
  );
}

export default function ProviderPanel({ provider, api, labelCls, embedded = false }) {
  const { state, busy, recheck, setChoice, login } = provider;
  const [keyModalFor, setKeyModalFor] = useState(null); // provider id, or null when closed
  const [modelsFor, setModelsFor] = useState(null); // provider id whose model catalog is expanded, or null
  return (
    <section className={embedded ? 'space-y-3' : 'mt-9 space-y-3'}>
      <div className="flex items-center justify-between">
        <div className={labelCls}>AI Provider</div>
        <button onClick={recheck} disabled={busy} className="flex items-center gap-1 text-[11px] text-text-dim hover:text-text disabled:opacity-50">
          <RefreshCw size={12} className={busy ? 'animate-spin' : ''} /> Re-check
        </button>
      </div>
      <div className="flex flex-wrap rounded-lg border border-line overflow-hidden text-[12px]">
        {CHOICES.map(([id, name]) => (
          <button key={id} onClick={() => setChoice(id)}
            className={`flex-1 py-2 ${state?.choice === id ? 'bg-accent/20 text-text' : 'text-text-dim hover:bg-white/5'}`}>{name}</button>
        ))}
      </div>
      <div className="space-y-2">
        {ALL_PROVIDER_IDS.map((id) => {
          const p = state?.providers?.[id];
          const st = providerStatus(p);
          const isKey = API_KEY_PROVIDER_IDS.includes(id);
          const canShowModels = CATALOG_PROVIDER_IDS.includes(id) && p?.loggedIn;
          const modelsOpen = modelsFor === id;
          return (
            <div key={id} className="rounded-xl border border-white/[0.08] bg-white/[0.02]">
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="text-[13px] text-text">
                    {p?.label || id}{state?.active === id && <span className="ml-1.5 text-[10px] text-accent">active</span>}
                  </div>
                  <div className={`flex items-center gap-1 text-[11px] truncate mt-0.5 ${st.cls}`}>
                    <st.Icon size={11} /> {st.text}{p?.version ? ` · v${p.version}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canShowModels && (
                    <button onClick={() => setModelsFor(modelsOpen ? null : id)}
                      className={`h-8 px-2.5 rounded-lg text-[12px] flex items-center gap-1 border ${modelsOpen ? 'border-accent/50 text-accent bg-accent/10' : 'border-line text-text-dim hover:bg-white/5'}`}>
                      Models
                    </button>
                  )}
                  {isKey ? (
                    <button onClick={() => setKeyModalFor(id)} className="btn-glow h-8 px-2.5 rounded-lg text-[12px] text-black flex items-center gap-1">
                      <KeyRound size={12} /> {p?.loggedIn ? 'Change' : 'Enter key'}
                    </button>
                  ) : p?.installed && !p.loggedIn && (
                    <button onClick={() => login(id)} className="btn-glow h-8 px-2.5 rounded-lg text-[12px] text-black flex items-center gap-1">
                      <LogIn size={12} /> Login
                    </button>
                  )}
                </div>
              </div>
              {!isKey && p?.loggedIn && <AccountLimits key={state.checkedAt} providerId={id} api={api} />}
              {modelsOpen && <ModelCatalogPanel api={api} providerId={id} />}
            </div>
          );
        })}
      </div>
      {state?.needsChoice && (
        <div className="text-[11px] text-warning">Both providers are ready. Pick one above (Claude Code is used until you do).</div>
      )}
      <div className="text-[11px] text-text-mute leading-relaxed">Codex uses the model configured in its CLI and Playwright for browser work. Direct API key providers have limited browser and MCP support.</div>
      {keyModalFor && api?.apiKey && (
        <ApiKeyModal
          api={api}
          providerId={keyModalFor}
          status={state?.providers?.[keyModalFor]}
          onClose={() => setKeyModalFor(null)}
          onChanged={() => recheck()}
        />
      )}
    </section>
  );
}
