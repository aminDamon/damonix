import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, ChevronDown, Folder, FileText, Loader2, RefreshCw, AlertTriangle, Link2, FilePlus, FolderPlus, Pencil, Trash2, FolderInput, Check, X, Upload, FileArchive, FolderOpen } from 'lucide-react';
import FileViewer from './FileViewer.jsx';

const ZIP_RE = /\.zip$/i;

const join = (dir, name) => (dir ? `${dir}/${name}` : name);

/**
 * Project file browser with guarded create / rename / move / delete (rename, move and delete are confirmed in the main process). Folders load lazily (one fs:list per expanded folder);
 * the selected file opens in the shared FileViewer.
 * Props: { api, session, onBack }
 */
export default function FileManager({ api, session, onBack, initialFile = null }) {
  const projectPath = session.projectPath;
  const initialRef = useRef(initialFile); // file to preselect (e.g. "Open in Files" from the changed-files list)
  // dir rel ('' = root) -> { loading, error, entries, truncated, total }
  const [dirs, setDirs] = useState({});
  const [open, setOpen] = useState(() => new Set(['']));
  const [selected, setSelected] = useState(initialFile);
  const [cursorDir, setCursorDir] = useState(''); // where "new file / folder" goes
  const [edit, setEdit] = useState(null); // { action: createFile|createFolder|rename|move, rel, value }
  const [msg, setMsg] = useState('');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const dragDepth = useRef(0);
  const seq = useRef(0); // bumped on project change / refresh: stale list responses are dropped

  const load = useCallback((rel) => {
    const my = seq.current;
    setDirs((p) => ({ ...p, [rel]: { ...(p[rel] || {}), loading: true, error: '' } }));
    Promise.resolve(api.fs.list(projectPath, rel))
      .then((r) => {
        if (my !== seq.current) return;
        setDirs((p) => ({
          ...p,
          [rel]: r?.ok
            ? { loading: false, error: '', entries: r.entries || [], truncated: !!r.truncated, total: r.total }
            : { loading: false, error: r?.error || 'Failed to list folder.', entries: [] },
        }));
      })
      .catch((e) => {
        if (my !== seq.current) return;
        setDirs((p) => ({ ...p, [rel]: { loading: false, error: e?.message || 'Failed to list folder.', entries: [] } }));
      });
  }, [api, projectPath]);

  useEffect(() => {
    seq.current += 1;
    setDirs({}); setOpen(new Set([''])); setSelected(initialRef.current); initialRef.current = null;
    load('');
    return () => { seq.current += 1; };
  }, [load]);

  const refresh = () => {
    seq.current += 1;
    setDirs({});
    for (const rel of open) load(rel);
  };

  const parentOf = (rel) => rel.split('/').slice(0, -1).join('/');
  const reloadDirs = (...rels) => { for (const r of new Set(rels)) if (r === '' || open.has(r)) load(r); };

  const run = async (action, rel, extra) => {
    setMsg('');
    const r = await Promise.resolve(api.fs.mutate(projectPath, action, rel, extra)).catch((e) => ({ ok: false, error: e?.message }));
    if (r?.cancelled) return false;
    if (!r?.ok) { setMsg(r?.error || 'Operation failed.'); return false; }
    return r.result || true;
  };

  const submitEdit = async () => {
    if (!edit) return;
    const v = edit.value.trim();
    const { action, rel } = edit;
    let res;
    if (action === 'createFile' || action === 'createFolder') {
      res = await run(action, rel, { name: v });
      if (res) { setOpen((p) => new Set(p).add(rel)); reloadDirs(rel); if (action === 'createFile') setSelected(res.rel); }
    } else if (action === 'rename') {
      res = await run('rename', rel, { name: v });
      if (res) { if (selected === rel) setSelected(res.rel); reloadDirs(parentOf(rel)); }
    } else if (action === 'move') {
      res = await run('move', rel, { destRel: v.replace(/^[\/]+|[\/]+$/g, '') });
      if (res) { if (selected === rel) setSelected(res.rel); reloadDirs(parentOf(rel), parentOf(res.rel)); }
    }
    if (res) setEdit(null);
  };

  const remove = async (rel) => {
    const res = await run('delete', rel);
    if (res) { if (selected === rel || (selected || '').startsWith(rel + '/')) setSelected(null); reloadDirs(parentOf(rel)); }
  };

  const zip = async (rel) => { if (await run('zip', rel)) reloadDirs(parentOf(rel)); };
  const unzip = async (rel) => { if (await run('unzip', rel)) reloadDirs(parentOf(rel)); };

  // Shared by the Upload button (native picker, no `paths`) and drag-and-drop (absolute paths resolved
  // via webUtils.getPathForFile). Each file is imported independently; failures are reported together.
  const importFiles = async (destRel, paths) => {
    setMsg(''); setUploading(true);
    const r = await Promise.resolve(api.fs.import(projectPath, destRel, paths)).catch((e) => ({ ok: false, error: e?.message }));
    setUploading(false);
    if (r?.cancelled) return;
    if (!r?.ok) { setMsg(r?.error || 'Upload failed.'); return; }
    const failed = (r.results || []).filter((x) => !x.ok);
    if (failed.length) setMsg(failed.map((f) => `${f.name}: ${f.error}`).join(' · '));
    setOpen((p) => new Set(p).add(destRel));
    reloadDirs(destRel);
  };

  const onUploadClick = () => importFiles(cursorDir, null);

  const onDrop = (ev, destRel) => {
    ev.preventDefault(); ev.stopPropagation();
    setDragging(false); dragDepth.current = 0;
    const files = Array.from(ev.dataTransfer?.files || []);
    const paths = files.map((f) => api.fs.pathForFile(f)).filter(Boolean);
    if (paths.length) importFiles(destRel, paths);
  };
  const onDragOver = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
  const onDragEnter = (ev) => { ev.preventDefault(); ev.stopPropagation(); dragDepth.current += 1; setDragging(true); };
  const onDragLeave = (ev) => { ev.preventDefault(); ev.stopPropagation(); dragDepth.current -= 1; if (dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } };

  const toggle = (rel) => {
    const isOpen = open.has(rel);
    setOpen((prev) => { const n = new Set(prev); if (isOpen) n.delete(rel); else n.add(rel); return n; });
    if (!isOpen && !dirs[rel]) load(rel); // lazy: only fetch on first expand
  };

  const actions = (childRel, isDir) => (
    <span className="hidden group-hover:flex items-center gap-1 pe-1 shrink-0">
      {isDir && <FileArchive size={12} className="text-text-dim hover:text-text cursor-pointer" aria-label="zip folder" title="Zip" onClick={(ev) => { ev.stopPropagation(); zip(childRel); }} />}
      {!isDir && ZIP_RE.test(childRel) && <FolderOpen size={12} className="text-text-dim hover:text-text cursor-pointer" aria-label="unzip" title="Unzip" onClick={(ev) => { ev.stopPropagation(); unzip(childRel); }} />}
      {!isDir && !ZIP_RE.test(childRel) && <FileArchive size={12} className="text-text-dim hover:text-text cursor-pointer" aria-label="zip file" title="Zip" onClick={(ev) => { ev.stopPropagation(); zip(childRel); }} />}
      <Pencil size={12} className="text-text-dim hover:text-text cursor-pointer" aria-label="rename" onClick={(ev) => { ev.stopPropagation(); setEdit({ action: 'rename', rel: childRel, value: childRel.split('/').pop() }); }} />
      <FolderInput size={12} className="text-text-dim hover:text-text cursor-pointer" aria-label="move" onClick={(ev) => { ev.stopPropagation(); setEdit({ action: 'move', rel: childRel, value: parentOf(childRel) }); }} />
      <Trash2 size={12} className="text-text-dim hover:text-error cursor-pointer" aria-label="delete" onClick={(ev) => { ev.stopPropagation(); remove(childRel); }} />
    </span>
  );

  const renderDir = (rel, depth) => {
    const d = dirs[rel];
    if (!d) return null;
    const pad = { paddingInlineStart: 12 + depth * 14 };
    return (
      <>
        {d.loading && !d.entries && <div style={pad} className="py-1 text-text-dim"><Loader2 size={13} className="animate-spin" /></div>}
        {d.error && (
          <div style={pad} className="py-1 flex items-center gap-1.5 text-[12px] text-error"><AlertTriangle size={12} />{d.error}</div>
        )}
        {(d.entries || []).map((e) => {
          const childRel = join(rel, e.name);
          if (e.type === 'dir') {
            const isOpen = open.has(childRel);
            return (
              <div key={e.name}>
                <div className="group flex items-center hover:bg-white/[0.05]">
                <button onClick={() => { toggle(childRel); setCursorDir(childRel); }} style={pad} className="flex-1 min-w-0 flex items-center gap-1.5 pe-2 py-1 text-[13px] text-text hover:bg-white/[0.05] text-start">
                  {isOpen ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />}
                  <Folder size={14} className="shrink-0 text-accent" />
                  <span className="truncate" dir="ltr">{e.name}</span>
                </button>
                {actions(childRel, true)}
                </div>
                {isOpen && renderDir(childRel, depth + 1)}
              </div>
            );
          }
          const sel = selected === childRel;
          return (
            <div key={e.name} className="group flex items-center hover:bg-white/[0.05]">
            <button onClick={() => { setSelected(childRel); setCursorDir(rel); }} style={{ paddingInlineStart: 12 + depth * 14 + 19 }} title={e.type === 'symlink' ? 'Symbolic link' : childRel}
              className={`flex-1 min-w-0 flex items-center gap-1.5 pe-2 py-1 text-[13px] text-start ${sel ? 'bg-accent/15 text-accent' : 'text-text-dim hover:bg-white/[0.05]'}`}>
              {e.type === 'symlink' ? <Link2 size={13} className="shrink-0" /> : <FileText size={13} className="shrink-0" />}
              <span className="truncate" dir="ltr">{e.name}</span>
            </button>
            {actions(childRel, false)}
            </div>
          );
        })}
        {d.truncated && <div style={pad} className="py-1 text-[11px] text-warning">Showing first {d.entries.length} of {d.total} entries.</div>}
      </>
    );
  };

  return (
    <div className="relative flex-1 flex flex-col min-h-0 bg-bg"
      onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={(ev) => onDrop(ev, cursorDir)}>
      {dragging && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-accent/10 border-2 border-dashed border-accent pointer-events-none">
          <div className="flex items-center gap-2 text-accent text-[14px] font-medium">
            <Upload size={18} /> Drop files to upload to /{cursorDir || ''}
          </div>
        </div>
      )}
      <div className="flex items-center gap-3 px-5 py-3 border-b border-line">
        <button onClick={onBack} className="text-text-dim hover:text-text" aria-label="back"><ArrowLeft size={18} /></button>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold text-text leading-tight">Files</h2>
          <p className="text-[11px] text-text-dim truncate" dir="ltr" title={projectPath}>{projectPath}</p>
        </div>
        <button onClick={onUploadClick} disabled={uploading} className="text-text-dim hover:text-text disabled:opacity-50" title={`Upload to /${cursorDir || ''}`} aria-label="upload">
          {uploading ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
        </button>
        <button onClick={() => setEdit({ action: 'createFile', rel: cursorDir, value: '' })} className="text-text-dim hover:text-text" title="New file" aria-label="new file"><FilePlus size={16} /></button>
        <button onClick={() => setEdit({ action: 'createFolder', rel: cursorDir, value: '' })} className="text-text-dim hover:text-text" title="New folder" aria-label="new folder"><FolderPlus size={16} /></button>
        <button onClick={refresh} className="text-text-dim hover:text-text" title="Refresh" aria-label="refresh"><RefreshCw size={16} /></button>
      </div>
      {(edit || msg) && (
        <div className="flex items-center gap-2 px-5 py-2 border-b border-line text-[12px]" dir="ltr">
          {edit && (
            <>
              <span className="text-text-dim shrink-0">
                {edit.action === 'createFile' ? `New file in /${edit.rel}` : edit.action === 'createFolder' ? `New folder in /${edit.rel}` : edit.action === 'rename' ? `Rename ${edit.rel}` : `Move ${edit.rel} to folder`}
              </span>
              <input autoFocus value={edit.value} onChange={(ev) => setEdit({ ...edit, value: ev.target.value })}
                onKeyDown={(ev) => { if (ev.key === 'Enter') submitEdit(); if (ev.key === 'Escape') setEdit(null); }}
                className="flex-1 min-w-0 bg-bg border border-border rounded px-2 py-1 text-text outline-none focus:border-accent" />
              <button onClick={submitEdit} className="text-accent" aria-label="confirm"><Check size={15} /></button>
              <button onClick={() => { setEdit(null); setMsg(''); }} className="text-text-dim hover:text-text" aria-label="cancel"><X size={15} /></button>
            </>
          )}
          {msg && <span className="text-error flex items-center gap-1"><AlertTriangle size={12} />{msg}</span>}
        </div>
      )}
      <div className="flex-1 flex min-h-0">
        <div className={`${selected ? 'max-md:hidden' : ''} w-72 max-md:w-full shrink-0 overflow-y-auto border-e border-line py-2`} dir="ltr">
          {renderDir('', 0)}
        </div>
        <div className={`${selected ? '' : 'max-md:hidden'} flex-1 min-w-0 flex flex-col min-h-0`}>
          {selected
            ? <FileViewer api={api} projectPath={projectPath} rel={selected} onClose={() => setSelected(null)} />
            : <div className="flex-1 flex items-center justify-center text-[13px] text-text-dim">Select a file to preview it.</div>}
        </div>
      </div>
    </div>
  );
}
