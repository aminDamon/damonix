import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { FolderPlus, FilePen, FileX2, Check, X, ShieldQuestion, AlertTriangle } from 'lucide-react';
import { KIND } from './CabinetPanel.jsx';

/* An agent (or aminDamon) wants to change the cabinet. Nothing is written until the user approves here. */

const OPS = {
  add: { Icon: FolderPlus, label: 'Add file', color: '#10b981' },
  update: { Icon: FilePen, label: 'Edit file', color: '#f59e0b' },
  delete: { Icon: FileX2, label: 'Delete file', color: '#ef4444' },
};

function Line({ sign, children, color }) {
  return (
    <li dir="auto" className="flex gap-2 text-[12.5px] text-text-dim">
      <span className="w-3 shrink-0 text-center font-mono" style={{ color }}>{sign}</span><span className="min-w-0 break-words">{children}</span>
    </li>
  );
}

function ItemMeta({ i }) {
  const hi = i.priority === 'high', lo = i.priority === 'low';
  return (
    <>
      {(hi || lo) && <span className={hi ? 'text-error' : 'text-info'}> · {i.priority} priority</span>}
      {!!i.tags?.length && <span className="text-accent"> · {i.tags.map((t) => `#${t}`).join(' ')}</span>}
      {i.description && <span className="block text-[11.5px] text-text-mute">{i.description.slice(0, 200)}{i.description.length > 200 ? '…' : ''}</span>}
    </>
  );
}

function Preview({ p }) {
  if (p.op === 'add' && p.doc) {
    const K = KIND[p.doc.kind] || KIND[p.doc.items?.length ? 'checklist' : 'note'];
    return (
      <div className="rounded-lg border border-line bg-black/25 p-3">
        <div className="flex items-center gap-2"><K.Icon size={15} style={{ color: K.color }} /><span dir="auto" className="text-[13.5px] font-semibold text-text">{p.doc.title || 'Untitled'}</span><span className="text-[11px] text-text-mute">{K.single}</span></div>
        {p.doc.body && <p dir="auto" className="mt-2 max-h-24 overflow-hidden whitespace-pre-wrap text-[12.5px] text-text-dim">{p.doc.body.slice(0, 400)}{p.doc.body.length > 400 ? '…' : ''}</p>}
        {!!p.doc.items?.length && (
          <ul className="mt-2 space-y-1">
            {p.doc.items.slice(0, 8).map((i, n) => <Line key={n} sign="☐" color={K.color}>{i.text}{i.dueAt ? <span className="text-text-mute"> · due {new Date(i.dueAt).toLocaleString()}</span> : null}<ItemMeta i={i} /></Line>)}
            {p.doc.items.length > 8 && <li className="text-[11px] text-text-mute">+ {p.doc.items.length - 8} more</li>}
          </ul>
        )}
      </div>
    );
  }
  if (p.missing) return <div className="flex items-center gap-2 rounded-lg border border-error/30 bg-error/10 p-3 text-[12.5px] text-error"><AlertTriangle size={14} />The target document could not be found — approving does nothing.</div>;
  const K = KIND[p.target?.kind] || KIND.note;
  const c = p.changes || {};
  return (
    <div className="rounded-lg border border-line bg-black/25 p-3">
      <div className="flex items-center gap-2"><K.Icon size={15} style={{ color: K.color }} /><span dir="auto" className="text-[13.5px] font-semibold text-text">{p.target?.title}</span></div>
      {p.op === 'delete' && <p className="mt-2 text-[12.5px] text-error">This file and everything in it will be permanently deleted.</p>}
      {p.op === 'update' && (
        <ul className="mt-2 space-y-1">
          {c.title && <Line sign="✎" color="#f59e0b">Rename to “{c.title}”</Line>}
          {c.body != null && <Line sign="✎" color="#f59e0b">Replace the note text</Line>}
          {c.appendBody && <Line sign="+" color="#10b981">Append: {c.appendBody.slice(0, 200)}{c.appendBody.length > 200 ? '…' : ''}</Line>}
          {(c.addItems || []).map((i, n) => <Line key={`a${n}`} sign="+" color="#10b981">{i.text}{i.dueAt ? <span className="text-text-mute"> · due {new Date(i.dueAt).toLocaleString()}</span> : null}<ItemMeta i={i} /></Line>)}
          {(c.completeItems || []).map((t, n) => <Line key={`c${n}`} sign="✓" color="#10b981">Mark done: {t}</Line>)}
          {(c.uncompleteItems || []).map((t, n) => <Line key={`u${n}`} sign="↺" color="#f59e0b">Mark not done: {t}</Line>)}
          {(c.editItems || []).map((e, n) => (
            <Line key={`e${n}`} sign="✎" color="#f59e0b">
              Edit “{e.item}”{e.text ? <> → “{e.text}”</> : null}
              {e.dueAt ? <span className="text-text-mute"> · due {new Date(e.dueAt).toLocaleString()}</span> : null}
              <ItemMeta i={e} />
            </Line>
          ))}
          {(c.removeItems || []).map((t, n) => <Line key={`r${n}`} sign="−" color="#ef4444">Remove: {t}</Line>)}
        </ul>
      )}
    </div>
  );
}

