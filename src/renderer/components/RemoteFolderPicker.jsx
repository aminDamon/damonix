import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, Folder, HardDrive, Home, Loader2 } from 'lucide-react';

/**
 * Phone only: browses the computer's folders (names only, via the gateway) so a project can be opened from the phone,
 * where there is no native folder dialog. The computer decides what may be listed or used (mobile-paths.js).
 */
export default function RemoteFolderPicker({ api, onSelect }) {
  const [state, setState] = useState({ loading: true, error: '', data: null });
  const [picking, setPicking] = useState(false);
  const seq = useRef(0);

  const open = useCallback(async (p) => {
    const my = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: '' }));
    let r;
    try { r = await api.browseFolders(p); } catch { r = null; }
    if (my !== seq.current) return;
    if (r && r.ok) setState({ loading: false, error: '', data: r });
    else setState((s) => ({ ...s, loading: false, error: (r && r.error) || 'Cannot reach the computer.' }));
  }, [api]);
  useEffect(() => { open(''); }, [open]);

  const { data, loading, error } = state;
  const choose = async () => {
    if (!data || !data.canUse || picking) return;
    setPicking(true);
    try { await onSelect(data.path); } finally { setPicking(false); }
  };
  const iconOf = (d) => (/^[A-Za-z]:$/.test(d.name) ? HardDrive : d.name === 'Home' ? Home : Folder);

  return (
    <div className="mt-5 space-y-3 text-left">
      <div dir="ltr" className="min-h-[44px] break-all rounded-lg border border-border bg-bg px-3 py-2.5 font-mono text-[12px] text-text-dim select-text">
        {data ? (data.path || 'This computer') : '…'}
      </div>
      {error && (
        <p role="alert" className="text-[13px] text-error">
          {error} <button type="button" onClick={() => open(data ? data.path : '')} className="underline">Retry</button>
        </p>
      )}
      <div className="max-h-[42dvh] overflow-y-auto rounded-lg border border-border">
        {data && data.path && (
          <button type="button" onClick={() => open(data.parent)} className="flex w-full items-center gap-2 border-b border-border px-3 text-[13px] text-text-dim active:bg-white/[0.06]">
            <ChevronLeft size={16} /> Up
          </button>
        )}
        {loading && <div className="flex items-center gap-2 px-3 py-3 text-[13px] text-text-dim"><Loader2 size={14} className="animate-spin" /> Loading…</div>}
        {!loading && data && data.dirs.length === 0 && <div className="px-3 py-3 text-[13px] text-text-mute">No folders here.</div>}
        {!loading && data && data.dirs.map((d) => {
          const Icon = iconOf(d);
          return (
            <button key={d.path} type="button" onClick={() => open(d.path)} className="flex w-full items-center gap-2 border-b border-border/60 px-3 text-left text-[13px] text-text last:border-b-0 active:bg-white/[0.06]">
              <Icon size={16} className="shrink-0 text-accent" /> <span className="min-w-0 truncate">{d.name}</span>
            </button>
          );
        })}
        {!loading && data && data.truncated && <div className="px-3 py-2 text-[12px] text-text-mute">Only the first folders are shown.</div>}
      </div>
      {data && data.path && !data.canUse && <p className="text-[12px] text-text-mute">Open a folder inside to use it as a project.</p>}
      <button
        type="button"
        onClick={choose}
        disabled={!data || !data.canUse || picking}
        className="btn-glow w-full rounded-xl px-6 py-2.5 text-sm font-medium text-black disabled:opacity-50"
      >
        {picking ? 'Opening…' : 'Use this folder'}
      </button>
    </div>
  );
}
