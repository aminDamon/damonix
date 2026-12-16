import React, { useEffect, useState } from 'react';

// seo desk right-click -> Analytics (also reachable from Settings). Connects a self-hosted or cloud Umami instance
// with an API token (no username/password). The seo and marketing agents get read-only analytics tools once connected.
export default function UmamiConnectModal({ api, open, onClose }) {
  const [st, setSt] = useState(null);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [websiteId, setWebsiteId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open || !api.umami) return;
    setErr(''); setToken('');
    api.umami.status().then((r) => { setSt(r); if (r?.url) setUrl(r.url); if (r?.websiteId) setWebsiteId(r.websiteId); }).catch(() => setErr('Failed to load.'));
  }, [open, api]);

  if (!open) return null;

  const run = async (fn) => {
    setBusy(true); setErr('');
    try {
      const r = await fn();
      if (r?.ok === false) setErr(r.error || 'Failed.'); else { setSt(r); setToken(''); }
    } catch { setErr('Failed.'); }
    setBusy(false);
  };

  return (
    <div className="modal-overlay fixed inset-0 z-[60] grid place-items-center bg-black/60" onMouseDown={onClose}>
      <div className="w-[520px] max-w-[92vw] rounded-xl border border-border bg-surface p-4 text-text shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-1 text-[13px] font-semibold">Umami Analytics</div>
        <div className="mb-3 text-[11px] text-text-dim">
          Connect a self-hosted or cloud Umami instance with an API token (no password). The seo and marketing agents get
          read-only traffic, pageview, referrer and event tools once connected.
        </div>
        {!api.umami ? (
          <div className="text-[12px] text-text-mute">Not available in this preview.</div>
        ) : st?.connected ? (
          <>
            <div className="mb-3 text-[12px]">
              Connected to <span className="font-mono text-success">{st.url}</span>
              {st.websiteId && <span className="text-text-dim"> · website {st.websiteId}</span>}
            </div>
            <div className="flex gap-2">
              <button disabled={busy} onClick={() => run(() => api.umami.disconnect())} className="h-8 px-3 rounded-lg border border-error/40 text-[13px] text-error hover:bg-error/10">Disconnect and delete credentials</button>
              <button onClick={onClose} className="ml-auto h-8 px-3 rounded-lg border border-border text-[13px] text-text-dim hover:bg-white/5">Close</button>
            </div>
          </>
        ) : (
          <>
            <label className="mb-1 block text-[11px] text-text-dim">Umami instance URL</label>
            <input dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://analytics.example.com"
              className="mb-2 w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] font-mono text-text outline-none focus:border-accent select-text" />
            <label className="mb-1 block text-[11px] text-text-dim">API token</label>
            <input dir="ltr" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)}
              className="mb-2 w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] font-mono text-text outline-none focus:border-accent select-text" />
            <label className="mb-1 block text-[11px] text-text-dim">Website ID</label>
            <input dir="ltr" value={websiteId} onChange={(e) => setWebsiteId(e.target.value)}
              className="mb-2 w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] font-mono text-text outline-none focus:border-accent select-text" />
            <div className="mb-3 text-[11px] text-text-mute">
              Find the API token in Umami under Settings → API Keys → Add API Key. The website id is in the website's settings URL.
            </div>
            <div className="flex gap-2">
              <button disabled={busy || !url.trim() || !token.trim() || !websiteId.trim()} onClick={() => run(() => api.umami.connect({ url, token, websiteId }))} className="btn-glow h-8 px-3 rounded-lg text-[13px] text-black disabled:opacity-50">
                {busy ? 'Connecting…' : 'Connect'}
              </button>
              <button onClick={onClose} className="ml-auto h-8 px-3 rounded-lg border border-border text-[13px] text-text-dim hover:bg-white/5">Close</button>
            </div>
          </>
        )}
        {err && <div className="mt-2 text-[12px] text-error">{err}</div>}
      </div>
    </div>
  );
}
