import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { ArrowLeft, Save, RotateCcw, Loader2, AlertTriangle, Eye, Pencil, FilePlus2 } from 'lucide-react';
import { dirOf } from '../lib/rtl.js';

const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

const TEMPLATE = (name) => `# ${name}

## What this project is

## Layout

## Scripts

## Notes
`;

export default function ClaudeMdEditor({ api, session, onBack, onDirtyChange }) {
  const projectPath = session.projectPath;
  const [loading, setLoading] = useState(true);
  const [exists, setExists] = useState(false);
  const [saved, setSaved] = useState('');   // content as on disk
  const [text, setText] = useState('');     // content in the editor
  const [mtime, setMtime] = useState(0);
  const [mode, setMode] = useState('edit'); // edit | preview
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const taRef = useRef(null);

  const dirty = text !== saved;

  // Report dirty state to the parent; clear it on unmount.
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // Native "leave page?" prompt for window close/reload while dirty.
  useEffect(() => {
    if (!dirty) return undefined;
    const h = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  // Guards against responses that arrive after the project changed / component unmounted.
  const pathRef = useRef(projectPath);
  pathRef.current = projectPath;
  const loadSeq = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; loadSeq.current += 1; };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true); setError(''); setConflict(false);
    const r = await api.claudeMd.read(projectPath);
    if (!mountedRef.current || seq !== loadSeq.current || pathRef.current !== projectPath) return; // stale
    if (!r?.ok) setError(r?.error || 'Failed to read CLAUDE.md');
    else { setExists(r.exists); setSaved(r.content); setText(r.content); setMtime(r.mtimeMs); }
    setLoading(false);
  }, [api, projectPath]);

  useEffect(() => { load(); }, [load]);

  const save = useCallback(async (force = false) => {
    const sentText = text;
    setSaving(true); setError('');
    const r = await api.claudeMd.write({ projectPath, content: sentText, expectedMtimeMs: exists ? mtime : null, force });
    if (!mountedRef.current || pathRef.current !== projectPath) return; // unmounted / project changed
    if (r?.ok) { setSaved(sentText); setMtime(r.mtimeMs); setExists(true); setConflict(false); }
    else if (r?.conflict) setConflict(true);
    else setError(r?.error || 'Save failed');
    setSaving(false);
  }, [api, projectPath, text, mtime, exists]);

  // Ctrl/Cmd+S saves
  useEffect(() => {
    const h = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirty && !saving) save(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [dirty, saving, save]);

  const back = () => {
    if (dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    onBack();
  };

  const stats = useMemo(() => ({ lines: text ? text.split('\n').length : 0, chars: text.length }), [text]);
  const btn = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] border transition-colors disabled:opacity-40';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-bg">
      <div className="flex items-center gap-3 px-5 py-3 border-b border-line">
        <button onClick={back} className="text-text-dim hover:text-text" aria-label="back"><ArrowLeft size={18} /></button>
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-text leading-tight">CLAUDE.md {dirty && <span className="text-warning" title="Unsaved changes">●</span>}</h2>
          <p className="text-[11px] text-text-dim truncate" title={projectPath}>{folderName(projectPath)} · {stats.lines} lines · {stats.chars} chars</p>
        </div>
        <div className="flex-1" />
        <div className="flex rounded-lg border border-line overflow-hidden">
          <button onClick={() => setMode('edit')} className={`px-2.5 py-1.5 text-[12px] flex items-center gap-1 ${mode === 'edit' ? 'bg-white/10 text-text' : 'text-text-dim hover:text-text'}`}><Pencil size={13} /> Edit</button>
          <button onClick={() => setMode('preview')} className={`px-2.5 py-1.5 text-[12px] flex items-center gap-1 ${mode === 'preview' ? 'bg-white/10 text-text' : 'text-text-dim hover:text-text'}`}><Eye size={13} /> Preview</button>
        </div>
        <button onClick={() => setText(saved)} disabled={!dirty || saving} className={`${btn} border-line text-text-dim hover:text-text`}><RotateCcw size={13} /> Revert</button>
        <button onClick={() => save()} disabled={!dirty || saving || loading} className={`${btn} border-accent/40 text-accent hover:bg-accent/10`}>
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save
        </button>
      </div>

      {conflict && (
        <div className="mx-5 mt-3 flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-warning">
          <AlertTriangle size={15} className="shrink-0" />
          <span className="flex-1">CLAUDE.md was changed on disk (possibly by an agent) after you opened it.</span>
          <button onClick={() => save(true)} className="underline hover:text-text">Overwrite</button>
          <button onClick={load} className="underline hover:text-text">Reload (discard mine)</button>
        </div>
      )}
      {error && <div className="mx-5 mt-3 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-[12px] text-error">{error}</div>}

      <div className="flex-1 min-h-0 p-5">
        {loading ? (
          <div className="h-full flex items-center justify-center text-text-dim"><Loader2 className="animate-spin" /></div>
        ) : !exists && !text ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-text-dim">
            <FilePlus2 size={32} />
            <p className="text-[13px]">This project has no CLAUDE.md yet.</p>
            <button onClick={() => setText(TEMPLATE(folderName(projectPath)))} className={`${btn} border-accent/40 text-accent hover:bg-accent/10`}>Start from template</button>
          </div>
        ) : mode === 'edit' ? (
          <textarea
            ref={taRef} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} dir={dirOf(text)}
            className="w-full h-full resize-none rounded-xl bg-bg border border-border p-4 font-mono text-[13px] leading-relaxed text-text focus:outline-none focus:border-accent"
          />
        ) : (
          <div dir={dirOf(text)} className="h-full overflow-y-auto rounded-xl bg-black/20 border border-line p-5 text-[13px] text-text [&_h1]:text-xl [&_h1]:font-bold [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:mt-4 [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:list-decimal [&_ol]:ps-5 [&_code]:bg-white/10 [&_code]:px-1 [&_code]:rounded [&_pre]:bg-black/40 [&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_table]:border-collapse [&_td]:border [&_td]:border-line [&_td]:px-2 [&_th]:border [&_th]:border-line [&_th]:px-2 space-y-2">
            <Markdown>{text}</Markdown>
          </div>
        )}
      </div>
    </div>
  );
}
