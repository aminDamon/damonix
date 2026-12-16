import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Terminal, ChevronDown, ChevronRight, Loader2, AlertTriangle, Check, Trash2, Square } from 'lucide-react';
import AgentBadge from './AgentBadge.jsx';

/** Live list of shell commands (Bash / PowerShell) the agents ran, with their output. */
export default function CommandsPanel({ commands = [], onClear, onCancel }) {
  const [collapsed, setCollapsed] = useState(false);
  const [openKey, setOpenKey] = useState(null);
  const [cancelState, setCancelState] = useState({});
  const cancel = async (command, key) => {
    setCancelState((prev) => ({ ...prev, [key]: 'pending' }));
    try {
      const result = await onCancel(command);
      if (result?.ok) {
        setCancelState(({ [key]: pending, ...rest }) => rest);
        return;
      }
    } catch {
      // The command may have ended before the request reached the main process.
    }
    setCancelState((prev) => ({ ...prev, [key]: 'error' }));
  };
  if (!commands.length) return null;
  return (
    <div className="mx-3 mb-2 rounded-lg bg-white/[0.03] border border-white/[0.06] relative z-[2]">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <button onClick={() => setCollapsed((v) => !v)} className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-[12px] text-text">
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          Commands
          <span className="min-w-[18px] h-[16px] px-1 rounded-full bg-accent/20 text-accent text-[10px] font-semibold flex items-center justify-center">{commands.length}</span>
        </button>
        <button onClick={onClear} title="Clear finished commands" aria-label="Clear finished commands" className="text-text-mute hover:text-error"><Trash2 size={12} /></button>
      </div>
      {!collapsed && (
        <div className="max-h-72 overflow-y-auto border-t border-white/[0.06]">
          <AnimatePresence initial={false}>
            {commands.map((c) => {
              const key = `${c.taskId}::${c.id}`;
              const open = openKey === key;
              const cancelLabel = c.cancelScope === 'turn' ? 'Stop agent execution to cancel this command' : 'Cancel command';
              return (
                <motion.div key={key} layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} className="border-b border-white/[0.04] last:border-b-0">
                  <div className="flex items-center">
                    <button onClick={() => setOpenKey(open ? null : key)} className="flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-white/[0.04]" title={c.command}>
                      <Terminal size={14} className="text-accent shrink-0" />
                      <span dir="ltr" className="flex-1 min-w-0 truncate font-mono text-[11.5px] text-text">{c.command.split('\n')[0]}</span>
                      <AgentBadge agent={c.agent} />
                      {c.status === 'running' && <Loader2 size={12} className="animate-spin text-accent shrink-0" />}
                      {c.status === 'failed' && <AlertTriangle size={12} className="text-error shrink-0" title="Command failed" />}
                      {c.status === 'done' && <Check size={12} className="text-success shrink-0" />}
                      {c.status === 'cancelled' && <span className="text-[10px] text-text-dim">Cancelled</span>}
                    </button>
                    {c.status === 'running' && onCancel && (
                      <button type="button" onClick={() => cancel(c, key)} disabled={cancelState[key] === 'pending'} title={cancelLabel} aria-label={cancelLabel} className="shrink-0 p-2 text-text-mute hover:text-error disabled:opacity-50">
                        <Square size={12} />
                      </button>
                    )}
                  </div>
                  {c.status === 'running' && cancelState[key] === 'error' && <div role="status" className="px-2.5 pb-1 text-[11px] text-error">Could not stop this command.</div>}
                  {open && (
                    <div dir="ltr" className="border-t border-white/[0.05] bg-black/30 font-mono text-[11px] leading-[1.45]">
                      {c.description && <div className="px-2 pt-1.5 text-text-dim">{c.description}</div>}
                      <pre className="px-2 py-1.5 whitespace-pre-wrap break-all text-accent max-h-32 overflow-auto">$ {c.command}{c.commandTruncated ? '\n… truncated' : ''}</pre>
                      {c.status === 'running'
                        ? <div className="px-2 pb-2 text-text-dim">Running…</div>
                        : (
                          <pre className={`px-2 pb-2 whitespace-pre-wrap break-all max-h-56 overflow-auto ${c.status === 'failed' ? 'text-error' : 'text-text-dim'}`}>
                            {c.output || '(no output)'}{c.outputTruncated ? '\n… output truncated' : ''}
                          </pre>
                        )}
                    </div>
                  )}
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
