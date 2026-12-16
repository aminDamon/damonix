import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, XCircle, X } from 'lucide-react';
import { dirOf } from '../lib/rtl.js';

// notice: { kind: 'warning' | 'error', text }
export default function Notice({ notice, onClose }) {
  const err = notice?.kind === 'error';
  const Icon = err ? XCircle : AlertTriangle;
  return (
    <AnimatePresence>
      {notice && (
        <motion.div
          className="absolute top-14 max-md:top-auto max-md:bottom-[calc(6.5rem+env(safe-area-inset-bottom))] left-1/2 z-40 w-[560px] max-w-[90%] glass rounded-xl px-4 py-3 flex gap-3 items-start"
          style={{ x: '-50%', borderColor: err ? 'rgba(239,68,68,.6)' : 'rgba(234,179,8,.6)' }}
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
        >
          <Icon size={18} className={err ? 'text-error mt-0.5' : 'text-warning mt-0.5'} />
          <div dir={dirOf(notice.text)} className="flex-1 text-sm text-text whitespace-pre-wrap select-text">{notice.text}</div>
          <button onClick={onClose} className="text-text-mute hover:text-text"><X size={16} /></button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
