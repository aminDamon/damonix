import React, { useEffect, useState } from 'react';

// Marketing desk right-click → Email. Connects a Gmail account through Google OAuth (browser consent, no password).
// The client id is the user's own Google Cloud "Desktop app" OAuth client; tokens are encrypted by the main process.
export default function EmailConnectModal({ api, open, onClose }) {
  const [st, setSt] = useState(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open || !api.email) return;
    setErr(''); setClientSecret('');
    api.email.status().then((r) => { setSt(r); if (r?.clientId) setClientId(r.clientId); }).catch(() => setErr('Failed to load.'));
  }, [open, api]);

  if (!open) return null;

  const run = async (fn) => {
    setBusy(true); setErr('');
    try {
      const r = await fn();
      if (r?.ok === false) setErr(r.error || 'Failed.'); else { setSt(r); setClientSecret(''); }
    } catch { setErr('Failed.'); }
    setBusy(false);
  };

  return (
    <div className="modal-overlay fixed inset-0 z-[60] grid place-items-center bg-black/60" onMouseDown={onClose}>
      <div className="w-[520px] max-w-[92vw] rounded-xl border border-border bg-surface p-4 text-text shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-1 text-[13px] font-semibold">Marketing email (Gmail)</div>
        <div className="mb-3 text-[11px] text-text-dim">
          Connect with Google sign-in; no password is stored and tokens are encrypted by the OS. The agent can read mail and prepare drafts;
          every draft and every send needs your approval in a dialog.
        </div>
        {!api.email ? (
          <div className="text-[12px] text-text-mute">Not available in this preview.</div>
        ) : st?.connected ? (
          <>
            <div className="mb-2 text-[12px]">Connected as <span className="font-mono text-success">{st.email}</span></div>
            <label className="mb-3 flex items-center gap-2 text-[12px] text-text-dim">
              <input type="checkbox" checked={st.readEnabled} disabled={busy} onChange={(e) => run(() => api.email.setRead(e.target.checked))} />
              Allow the marketing agent to read my emails
            </label>
            <div className="flex gap-2">
              <button disabled={busy} onClick={() => run(() => api.email.disconnect())} className="h-8 px-3 rounded-lg border border-error/40 text-[13px] text-error hover:bg-error/10">Disconnect and delete credentials</button>
              <button onClick={onClose} className="ml-auto h-8 px-3 rounded-lg border border-border text-[13px] text-text-dim hover:bg-white/5">Close</button>
            </div>
          </>
        ) : (
          <>
            {st && !st.encryption && <div className="mb-2 text-[12px] text-error">OS secure storage is unavailable; connecting is disabled.</div>}
            <label className="mb-1 block text-[11px] text-text-dim">Google OAuth client id (Desktop app, Gmail API enabled)</label>
            <input dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="1234-abc.apps.googleusercontent.com"
              className="mb-2 w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] font-mono text-text outline-none focus:border-accent select-text" />
            <label className="mb-1 block text-[11px] text-text-dim">Client secret (only if Google gave you one)</label>
            <input dir="ltr" type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)}
              className="mb-3 w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] font-mono text-text outline-none focus:border-accent select-text" />
            <div className="flex gap-2">
              <button disabled={busy || !clientId.trim() || (st && !st.encryption)} onClick={() => run(() => api.email.connect({ clientId, clientSecret }))} className="btn-glow h-8 px-3 rounded-lg text-[13px] text-black disabled:opacity-50">
                {busy ? 'Waiting for Google…' : 'Connect with Google'}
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
