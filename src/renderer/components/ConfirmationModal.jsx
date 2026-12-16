import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ShieldQuestion } from 'lucide-react';

export default function ConfirmationModal({ request, onAnswer }) {
  return (
    <AnimatePresence>
      {request && (
        <motion.div
          className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          <motion.div
            className="glass glass-active rounded-3xl p-7 max-md:p-5 w-[440px] max-w-[94vw] max-h-[90dvh] overflow-y-auto text-center"
            initial={{ opacity: 0, scale: 0.9, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95 }}
          >
            <ShieldQuestion className="mx-auto text-accent" size={36} />
            <p className="mt-4 text-text">
              aminDamon wants to pass this to <b className="text-accent">{request.agent}</b> again.
            </p>
            <p className="mt-1 text-sm text-text-dim">Allow? ({request.remaining} more passes remaining)</p>
            <div className="mt-6 flex justify-center gap-3">
              <button onClick={() => onAnswer(false)} className="px-5 py-2 rounded-xl text-sm border border-border text-text-dim hover:bg-white/5">Deny</button>
              <button onClick={() => onAnswer(true)} className="btn-glow px-5 py-2 rounded-xl text-sm text-black font-medium">Confirm</button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
