import React, { useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, AlertOctagon, Info, X } from 'lucide-react';

const STYLE = {
  caution: { color: '#fbbf24', border: 'border-warning/40', bg: 'bg-warning/10', Icon: Info, ttl: 8000, label: 'Caution' },
  warning: { color: '#fb923c', border: 'border-warning/60', bg: 'bg-warning/15', Icon: AlertTriangle, ttl: 12000, label: 'Warning' },
  critical: { color: '#f87171', border: 'border-error/70', bg: 'bg-error/20', Icon: AlertOctagon, ttl: 0, label: 'Critical' },
};

function Toast({ w, onDismiss, onNewSession, onClearContext }) {
  const s = STYLE[w.level] || STYLE.caution;
  useEffect(() => {
    if (!s.ttl) return undefined;
    const t = setTimeout(() => onDismiss(w.id), s.ttl);
    return () => clearTimeout(t);
  }, [w.id, s.ttl, onDismiss]);

  const critical = w.level === 'critical';
  return (
    <motion.div
      layout
      initial={{ opacity: 0, x: 60 }}
      animate={
        critical
          ? { opacity: 1, x: 0, boxShadow: ['0 0 0 rgba(239,68,68,0)', '0 0 28px rgba(239,68,68,0.6)', '0 0 0 rgba(239,68,68,0)'] }
          : { opacity: 1, x: 0 }
      }
      exit={{ opacity: 0, x: 60 }}
      transition={critical ? { boxShadow: { duration: 1.6, repeat: Infinity } } : undefined}
      className={`pointer-events-auto w-[320px] max-w-[calc(100vw-1.5rem)] rounded-2xl border backdrop-blur-md p-3.5 ${s.border} ${s.bg}`}
    >
      <div className="flex items-start gap-2.5">
        <s.Icon size={18} style={{ color: s.color }} className="mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2 text-[12px] font-semibold uppercase tracking-wider" style={{ color: s.color }}>
            <span>{s.label}</span>
            <span className="font-normal normal-case tracking-normal text-text-dim">
              {w.percentUsed}% · {Number(w.tokensUsed).toLocaleString()} tokens
            </span>
          </div>
          <div dir="auto" className="mt-1 text-[13px] leading-relaxed text-text" style={{ textAlign: 'start' }}>
            {w.message}
          </div>
          {critical && (
            <div className="mt-3 flex gap-2">
              <button onClick={() => onNewSession(w)} className="btn-glow px-3 py-1.5 rounded-lg text-[12px] text-black font-medium">
                Open New Session
              </button>
              <button onClick={() => onClearContext(w)} className="px-3 py-1.5 rounded-lg text-[12px] border border-border text-text hover:bg-white/10">
                Clear Context
              </button>
            </div>
          )}
        </div>
        <button onClick={() => onDismiss(w.id)} className="shrink-0 text-text-dim hover:text-text" aria-label="dismiss" title="Dismiss">
          <X size={14} />
        </button>
      </div>
    </motion.div>
  );
}

export default function TokenWarning({ warnings, onDismiss, onNewSession, onClearContext }) {
  return (
    <div className="fixed top-10 right-4 z-[70] flex flex-col gap-2 pointer-events-none">
      <AnimatePresence initial={false}>
        {warnings.map((w) => (
          <Toast key={w.id} w={w} onDismiss={onDismiss} onNewSession={onNewSession} onClearContext={onClearContext} />
        ))}
      </AnimatePresence>
    </div>
  );
}
