import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { FilePlus2, FilePen, FileX2, Check, X, ShieldQuestion, AlertTriangle } from 'lucide-react';

/* aminDamon wants to change the Rules. Nothing is written until the user approves here. */

const OPS = {
  add: { Icon: FilePlus2, label: 'Add rule', color: '#10b981' },
  update: { Icon: FilePen, label: 'Edit rule', color: '#f59e0b' },
  delete: { Icon: FileX2, label: 'Delete rule', color: '#ef4444' },
};
const clipText = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

function Preview({ p }) {
  if (p.missing) return <div className="flex items-center gap-2 rounded-lg border border-error/30 bg-error/10 p-3 text-[12.5px] text-error"><AlertTriangle size={14} />This rule does not exist — approving does nothing.</div>;
  if (p.op === 'add' && p.exists) return <div className="mb-2 flex items-center gap-2 rounded-lg border border-error/30 bg-error/10 p-3 text-[12.5px] text-error"><AlertTriangle size={14} />A rule with this name already exists — approving will fail.</div>;
  return (
    <div className="space-y-2">
      {p.op === 'delete' && <p className="text-[12.5px] text-error">This rule file will be permanently deleted.</p>}
      {p.newName && <p className="text-[12.5px] text-warning">Rename to “{p.newName}”</p>}
      {p.body != null && p.op !== 'add' && <p className="text-[11.5px] text-text-mute">The whole text is replaced with:</p>}
      {(p.body != null || p.appendBody) && (
        <pre dir="auto" className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-black/30 p-2.5 text-[12px] text-text-dim">
          {p.appendBody ? `+ (appended)\n${clipText(p.appendBody, 1500)}` : clipText(p.body, 1500)}
        </pre>
      )}
    </div>
  );
}

export default function RulesProposalModal({ request, onAnswer }) {
  const [ok, setOk] = useState({});
  useEffect(() => { setOk({}); }, [request]);
  if (!request) return null;
  const { agent, proposals } = request;
  const chosen = proposals.filter((p) => ok[p.id]);
  const set = (id, v) => setOk((o) => ({ ...o, [id]: v }));

  return (
    <motion.div className="modal-overlay fixed inset-0 z-[60] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="flex max-h-[88vh] w-[580px] max-w-full flex-col rounded-2xl border border-line bg-surface shadow-2xl" initial={{ scale: 0.95, y: 14 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, y: 14 }}>
        <div className="flex items-start gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15"><ShieldQuestion size={21} className="text-accent" /></div>
          <div>
            <h3 className="text-[15px] font-semibold text-text"><span className="text-accent">{agent}</span> wants to change the Rules</h3>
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
                  <span dir="auto" className="min-w-0 truncate text-[13px] text-text">{p.name}</span>
                  <span className="shrink-0 rounded-full border border-border px-1.5 text-[10px] text-text-dim">{p.scope === 'global' ? 'company' : 'project'}</span>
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
          <button onClick={() => onAnswer(chosen.map((p) => p.id))} disabled={!chosen.length} className="rounded-lg px-4 py-2 text-[13px] font-medium text-black disabled:cursor-not-allowed disabled:opacity-40" style={{ background: '#10b981' }}>
            Apply {chosen.length ? `${chosen.length} approved` : 'approved'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
