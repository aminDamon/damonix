import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { FilePlus2, FilePenLine, ChevronDown, ChevronRight, Loader2, AlertTriangle, ExternalLink, Trash2, Lock } from 'lucide-react';
import AgentBadge from './AgentBadge.jsx';

const split = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? ['', p] : [p.slice(0, i + 1), p.slice(i + 1)]; };

function Diff({ diff, truncated, denied }) {
  if (denied) return <div className="px-3 py-2 text-[11px] text-text-dim flex items-center gap-1.5"><Lock size={11} />Diff hidden for protected files.</div>;
  if (!diff) return <div className="px-3 py-2 text-[11px] text-text-dim">No diff available.</div>;
  return (
    <div dir="ltr" className="max-h-56 overflow-auto bg-black/30 font-mono text-[11px] leading-[1.45]">
      {diff.split('\n').map((l, i) => {
        const c = l.startsWith('@@') ? 'text-accent bg-accent/[0.07]' : l.startsWith('+') ? 'text-success bg-success/[0.08]' : l.startsWith('-') ? 'text-error bg-error/[0.08]' : 'text-text-dim';
        return <div key={i} className={`px-2 whitespace-pre ${c}`}>{l || ' '}</div>;
      })}
      {truncated && <div className="px-2 py-1 text-warning bg-warning/[0.08]">… diff truncated</div>}
    </div>
  );
}

/** Live list of files the writer agents changed (coding / testing / docs / github). */
export default function ChangedFilesPanel({ changes = [], onOpenFile, onClear }) {
  const [collapsed, setCollapsed] = useState(false);
  const [openKey, setOpenKey] = useState(null);
  if (!changes.length) return null;
  return (
    <div className="mx-3 mb-2 rounded-lg bg-white/[0.03] border border-white/[0.06] relative z-[2]">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <button onClick={() => setCollapsed((v) => !v)} className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-[12px] text-text">
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          Changed files
          <span className="min-w-[18px] h-[16px] px-1 rounded-full bg-accent/20 text-accent text-[10px] font-semibold flex items-center justify-center">{changes.length}</span>
        </button>
        <button onClick={onClear} title="Clear list" className="text-text-mute hover:text-error"><Trash2 size={12} /></button>
      </div>
      {!collapsed && (
        <div className="max-h-72 overflow-y-auto border-t border-white/[0.06]">
          <AnimatePresence initial={false}>
            {changes.map((c) => {
              const key = `${c.taskId}::${c.path}`;
              const [dir, name] = split(c.path);
              const open = openKey === key;
              const Icon = c.kind === 'create' ? FilePlus2 : FilePenLine;
              return (
                <motion.div key={key} layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} className="border-b border-white/[0.04] last:border-b-0">
                  <button onClick={() => setOpenKey(open ? null : key)} className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-white/[0.04]" title={c.path}>
                    <Icon size={14} className={c.kind === 'create' ? 'text-success shrink-0' : 'text-warning shrink-0'} />
                    <span dir="ltr" className="flex-1 min-w-0 truncate text-[12px] text-text">
                      <span className="text-text-mute">{dir}</span>{name}
                    </span>
                    {(c.agents || [c.agent]).map((a) => <AgentBadge key={a} agent={a} />)}
                    {c.status === 'pending' && <Loader2 size={12} className="animate-spin text-accent shrink-0" />}
                    {c.status === 'failed' && <AlertTriangle size={12} className="text-error shrink-0" title="Edit failed" />}
                    {c.status !== 'failed' && !c.denied && c.diffUnavailable && (
                      <span className="text-[10.5px] text-text-dim shrink-0">Diff unavailable</span>
                    )}
                    {c.status !== 'failed' && !c.denied && !c.diffUnavailable && (
                      <span className="font-mono text-[10.5px] shrink-0"><span className="text-success">+{c.additions}</span> <span className="text-error">-{c.deletions}</span></span>
                    )}
                  </button>
                  {open && (
                    <div className="border-t border-white/[0.05]">
                      <Diff diff={c.diff} truncated={c.truncated} denied={c.denied} />
                      {!c.denied && c.status !== 'failed' && c.kind !== 'delete' && (
                        <button onClick={() => onOpenFile && onOpenFile(c.path)} className="m-2 flex items-center gap-1 text-[11px] text-accent hover:underline"><ExternalLink size={11} />Open in Files</button>
                      )}
                    </div>
                  )}
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
