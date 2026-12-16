import React, { useCallback, useEffect, useState } from 'react';
import { Images, ExternalLink, Loader2, Trash2 } from 'lucide-react';

// API keys for the video agent's stock media and captions. The main process verifies, encrypts and keeps them;
// the renderer only learns whether a key is saved.
const ROWS = [
  { id: 'pexels', label: 'Pexels', use: 'Stock video and photos' },
  { id: 'pixabay', label: 'Pixabay', use: 'Stock video and photos' },
  { id: 'freesound', label: 'Freesound', use: 'Music and sound effects (commercial-use licences only)' },
  { id: 'elevenlabs', label: 'ElevenLabs', use: 'Captions: speech-to-text. The audio is uploaded to ElevenLabs and uses your credits' },
];

export function MediaKeysCard({ api }) {
  const [saved, setSaved] = useState(null);
  const [inputs, setInputs] = useState({});
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null); // { kind: 'ok'|'err'|'warn', text }

  const load = useCallback(() => {
    api?.status?.().then((r) => { if (r?.ok) setSaved(r.providers); }).catch(() => setMsg({ kind: 'err', text: 'Could not read the saved keys.' }));
  }, [api]);
  useEffect(() => { load(); }, [load]);

  const run = async (id, fn, okText) => {
    setBusy(id); setMsg(null);
    try {
      const r = await fn();
      if (!r?.ok) setMsg({ kind: 'err', text: r?.error || 'Failed.' });
      else {
        if (r.providers) {
          setSaved(r.providers);
          setInputs((v) => ({ ...v, [id]: '' }));
        }
        if (r.warning) setMsg({ kind: 'warn', text: r.warning });
        else if (okText) setMsg({ kind: 'ok', text: okText });
      }
    } catch (e) { setMsg({ kind: 'err', text: e.message || 'Failed.' }); }
    setBusy('');
  };

  if (!api) return <section className="text-[12.5px] text-text-mute">Stock media keys are unavailable in this preview.</section>;

  const msgCls = msg?.kind === 'ok' ? 'border-success/40 bg-success/10 text-success' : msg?.kind === 'err' ? 'border-error/40 bg-error/10 text-error' : 'border-line bg-white/[0.02] text-warning';

  return (
    <section className="space-y-3 text-[12.5px]" data-testid="media-keys">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-white/[0.02] p-3">
        <Images size={18} className="shrink-0 text-accent" />
        <div>
          <div className="text-[13px] font-medium text-text">Stock media & captions</div>
          <div className="text-[12px] text-text-dim">Free API keys, each optional. Keys are stored encrypted. Start a new video chat after saving.</div>
        </div>
      </div>

      {ROWS.map((row) => {
        const has = !!saved?.[row.id];
        const value = inputs[row.id] || '';
        return (
          <div key={row.id} className="space-y-1.5" data-testid={`media-key-${row.id}`}>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-text">{row.label}</span>
              <span className={has ? 'text-success' : 'text-text-mute'}>{has ? 'Key saved' : 'No key'}</span>
              <span className="text-text-mute">{row.use}</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="password"
                dir="ltr"
                autoComplete="off"
                value={value}
                onChange={(e) => setInputs((v) => ({ ...v, [row.id]: e.target.value }))}
                placeholder={has ? 'Paste a new key to replace' : `${row.label} API key`}
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-transparent px-2 text-[12.5px] text-text outline-none focus:border-accent"
              />
              <button type="button" disabled={!!busy || !value.trim()} onClick={() => run(row.id, () => api.save({ provider: row.id, key: value }), `${row.label} key saved.`)} className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] font-medium text-black disabled:opacity-40" style={{ background: '#10b981' }}>
                {busy === row.id && <Loader2 size={13} className="animate-spin" />}Save
              </button>
              <button type="button" disabled={!!busy} onClick={() => run(row.id, () => api.openSite(row.id))} className="flex h-8 items-center gap-1.5 rounded-lg border border-line px-2 text-text-dim hover:bg-white/5 disabled:opacity-40" title={`Get a ${row.label} key`}>
                <ExternalLink size={13} />Get key
              </button>
              {has && (
                <button type="button" disabled={!!busy} onClick={() => run(row.id, () => api.remove(row.id), `${row.label} key removed.`)} className="flex h-8 items-center rounded-lg border border-error/40 px-2 text-error hover:bg-error/10 disabled:opacity-40" title={`Remove the ${row.label} key`}>
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>
        );
      })}
      {msg && <div className={`rounded-lg border p-2 ${msgCls}`}>{msg.text}</div>}
    </section>
  );
}
