import React from 'react';
import { motion } from 'framer-motion';

// Pixel coordinates. `bend` (-1..1) bows the curve sideways so the outbound
// and return lines don't overlap.
export default function DataFlowLine({ id, from, to, color, bend = 0.18, delay = 0 }) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const cx = mx - dy * bend;
  const cy = my + dx * bend;
  const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
  const marker = `arrow-${id}`;

  return (
    <motion.g initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ delay }}>
      <defs>
        <marker id={marker} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
        </marker>
      </defs>
      <path d={d} fill="none" stroke={color} strokeOpacity="0.2" strokeWidth="6" strokeLinecap="round" />
      <path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeDasharray="7 7" className="flow-dash" markerEnd={`url(#${marker})`} />
      <circle r="4.5" fill={color} style={{ filter: `drop-shadow(0 0 6px ${color})` }}>
        <animateMotion dur="1.5s" repeatCount="indefinite" path={d} begin={`${delay}s`} />
      </circle>
    </motion.g>
  );
}
