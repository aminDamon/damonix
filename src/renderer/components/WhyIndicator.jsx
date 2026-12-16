import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';

export default function WhyIndicator({ visible }) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className="absolute top-4 left-1/2 z-20 pointer-events-none"
          style={{ x: '-50%' }}
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -12 }}
        >
          <motion.div
            className="flex items-center gap-2 rounded-full px-4 py-1.5 text-[12px] font-medium text-warning border border-warning/50 bg-warning/10 backdrop-blur"
            animate={{
              scale: [1, 1.05, 1],
              boxShadow: ['0 0 0 rgba(251,191,36,0)', '0 0 22px rgba(251,191,36,0.5)', '0 0 0 rgba(251,191,36,0)'],
            }}
            transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
          >
            <span className="w-2 h-2 rounded-full bg-warning" />
            why is waiting...
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
