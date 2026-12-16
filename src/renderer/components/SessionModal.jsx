import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { FolderPlus, X } from 'lucide-react';
import RemoteFolderPicker from './RemoteFolderPicker.jsx';

export default function SessionModal({ api, open, firstLaunch, onPick, onClose }) {
  const remote = !!api?.browseFolders; // phone: browse the computer's folders instead of the native dialog
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          initial={{ opacity: 0, backdropFilter: 'blur(0px)' }}
          animate={{ opacity: 1, backdropFilter: 'blur(10px)' }}
          exit={{ opacity: 0, backdropFilter: 'blur(0px)' }}
        >
          <motion.div
            className="glass glass-active rounded-3xl p-8 max-md:p-5 w-[420px] max-w-[94vw] max-h-[90dvh] overflow-y-auto text-center relative"
            initial={{ opacity: 0, scale: 0.9, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            transition={{ type: 'spring', stiffness: 220, damping: 22 }}
          >
            {!firstLaunch && (
              <button onClick={onClose} className="absolute right-4 top-4 text-text-mute hover:text-text"><X size={18} /></button>
            )}
            <div className="mx-auto w-14 h-14 rounded-2xl flex items-center justify-center mb-4" style={{ background: 'var(--accent)', boxShadow: '0 0 28px rgba(245,158,11,.5)' }}>
              <FolderPlus className="text-text" />
            </div>
            <h2 className="text-xl font-semibold glow-text">{firstLaunch ? 'Welcome to Damonix' : 'New Session'}</h2>
            <p className="text-sm text-text-dim mt-2">Select a project folder. Your agents will work inside it.</p>
            {remote ? <RemoteFolderPicker api={api} onSelect={onPick} /> : <motion.button
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
              onClick={onPick}
              className="btn-glow mt-6 px-6 py-2.5 rounded-xl text-black text-sm font-medium"
            >
              Choose Folder…
            </motion.button>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