export default function CabinetProposalModal({ request, onAnswer }) {
  const [ok, setOk] = useState({});
  useEffect(() => { setOk({}); }, [request]);
  if (!request) return null;
  const { agent, proposals } = request;
  const chosen = proposals.filter((p) => ok[p.id]);
  const set = (id, v) => setOk((o) => ({ ...o, [id]: v }));

  return (
    <motion.div className="modal-overlay fixed inset-0 z-[60] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        className="flex max-h-[88vh] w-[560px] max-w-full flex-col rounded-2xl border border-line bg-surface shadow-2xl"
        initial={{ scale: 0.95, y: 14 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, y: 14 }}
      >
        <div className="flex items-start gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warning/15"><ShieldQuestion size={21} className="text-warning" /></div>
          <div>
            <h3 className="text-[15px] font-semibold text-text"><span className="text-warning">{agent}</span> wants to change the Document Cabinet</h3>
            <p className="mt-0.5 text-[12px] text-text-mute">Nothing is saved unless you approve. The team waits for your answer.</p>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {proposals.map((p) => {
            const O = OPS[p.op] || OPS.add;
            const on = !!ok[p.id];
            return (
              <div key={p.id} className="rounded-xl border p-3 transition-colors" style={{ borderColor: on ? `${O.color}77` : 'rgba(255,255,255,0.08)', background: on ? `${O.color}0d` : 'rgba(255,255,255,0.02)' }}>
                <div className="mb-2 flex items-center gap-2">
                  <O.Icon size={15} style={{ color: O.color }} />
                  <span className="text-[12px] font-semibold uppercase tracking-wider" style={{ color: O.color }}>{O.label}</span>
                  <div className="flex-1" />
                  <button onClick={() => set(p.id, false)} className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] ${!on ? 'border-error/50 bg-error/10 text-error' : 'border-line text-text-dim hover:text-text'}`}><X size={12} />Reject</button>
                  <button onClick={() => set(p.id, true)} className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] ${on ? 'border-success/60 bg-success/15 text-success' : 'border-line text-text-dim hover:text-text'}`}><Check size={12} />Approve</button>
                </div>
                {p.reason && <p dir="auto" className="mb-2 text-[12.5px] text-text-dim"><span className="text-text-mute">Why: </span>{p.reason}</p>}
                <Preview p={p} />
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2 border-t border-white/[0.07] px-5 py-3">
          <button onClick={() => onAnswer([])} className="rounded-lg border border-line px-3 py-2 text-[13px] text-text-dim hover:bg-white/5">Reject all</button>
          {proposals.length > 1 && <button onClick={() => setOk(Object.fromEntries(proposals.map((p) => [p.id, true])))} className="rounded-lg border border-line px-3 py-2 text-[13px] text-text-dim hover:bg-white/5">Select all</button>}
          <div className="flex-1" />
          <button
            onClick={() => onAnswer(chosen.map((p) => p.id))}
            disabled={!chosen.length}
            className="rounded-lg px-4 py-2 text-[13px] font-medium text-black disabled:cursor-not-allowed disabled:opacity-40"
            style={{ background: '#10b981' }}
          >
            Apply {chosen.length ? `${chosen.length} approved` : 'approved'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
