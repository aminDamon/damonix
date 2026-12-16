import React, { useEffect, useState } from 'react';

const DEFAULT_JSON = '{\n  "enabled": true\n}';

// Per-project blog activation. The JSON must contain "enabled": true|false.
// Projects without a saved config keep the blog employee disabled.
export default function BlogConfigPanel({ api, projectPath, open, labelCls, embedded = false }) {
  const [text, setText] = useState(DEFAULT_JSON);
  const [enabled, setEnabled] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open || !projectPath || !api.blog) return;
    setMsg(''); setErr('');
    api.blog.getConfig(projectPath).then((r) => {
      if (!r?.ok) { setErr(r?.error || 'Failed to load.'); return; }
      setEnabled(!!r.enabled);
      setText(r.config ? JSON.stringify(r.config, null, 2) : DEFAULT_JSON);
    }).catch(() => setErr('Failed to load.'));
  }, [open, projectPath, api]);

  const save = async () => {
    setMsg(''); setErr('');
    let cfg;
    try { cfg = JSON.parse(text); } catch { setErr('Invalid JSON.'); return; }
    const r = await api.blog.setConfig(projectPath, cfg);
    if (r?.ok) { setEnabled(!!r.enabled); setMsg('Saved. Clear context to apply.'); } else setErr(r?.error || 'Failed to save.');
  };

  const remove = async () => {
    setMsg(''); setErr('');
    const r = await api.blog.setConfig(projectPath, null);
    if (r?.ok) { setEnabled(false); setText(DEFAULT_JSON); setMsg('Config removed; blog is disabled.'); } else setErr(r?.error || 'Failed.');
  };

  if (!api.blog) return null;
  return (
    <section className={embedded ? 'space-y-3' : 'mt-9 space-y-3'}>
      <div className="flex items-center justify-between">
        <div className={labelCls}>Blog (this project)</div>
        <span className={`text-[11px] px-2 py-0.5 rounded-full border ${enabled ? 'text-success border-success/30 bg-success/10' : 'text-text-mute border-line'}`}>
          {enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 space-y-3">
        {!projectPath ? (
          <div className="text-[11px] text-text-mute">Open a session first.</div>
        ) : (
          <>
            <textarea
              dir="ltr"
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={5}
              className="w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] font-mono text-text outline-none focus:border-accent select-text"
            />
            <div className="flex gap-2">
              <button onClick={save} className="btn-glow h-9 px-3.5 rounded-lg text-[13px] text-black">Save</button>
              <button onClick={remove} className="h-9 px-3.5 rounded-lg border border-border text-[13px] text-text-dim hover:bg-white/5">Disable</button>
            </div>
            {msg && <div className="text-[12px] text-success">{msg}</div>}
            {err && <div className="text-[12px] text-error">{err}</div>}
          </>
        )}
      </div>
    </section>
  );
}
