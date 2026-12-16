import React, { useEffect, useState } from 'react';

const TEMPLATE = '{\n  "language": "fa",\n  "sections": ["intro", "headings", "conclusion"],\n  "lengthHints": { "words": 1000 }\n}';

// Per-project blog article JSON format editor (blog desk → json).
// Saved per project, independent of the blog on/off switch. The blog agent can also fill it (format mode).
// BlogFormatEditor is the form itself (also embedded in the employee card's JSON tab); the default export wraps it in a modal.
export function BlogFormatEditor({ api, projectPath, open = true, onClose = null, rows = 14 }) {
  const [text, setText] = useState(TEMPLATE);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open || !projectPath || !api.blog?.getFormat) return;
    setMsg(''); setErr('');
    api.blog.getFormat(projectPath).then((r) => {
      if (!r?.ok) { setErr(r?.error || 'Failed to load.'); return; }
      setText(r.format ? JSON.stringify(r.format, null, 2) : TEMPLATE);
    }).catch(() => setErr('Failed to load.'));
  }, [open, projectPath, api]);

  const save = async () => {
    setMsg(''); setErr('');
    let obj;
    try { obj = JSON.parse(text); } catch { setErr('Invalid JSON.'); return; }
    const r = await api.blog.setFormat(projectPath, obj);
    if (r?.ok) setMsg('Saved for this project.'); else setErr(r?.error || 'Failed to save.');
  };
  const remove = async () => {
    setMsg(''); setErr('');
    const r = await api.blog.setFormat(projectPath, null);
    if (r?.ok) { setText(TEMPLATE); setMsg('Format removed.'); } else setErr(r?.error || 'Failed.');
  };

  return (
    <>
      <div className="mb-1 text-[13px] font-semibold">Blog JSON format (this project)</div>
      <div className="mb-2 text-[11px] text-text-dim">
        Describes the structure of this project&apos;s blog posts. Ask the blog employee to &quot;build the JSON format&quot; to fill it automatically, or edit it by hand.
      </div>
      {!projectPath || !api.blog?.getFormat ? (
        <div className="text-[12px] text-text-mute">Open a session first.</div>
      ) : (
        <>
          <textarea
            dir="ltr" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} rows={rows}
            className="w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] font-mono text-text outline-none focus:border-accent select-text"
          />
          <div className="mt-2 flex gap-2">
            <button onClick={save} className="btn-glow h-8 px-3 rounded-lg text-[13px] text-black">Save</button>
            <button onClick={remove} className="h-8 px-3 rounded-lg border border-border text-[13px] text-text-dim hover:bg-white/5">Remove</button>
            {onClose && <button onClick={onClose} className="ml-auto h-8 px-3 rounded-lg border border-border text-[13px] text-text-dim hover:bg-white/5">Close</button>}
          </div>
          {msg && <div className="mt-2 text-[12px] text-success">{msg}</div>}
          {err && <div className="mt-2 text-[12px] text-error">{err}</div>}
        </>
      )}
    </>
  );
}

export default function BlogFormatModal({ api, projectPath, open, onClose }) {
  if (!open) return null;
  return (
    <div className="modal-overlay fixed inset-0 z-[60] grid place-items-center bg-black/60" onMouseDown={onClose}>
      <div className="w-[560px] max-w-[92vw] rounded-xl border border-border bg-surface p-4 text-text shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <BlogFormatEditor api={api} projectPath={projectPath} open={open} onClose={onClose} />
      </div>
    </div>
  );
}
