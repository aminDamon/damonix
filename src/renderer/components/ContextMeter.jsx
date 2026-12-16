import React from 'react';
import { motion } from 'framer-motion';

export function meterColor(pct) {
  if (pct < 50) return '#10b981';
  if (pct < 75) return '#f59e0b';
  if (pct < 90) return '#ef4444';
  return '#dc2626';
}

export default function ContextMeter({ value = 0, showLabel = false, width = '100%' }) {
  const pct = Math.max(0, Math.min(100, value));
  const color = meterColor(pct);
  return (
    <div className="flex items-center gap-2" style={{ width }}>
      <div className="h-1.5 flex-1 rounded-full bg-white/10 overflow-hidden">
        <motion.div
          className={`h-full rounded-full origin-left ${pct >= 90 ? 'blink' : ''}`}
          style={{ background: color, boxShadow: `0 0 8px ${color}`, width: '100%' }}
          initial={{ scaleX: 0 }}
          animate={{ scaleX: pct / 100 }}
          transition={{ type: 'spring', stiffness: 120, damping: 20 }}
        />
      </div>
      {showLabel && <span className={`text-[11px] tabular-nums w-9 text-right ${pct >= 90 ? 'blink' : ''}`} style={{ color }}>{Math.round(pct)}%</span>}
    </div>
  );
}
