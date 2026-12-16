import React, { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Folder, X, MessageSquare, Pencil, Pin, PinOff, Trash2, Loader2, HelpCircle, UserPlus, Bell } from 'lucide-react';
import ContextMeter from './ContextMeter.jsx';
import PowerSelector from './PowerSelector.jsx';

const folderName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
const PANEL_W = 270;

/** Projects in first-seen order; each with its chats (sessions on that folder), oldest first. */
export function groupByProject(sessions) {
  const map = new Map();
  for (const s of sessions) {
    const key = s.projectPath;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  }
  return [...map].map(([projectPath, chats]) => ({ projectPath, chats: [...chats].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (a.createdAt || 0) - (b.createdAt || 0)) }));
}
export const chatLabel = (s, index) => (s.title && s.title.trim()) || `Chat ${index + 1}`;

function ChatRow({ s, index, active, usage, running, waiting, onSelect, onRename, onPin, onPower, onDelete }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const label = chatLabel(s, index);
  const start = (e) => { e.stopPropagation(); setDraft(label); setEditing(true); };
  const commit = () => { setEditing(false); const t = draft.trim(); if (t && t !== label) onRename(s.id, t); };
  return (
    <motion.div
      layout
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -12 }}
      className={`group relative rounded-lg pl-4 pr-2 py-2 cursor-pointer overflow-hidden ${active ? 'bg-white/[0.07]' : 'bg-white/[0.02] hover:bg-white/[0.05]'}`}
      onClick={() => !editing && onSelect(s.id)}
      title={`${label} — ${s.projectPath}`}
    >
      {active && <motion.span layoutId="active-bar" className="absolute left-0 top-0 bottom-0 w-[3px] bg-accent" style={{ boxShadow: '0 0 10px var(--accent-glow)' }} />}
      <div className="flex items-center gap-2">
        <MessageSquare size={13} className={active ? 'text-accent' : 'text-text-dim'} />
        {editing ? (
          <input
            autoFocus value={draft} maxLength={60}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false); }}
            className="flex-1 min-w-0 bg-bg border border-accent/40 rounded px-1.5 py-0.5 text-[12px] text-text outline-none"
          />
        ) : (
          <span onDoubleClick={start} className={`flex-1 min-w-0 text-[12.5px] truncate ${active ? 'text-text' : 'text-text-dim'}`}>{label}</span>
        )}
        {s.pinned && !editing && <span title="Pinned" className="text-accent shrink-0 group-hover:hidden max-md:hidden"><Pin size={11} /></span>}
        {waiting > 0 && <span title="Waiting for your answer" className="text-warning shrink-0"><HelpCircle size={13} /></span>}
        {running > 0 && <span title={`${running} task${running > 1 ? 's' : ''} running`} className="text-accent shrink-0 flex items-center gap-0.5 text-[10px]"><Loader2 size={12} className="animate-spin" />{running > 1 ? running : ''}</span>}
        {!editing && (
          <span className="hidden group-hover:flex max-md:flex items-center gap-0.5 shrink-0">
            {onPin && <button onClick={(e) => { e.stopPropagation(); onPin(s.id, !s.pinned); }} title={s.pinned ? 'Unpin chat' : 'Pin chat'} className={`w-5 h-5 rounded flex items-center justify-center hover:bg-white/10 ${s.pinned ? 'text-accent' : 'text-text-dim hover:text-text'}`}>{s.pinned ? <PinOff size={11} /> : <Pin size={11} />}</button>}
            <button onClick={start} title="Rename chat" className="w-5 h-5 rounded flex items-center justify-center text-text-dim hover:text-text hover:bg-white/10"><Pencil size={11} /></button>
            <button
              onClick={(e) => { e.stopPropagation(); onDelete(s); }}
              disabled={running > 0}
              title={running > 0 ? 'Cancel its running task first' : 'Delete chat'}
              className="w-5 h-5 rounded flex items-center justify-center text-text-dim hover:text-error hover:bg-white/10 disabled:opacity-30 disabled:hover:text-text-dim"
            ><Trash2 size={11} /></button>
          </span>
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        <div className="flex-1 min-w-0"><ContextMeter value={usage || 0} /></div>
        {onPower && <PowerSelector compact value={s.power} onChange={(power) => onPower(s.id, power)} />}
      </div>
    </motion.div>
  );
}

