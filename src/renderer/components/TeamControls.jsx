import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Pause, Play, Square, Loader2 } from 'lucide-react';
import { agentMeta } from '../lib/agents.js';

const ORDER = ['aminDamon', 'docs', 'seo', 'marketing', 'video', 'blog', 'analyze', 'flow', 'testing', 'coding', 'idea', 'security', 'asking', 'github'];

function Btn({ onClick, title, disabled, tone = 'neutral', children }) {
  const tones = {
    neutral: 'bg-white/10 text-text hover:bg-white/20',
    go: 'bg-success/20 text-success hover:bg-success/30',
    stop: 'bg-error/20 text-error hover:bg-error/30',
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`w-6 h-6 shrink-0 rounded-md flex items-center justify-center transition-colors disabled:opacity-40 ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

/**
 * Employees that are working right now, each with its own pause / resume / cancel buttons.
 * aminDamon's buttons control the whole task (he is the orchestrator); the others only affect that employee.
 * Pause takes effect at that employee's next hand-off (or holds its finished result); cancel stops its current work.
 */
export default function TeamControls({ statuses = {}, messages = {}, agentModels = null, pausedAgents = {}, taskPaused, cancelling, onPause, onResume, onCancel }) {
  // Built-in agents keep their fixed order; goal-mode (dynamic) agents are not in ORDER and follow after them.
  const order = [...ORDER, ...[...Object.keys(statuses), ...Object.keys(pausedAgents)].filter((id, i, a) => !ORDER.includes(id) && a.indexOf(id) === i)];
  const rows = order.filter((id) => (statuses[id] && statuses[id] !== 'idle') || pausedAgents[id]);
  if (!rows.length) return null;
  return (
    <div className="mx-3 mb-2 rounded-lg bg-white/[0.03] border border-white/[0.06] py-1 relative z-[2]">
      <AnimatePresence initial={false}>
        {rows.map((id) => {
          const meta = agentMeta(id) || {};
          const isBoss = id === 'aminDamon';
          const paused = isBoss ? taskPaused : !!pausedAgents[id];
          const stopping = isBoss && cancelling;
          const msg = stopping ? 'Cancelling after the current agent finishes…' : paused ? 'Paused' : messages[id] || (statuses[id] === 'thinking' ? 'Thinking…' : 'Working…');
          return (
            <motion.div
              key={id}
              layout
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.15 }}
              className="flex items-center gap-2 px-2.5 py-1 overflow-hidden"
            >
              {paused
                ? <Pause size={13} className="shrink-0 text-warning" />
                : <Loader2 size={13} className="shrink-0 animate-spin" style={{ color: meta.color }} />}
              <div className="min-w-0 flex-1 leading-tight">
                <div className="text-[12px] truncate" style={{ color: meta.color }}>
                  {id}
                  {agentModels?.[id] && <span className="ml-1.5 text-[10px] text-text-dim">{agentModels[id].label}{agentModels[id].effortLabel ? ` · ${agentModels[id].effortLabel}` : ''}</span>}
                </div>
                <div className="text-[10px] text-text-dim truncate" title={msg}>{msg}</div>
              </div>
              {paused
                ? <Btn tone="go" onClick={() => onResume(id)} title={isBoss ? 'Resume the task' : `Resume ${id}`}><Play size={12} /></Btn>
                : <Btn onClick={() => onPause(id)} disabled={stopping} title={isBoss ? 'Pause the whole task at the next hand-off' : `Pause ${id}`}><Pause size={12} /></Btn>}
              <Btn tone="stop" onClick={() => onCancel(id)} disabled={stopping} title={isBoss ? 'Cancel the whole task' : `Cancel ${id}`}><Square size={11} /></Btn>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
