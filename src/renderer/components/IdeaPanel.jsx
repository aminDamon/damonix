import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Lightbulb, Star, Check } from 'lucide-react';

const GOLD = '#f59e0b';
const COMPLEXITY = {
  simple: { color: '#10b981', label: 'Simple' },
  medium: { color: '#f59e0b', label: 'Medium' },
  complex: { color: '#ef4444', label: 'Complex' },
};

function IdeaCard({ idea, index, selected, recommended, onToggle }) {
  const cx = COMPLEXITY[idea.complexity] || COMPLEXITY.medium;
  return (
    <motion.button
      type="button"
      onClick={onToggle}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: 0.15 + index * 0.08 }}
      
      whileTap={{ scale: 0.97 }}
      className="relative text-left rounded-2xl p-4 flex flex-col gap-2.5 h-full"
      style={{
        background: selected ? 'rgba(245,158,11,0.07)' : 'rgba(255,255,255,0.03)',
        border: `1px solid ${selected ? GOLD : 'rgba(255,255,255,0.08)'}`,
        boxShadow: selected ? `0 0 22px ${GOLD}40` : 'none',
        transition: 'border-color .2s, box-shadow .2s, background .2s',
      }}
      onMouseEnter={(e) => { if (!selected) e.currentTarget.style.borderColor = 'rgba(255,255,255,0.22)'; }}
      onMouseLeave={(e) => { if (!selected) e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
      aria-pressed={selected}
    >
      {selected && (
        <motion.span
          initial={{ scale: 0 }} animate={{ scale: 1 }}
          className="absolute top-3 right-3 w-5 h-5 rounded-full flex items-center justify-center"
          style={{ background: GOLD }}
        >
          <Check size={13} color="#111" strokeWidth={3} />
        </motion.span>
      )}
      <div className="flex items-center gap-2 pr-6">
        <span className="text-[11px] px-2 py-0.5 rounded-full font-medium" style={{ color: cx.color, background: `${cx.color}1f`, border: `1px solid ${cx.color}44` }}>
          {cx.label}
        </span>
        {recommended && (
          <span className="flex items-center gap-1 text-[11px]" style={{ color: GOLD }} title="Suggested by aminDamon">
            <Star size={13} fill={GOLD} /> Suggested
          </span>
        )}
      </div>
      <h3 dir="auto" className="text-[14px] font-semibold text-text leading-snug">{idea.title}</h3>
      <p dir="auto" className="text-[12.5px] text-text-dim leading-relaxed flex-1">{idea.summary}</p>
      {idea.estimatedSteps && (
        <div dir="rtl" className="text-[12px] text-text-mute pt-1">~{idea.estimatedSteps} steps</div>
      )}
    </motion.button>
  );
}

export default function IdeaPanel({ proposals, onSelect, onCancel }) {
  const [selected, setSelected] = useState([]);
  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <motion.div
      className="glass w-full min-h-0 flex flex-col rounded-2xl overflow-hidden"
      style={{ background: 'rgba(17,17,17,0.9)' }}
      initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ opacity: 0 }}
    >
        <header className="flex items-center gap-3 px-3 pt-3 pb-2 border-b border-white/[0.06]">
          <motion.div
            animate={{ scale: [1, 1.08, 1], filter: [`drop-shadow(0 0 4px ${GOLD}66)`, `drop-shadow(0 0 14px ${GOLD}cc)`, `drop-shadow(0 0 4px ${GOLD}66)`] }}
            transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
          >
            <Lightbulb size={24} color={GOLD} fill={`${GOLD}33`} />
          </motion.div>
          <div className="min-w-0">
            <h2 dir="rtl" className="text-[15px] font-semibold text-text">idea suggests...</h2>
            {proposals.reasoning && <p dir="auto" className="text-[13px] text-text-dim mt-0.5">{proposals.reasoning}</p>}
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto p-3">
          <div className="grid gap-2.5 grid-cols-1">
            {proposals.ideas.map((idea, i) => (
              <IdeaCard
                key={idea.id}
                idea={idea}
                index={i}
                selected={selected.includes(idea.id)}
                recommended={idea.id === proposals.recommendation}
                onToggle={() => toggle(idea.id)}
              />
            ))}
          </div>
        </div>

        <footer dir="rtl" className="flex items-center gap-3 px-3 py-3 border-t border-white/[0.06]">
          <span className="text-[13px] text-text-dim">{selected.length} ideas selected</span>
          <div className="flex-1" />
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-[13px] text-text-dim border border-line hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            onClick={() => onSelect(selected)}
            disabled={!selected.length}
            className="px-4 py-2 rounded-lg text-[13px] font-medium text-black disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ background: GOLD, boxShadow: selected.length ? `0 0 18px ${GOLD}55` : 'none' }}
          >
            Run selected ideas
          </button>
        </footer>
    </motion.div>
  );
}