// Secondary sidebar: projects, each with its own independent chats (separate agents + context). Slides out next to the chat sidebar.
export default function SessionSidebar({ open, sessions, activeId, usage, running = {}, waiting = {}, onSelect, onNew, onNewChat, onRename, onPin, onPower, onDelete, onClose, inviteCount = 0, onInvite, onOpenInbox }) {
  const groups = useMemo(() => groupByProject(sessions), [sessions]);
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          key="projects"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: PANEL_W, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ duration: 0.22, ease: 'easeOut' }}
          className="session-drawer shrink-0 overflow-hidden border-r border-white/[0.06] relative z-[2]"
          style={{ background: 'var(--bg)' }}
        >
          <div className="session-drawer-inner h-full flex flex-col pt-9 noise" style={{ width: PANEL_W }}>
            <div className="px-4 pb-3 flex items-center justify-between relative z-[2]">
              <span className="text-[11px] uppercase tracking-[0.25em] text-text-dim">Projects &amp; chats</span>
              <span className="flex items-center gap-1">
                {onOpenInbox && (
                  <button onClick={onOpenInbox} title={inviteCount ? `${inviteCount} pending invitation${inviteCount > 1 ? 's' : ''}` : 'Invitations'} className="relative w-7 h-7 rounded-lg flex items-center justify-center text-text-dim hover:text-text hover:bg-white/[0.07]">
                    <Bell size={15} className={inviteCount ? 'text-accent' : ''} />
                    {inviteCount > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-accent text-[9px] leading-[14px] text-black font-semibold text-center">{inviteCount}</span>}
                  </button>
                )}
              <button onClick={onClose} title="Close" className="w-7 h-7 rounded-lg flex items-center justify-center text-text-dim hover:text-text hover:bg-white/[0.07]">
                <X size={15} />
              </button>
              </span>
            </div>

            <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-3 relative z-[2]">
              {groups.map((g) => (
                <div key={g.projectPath} className="space-y-1">
                  <div className="flex items-center gap-2 px-1" title={g.projectPath}>
                    <Folder size={14} className="text-text-dim shrink-0" />
                    <span className="flex-1 min-w-0 text-[12px] font-medium text-text truncate">{folderName(g.projectPath)}</span>
                    {g.chats.some((c) => c.noDocs) && <span title="Project folder has no CLAUDE.md or README.md" className="text-text-dim text-[11px] font-bold shrink-0">!</span>}
                    {onInvite && (
                      <button onClick={() => onInvite(g.projectPath)} title="Invite someone to this project (by username)" className="w-6 h-6 rounded-md flex items-center justify-center text-accent hover:bg-accent/10 shrink-0">
                        <UserPlus size={14} />
                      </button>
                    )}
                    <button onClick={() => onNewChat(g.projectPath)} title="New chat in this project (separate context)" className="w-6 h-6 rounded-md flex items-center justify-center text-accent hover:bg-accent/10 shrink-0">
                      <Plus size={14} />
                    </button>
                  </div>
                  <AnimatePresence initial={false}>
                    {g.chats.map((s, i) => (
                      <ChatRow
                        key={s.id} s={s} index={i} active={s.id === activeId} usage={usage[s.id]}
                        running={running[s.id] || 0} waiting={waiting[s.id] || 0}
                        onSelect={onSelect} onRename={onRename} onPin={onPin} onPower={onPower} onDelete={onDelete}
                      />
                    ))}
                  </AnimatePresence>
                </div>
              ))}

              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={onNew}
                className="w-full rounded-lg border border-dashed border-accent/40 text-accent text-[13px] py-2 flex items-center justify-center gap-1.5 transition-all hover:bg-accent/10 hover:shadow-[0_0_18px_rgba(245,158,11,0.3)]"
              >
                <Plus size={14} /> New Project
              </motion.button>
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
