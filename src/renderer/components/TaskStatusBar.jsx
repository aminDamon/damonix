import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2, Pause, Play, Square, Activity, Search, Globe, PenLine } from 'lucide-react';

const STEP_ICONS = { searching: Search, reading: Globe, drafting: PenLine };
const STEP_LABELS = { searching: 'Searching', reading: 'Reading', drafting: 'Drafting' };

function Btn({ onClick, title, disabled, tone = 'neutral', children }) {
  const tones = {
    neutral: 'bg-white/10 text-text hover:bg-white/20',
    go: 'bg-success/20 text-success hover:bg-success/30',
    stop: 'bg-error/20 text-error hover:bg-error/30',
    info: 'bg-accent/10 text-accent hover:bg-accent/20',
  };
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      disabled={disabled}
      title={title}
      className={`w-6 h-6 shrink-0 rounded-md flex items-center justify-center transition-colors disabled:opacity-40 ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

/**
 * One row per task running in the active session (up to MAX_CONCURRENT_TASKS).
 * Clicking a row focuses it: the team panel below then shows that task's employees.
 * tasks: [{ id, prompt, statusText, paused, cancelling }]
 */
export default function TaskStatusBar({ tasks = [], focusId, onFocus, onPause, onResume, onCancel, onReport }) {
  if (!tasks.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <AnimatePresence initial={false}>
        {tasks.map((t, i) => {
          const focused = tasks.length > 1 && t.id === focusId;
          return (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.15 }}
              onClick={() => onFocus(t.id)}
              className={`flex items-center gap-2 px-1 py-0.5 rounded-lg overflow-hidden text-[13px] ${tasks.length > 1 ? 'cursor-pointer' : ''} ${focused ? 'bg-accent/10' : ''}`}
            >
              {t.paused
                ? <Pause size={14} className="shrink-0 text-warning" />
                : <Loader2 size={14} className="shrink-0 animate-spin text-accent" />}
              <div className="min-w-0 flex-1 leading-tight">
                {tasks.length > 1 && (
                  <div className="text-[10px] text-text-dim truncate" dir="auto" title={t.prompt}>#{i + 1} · {t.prompt}</div>
                )}
                <motion.div
                  animate={{ opacity: t.paused ? 1 : [1, 0.5, 1] }}
                  transition={{ duration: 1.4, repeat: t.paused ? 0 : Infinity }}
                  className="truncate text-accent"
                  title={t.statusText}
                >
                  {t.cancelling ? 'Cancelling…' : t.paused ? 'Paused' : t.statusText}
                </motion.div>
                {t.blogSteps?.length > 0 && !t.cancelling && (
                  <div className="mt-0.5 flex flex-col gap-px" data-testid="blog-steps">
                    <div className="text-[10px] text-text-dim">Blog</div>
                    {t.blogSteps.map((s, k) => {
                      const last = k === t.blogSteps.length - 1;
                      const Icon = STEP_ICONS[s.kind] || Search;
                      return (
                        <div key={`${s.at}-${k}`} className={`flex items-center gap-1 text-[11px] ${last && !t.paused ? 'text-accent' : 'text-text-dim'}`} title={s.text}>
                          <Icon size={10} className="shrink-0" />
                          <span className="shrink-0">{STEP_LABELS[s.kind] || s.kind}</span>
                          <span className="truncate" dir="auto">{s.text}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              <Btn tone="info" onClick={() => onReport(t.id)} title="Live report: what is each agent doing right now?"><Activity size={12} /></Btn>
              {t.paused
                ? <Btn tone="go" onClick={() => onResume(t.id)} title="Resume this task"><Play size={12} /></Btn>
                : <Btn onClick={() => onPause(t.id)} disabled={t.cancelling} title="Pause this task at the next hand-off"><Pause size={12} /></Btn>}
              <Btn tone="stop" onClick={() => onCancel(t.id)} disabled={t.cancelling} title="Cancel this task"><Square size={11} /></Btn>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
