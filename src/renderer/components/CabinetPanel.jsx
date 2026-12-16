import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Markdown from 'react-markdown';
import {
  X, ListChecks, Bug, ImageIcon, StickyNote, Plus, Search, Trash2, Bot, Loader2, CheckCircle2, AlertTriangle,
  ChevronDown, CalendarClock, Pencil, Eye, FolderOpen, Sparkles, Flag, Tag, AlignLeft, Paperclip, FileText,
  Cloud, HardDrive, CloudOff, Download,
} from 'lucide-react';
import { AGENTS } from '../lib/agents.js';

/* ──────────────────────────────────────────────────────────────────────────
   CabinetPanel — HTML overlay shown while the camera is parked at the filing
   cabinet + whiteboard. Left: the drawers (file list). Right: the selected
   file rendered as a whiteboard template (checklist / QA / note).
   The user edits directly; agents only ever *propose* (see CabinetProposalModal).
   ────────────────────────────────────────────────────────────────────────── */

export const KIND = {
  checklist: { label: 'Checklists', single: 'Checklist', Icon: ListChecks, color: '#10b981', ink: '#15803d' },
  qa: { label: 'QA', single: 'QA', Icon: Bug, color: '#ef4444', ink: '#b91c1c' },
  note: { label: 'Notes', single: 'Note', Icon: StickyNote, color: '#3b82f6', ink: '#1d4ed8' },
  article: { label: 'Articles', single: 'Article', Icon: FileText, color: '#f59e0b', ink: '#b45309' },
};
const KINDS = ['checklist', 'qa', 'note', 'article'];

/** Article docs store the BLOG_ARTICLE JSON as a string in `body`; show the parsed article and offer a copy-JSON button. */
function ArticleTemplate({ doc }) {
  const [copied, setCopied] = useState(false);
  const meta = doc.articleMeta || {};
  const parsed = useMemo(() => { try { const v = JSON.parse(doc.body); return v && typeof v === 'object' ? v : null; } catch { return null; } }, [doc.body]);
  const pretty = useMemo(() => (parsed ? JSON.stringify(parsed, null, 2) : doc.body), [parsed, doc.body]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(pretty); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ }
  };
  return (
    <div className="space-y-3 text-slate-800">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
        {meta.slug && <span dir="ltr" className="rounded bg-slate-200/70 px-2 py-0.5 font-mono">{meta.slug}</span>}
        {meta.wordCount > 0 && <span>{meta.wordCount} words</span>}
        {(meta.keywords || []).map((k) => <span key={k} className="rounded-full bg-accent/15 px-2 py-0.5 text-accent-dim">#{k}</span>)}
        <button onClick={copy} className="ml-auto flex items-center gap-1 rounded-md border border-slate-300 bg-white/80 px-2 py-1 text-slate-600 hover:text-accent-dim">
          {copied ? <CheckCircle2 size={13} /> : <FileText size={13} />}{copied ? 'Copied' : 'Copy JSON'}
        </button>
      </div>
      {meta.metaDescription && <p dir="auto" className="text-[13px] italic text-slate-600">{meta.metaDescription}</p>}
      {parsed && typeof parsed.body === 'string'
        ? <div dir="auto" className="text-[14px]"><Markdown components={MD}>{parsed.body}</Markdown></div>
        : <pre dir="ltr" className="max-h-[420px] overflow-auto rounded bg-surface p-3 text-[12px] text-text">{pretty}</pre>}
    </div>
  );
}
const DELEGATES = [{ id: 'auto', label: 'Let aminDamon decide', color: '#f59e0b' }, ...AGENTS.filter((a) => a.id !== 'aminDamon').map((a) => ({ id: a.id, label: `${a.label} · ${a.title}`, color: a.color }))];

const fmtDate = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const toLocalInput = (ms) => { if (!ms) return ''; const d = new Date(ms - new Date(ms).getTimezoneOffset() * 6e4); return d.toISOString().slice(0, 16); };
const ago = (ms) => {
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const PRIORITY = {
  low: { label: 'Low', cls: 'bg-info/15 text-info' },
  normal: { label: 'Normal', cls: 'bg-slate-200/70 text-slate-600' },
  high: { label: 'High', cls: 'bg-error/15 text-error' },
};
const PRI_ORDER = ['low', 'normal', 'high'];
const parseTags = (v) => v.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
export const progressOf = (doc) => ({ done: doc.items.filter((i) => i.done).length, total: doc.items.length });
/** A checklist with items that are all done (100%) moves to the Completed drawer; unchecking an item moves it back. */
export const isCompletedList = (doc) => { if (doc.kind !== 'checklist') return false; const { done, total } = progressOf(doc); return total > 0 && done === total; };

const EXPORT_FORMATS = ['md', 'json', 'csv'];
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
/** Builds the export file text for a checklist doc in the given format (md / json / csv). */
export function exportChecklist(doc, format) {
  if (format === 'json') {
    return JSON.stringify({
      title: doc.title,
      kind: doc.kind,
      items: doc.items.map((i) => ({
        text: i.text, done: !!i.done, priority: i.priority || 'normal',
        dueAt: i.dueAt || null, tags: i.tags || [], description: i.description || '',
      })),
    }, null, 2);
  }
  if (format === 'csv') {
    const header = ['text', 'done', 'priority', 'dueAt', 'tags', 'description'];
    const rows = doc.items.map((i) => [
      i.text, i.done ? 'true' : 'false', i.priority || 'normal',
      i.dueAt ? new Date(i.dueAt).toISOString() : '', (i.tags || []).join('|'), i.description || '',
    ]);
    return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  }
  const lines = [`# ${doc.title}`, ''];
  for (const i of doc.items) {
    lines.push(`- [${i.done ? 'x' : ' '}] ${i.text}`);
    if (i.description) lines.push(`  ${i.description}`);
  }
  return lines.join('\n');
}
function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
const EXPORT_MIME = { md: 'text/markdown', json: 'application/json', csv: 'text/csv' };
function ExportMenu({ doc }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const pick = (format) => {
    setOpen(false);
    const safeName = (doc.title || 'checklist').replace(/[\\/:*?"<>|]/g, '_');
    downloadText(`${safeName}.${format}`, exportChecklist(doc, format), EXPORT_MIME[format]);
  };
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-md border border-slate-300 bg-white/80 px-2 py-1 text-[12px] text-slate-500 hover:text-info"
      >
        <Download size={13} />Export
      </button>
      {open && (
        <div className="absolute right-0 top-full z-10 mt-1 w-28 rounded-md border border-slate-200 bg-white py-1 shadow-lg">
          {EXPORT_FORMATS.map((f) => (
            <button key={f} onClick={() => pick(f)} className="block w-full px-3 py-1.5 text-left text-[12px] text-slate-600 hover:bg-slate-100">
              {f.toUpperCase()}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Ready-made starting points for new cabinet files (picked from "From template" in the drawers). */
export const TEMPLATES = {
  meeting: {
    label: 'Meeting notes', kind: 'note', title: 'Meeting notes',
    body: '# Meeting notes\n\n**Date:** \n**Attendees:** \n\n## Agenda\n- \n\n## Discussion\n\n## Decisions\n- \n\n## Action items\n- [ ] \n',
  },
  spec: {
    label: 'Feature spec', kind: 'note', title: 'Feature spec',
    body: '# Feature spec\n\n## Goal\n\n## Background\n\n## Requirements\n- \n\n## Out of scope\n- \n\n## Acceptance criteria\n- \n\n## Open questions\n- \n',
  },
  bug: {
    label: 'Bug report', kind: 'note', title: 'Bug report',
    body: '# Bug report\n\n## Summary\n\n## Steps to reproduce\n1. \n2. \n\n## Expected\n\n## Actual\n\n## Environment\n\n## Notes\n',
  },
  release: {
    label: 'Release checklist', kind: 'checklist', title: 'Release checklist',
    items: [
      { text: 'Run the full test suite', priority: 'high', description: 'Run npm test and make sure everything passes before tagging. Fix or document any failing test first.' },
      { text: 'Update the changelog', description: 'Summarise user-visible changes since the last release and note any breaking changes or migrations.' },
      { text: 'Bump the version', description: 'Update the version in package.json and any other place that mirrors it.' },
      { text: 'Build and smoke-test the installer', priority: 'high', description: 'Run npm run build, install the result on a clean machine and verify startup, one chat and one file operation.' },
      { text: 'Tag and publish', description: 'Create the git tag, push it and publish the release notes.' },
    ],
  },
  review: {
    label: 'Code review checklist', kind: 'checklist', title: 'Code review checklist',
    items: [
      { text: 'Change matches the stated goal', description: 'Read the description and compare it with the diff; flag unrelated changes.' },
      { text: 'Edge cases and errors handled', description: 'Check empty, null, very large and concurrent inputs and that failures are reported, not swallowed.' },
      { text: 'Tests added or updated', description: 'New behaviour and fixed bugs should have a test that fails without the change.' },
      { text: 'No secrets or debug leftovers', priority: 'high', description: 'Look for tokens, .env contents, console logs and commented-out code.' },
    ],
  },
};

/* ── small pieces ───────────────────────────────────────────────────────── */
function Check({ checked, onChange, color }) {
  return (
    <button
      onClick={onChange}
      aria-label={checked ? 'Mark as not done' : 'Mark as done'}
      className="relative shrink-0 w-[22px] h-[22px] rounded-md border-2 transition-colors"
      style={{ borderColor: checked ? color : '#a3a3a0', background: checked ? color : 'rgba(255,255,255,0.7)' }}
    >
      <svg viewBox="0 0 24 24" className="absolute inset-0 w-full h-full p-[3px]" fill="none" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
        <motion.path d="M5 12.5l4.5 4.5L19 7.5" initial={false} animate={{ pathLength: checked ? 1 : 0, opacity: checked ? 1 : 0 }} transition={{ duration: 0.22 }} />
      </svg>
    </button>
  );
}

function Ring({ done, total, color, size = 46 }) {
  const stroke = 5, r = (size - stroke) / 2, c = 2 * Math.PI * r, ratio = total ? done / total : 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(15,23,42,0.1)" strokeWidth={stroke} />
        <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} initial={false} animate={{ strokeDashoffset: c * (1 - ratio) }} transition={{ duration: 0.5 }} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold text-slate-700">{total ? Math.round(ratio * 100) : 0}%</span>
    </div>
  );
}

function DelegateMenu({ disabled, onPick, label = 'Hand to an agent', compact }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        title={disabled ? 'The team is busy with another task' : label}
        className={`flex items-center gap-1 rounded-md border border-slate-300 bg-white/80 text-slate-600 hover:border-warning hover:text-warning disabled:opacity-40 disabled:cursor-not-allowed ${compact ? 'p-1' : 'px-2.5 py-1 text-[12px]'}`}
      >
        <Bot size={compact ? 14 : 13} />{!compact && label}
      </button>
      <AnimatePresence>
        {open && (
          <motion.ul
            initial={{ opacity: 0, y: -4, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4 }}
            className="absolute right-0 top-full mt-1 z-30 w-56 rounded-lg border border-slate-200 bg-white p-1 shadow-xl"
          >
            {DELEGATES.map((d) => (
              <li key={d.id}>
                <button onClick={() => { setOpen(false); onPick(d.id); }} className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-slate-700 hover:bg-slate-100">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: d.color }} />{d.label}
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

function AssignBadge({ assign }) {
  if (!assign) return null;
  const map = {
    running: { Icon: Loader2, cls: 'text-warning bg-warning/15', text: `${assign.agent} is on it`, spin: true },
    finished: { Icon: CheckCircle2, cls: 'text-success bg-success/15', text: `${assign.agent} finished — verify & tick` },
    failed: { Icon: AlertTriangle, cls: 'text-error bg-error/15', text: `${assign.agent} failed` },
  }[assign.state] || null;
  if (!map) return null;
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${map.cls}`}><map.Icon size={11} className={map.spin ? 'animate-spin' : ''} />{map.text}</span>;
}

function InlineText({ value, onSave, className, placeholder, autoFocus, startEditing }) {
  const [editing, setEditing] = useState(!!startEditing);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => { if (startEditing) setEditing(true); }, [startEditing]);
  const commit = () => { setEditing(false); const v = draft.trim(); if (v && v !== value) onSave(v); else setDraft(value); };
  if (editing) {
    return (
      <input
        dir="auto" autoFocus={autoFocus || editing} value={draft} placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setDraft(value); setEditing(false); } }}
        onFocus={(e) => e.target.select()}
        className={`${className} w-full bg-transparent border-b-2 border-slate-300 focus:outline-none focus:border-slate-500`}
      />
    );
  }
  return <span dir="auto" className={`${className} cursor-text`} onDoubleClick={() => setEditing(true)} title="Double-click to edit">{value}</span>;
}

/* ── checklist template ──────────────────────────────────────── */
function ItemRow({ item, doc, accent, mut, busy, onDelegate }) {
  const [dueOpen, setDueOpen] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const priority = PRIORITY[item.priority] ? item.priority : 'normal';
  const tags = item.tags || [];
  const overdue = !item.done && item.dueAt && item.dueAt < Date.now();
  const upd = (data) => mut('updateItem', { docId: doc.id, itemId: item.id, data });
  return (
    <motion.li layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} className="group flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-slate-900/[0.035]">
      <div className="pt-[1px]"><Check checked={item.done} color={accent} onChange={() => upd({ done: !item.done })} /></div>
      <div className="flex-1 min-w-0">
        <InlineText value={item.text} onSave={(t) => upd({ text: t })} className={`block text-[15px] leading-snug ${item.done ? 'line-through text-slate-400' : 'text-slate-800'}`} />
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {item.dueAt && (
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${overdue ? 'bg-error/15 text-error' : 'bg-slate-200/70 text-slate-600'}`}>
              <CalendarClock size={11} />{fmtDate(item.dueAt)}{overdue && ' · overdue'}
            </span>
          )}
          {priority !== 'normal' && <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${PRIORITY[priority].cls}`}><Flag size={11} />{PRIORITY[priority].label}</span>}
          {tags.map((t) => <span key={t} dir="auto" className="inline-flex items-center rounded-full bg-accent/15 px-2 py-0.5 text-[11px] text-accent-dim">#{t}</span>)}
          <AssignBadge assign={item.assign} />
          {dueOpen && (
            <span className="inline-flex items-center gap-1">
              <input
                type="datetime-local" autoFocus defaultValue={toLocalInput(item.dueAt)}
                onChange={(e) => upd({ dueAt: e.target.value ? new Date(e.target.value).getTime() : null })}
                onBlur={() => setDueOpen(false)}
                className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[12px] text-slate-700"
              />
            </span>
          )}
        </div>
        {item.description && !descOpen && <p dir="auto" className="mt-1 whitespace-pre-wrap text-[12.5px] leading-snug text-slate-500">{item.description}</p>}
        {descOpen && (
          <textarea
            dir="auto" autoFocus defaultValue={item.description || ''} placeholder="Description…" rows={3}
            onBlur={(e) => { setDescOpen(false); if (e.target.value !== (item.description || '')) upd({ description: e.target.value }); }}
            onKeyDown={(e) => e.key === 'Escape' && setDescOpen(false)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-[12.5px] text-slate-700"
          />
        )}
        {tagsOpen && (
          <input
            dir="auto" autoFocus defaultValue={tags.join(', ')} placeholder="tag1, tag2"
            onBlur={(e) => { setTagsOpen(false); upd({ tags: parseTags(e.target.value) }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setTagsOpen(false); }}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-0.5 text-[12px] text-slate-700"
          />
        )}
      </div>
      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
        <button onClick={() => upd({ priority: PRI_ORDER[(PRI_ORDER.indexOf(priority) + 1) % 3] })} title={`Priority: ${PRIORITY[priority].label} (click to change)`} className="p-1 rounded-md border border-slate-300 bg-white/80 text-slate-500 hover:text-error"><Flag size={14} /></button>
        <button onClick={() => setTagsOpen((o) => !o)} title="Edit tags" className="p-1 rounded-md border border-slate-300 bg-white/80 text-slate-500 hover:text-accent-dim"><Tag size={14} /></button>
        <button onClick={() => setDescOpen((o) => !o)} title="Edit description" className="p-1 rounded-md border border-slate-300 bg-white/80 text-slate-500 hover:text-slate-800"><AlignLeft size={14} /></button>
        <button onClick={() => setDueOpen((o) => !o)} title="Set due date" className="p-1 rounded-md border border-slate-300 bg-white/80 text-slate-500 hover:text-warning"><CalendarClock size={14} /></button>
        {!item.done && <DelegateMenu compact disabled={busy} onPick={(agent) => onDelegate([item], agent)} />}
        <button onClick={() => mut('deleteItem', { docId: doc.id, itemId: item.id })} title="Remove" className="p-1 rounded-md border border-slate-300 bg-white/80 text-slate-500 hover:text-error"><Trash2 size={14} /></button>
      </div>
    </motion.li>
  );
}

function ListTemplate({ doc, mut, busy, onDelegate }) {
  const k = KIND[doc.kind];
  const { done, total } = progressOf(doc);
  const [draft, setDraft] = useState('');
  const open = doc.items.filter((i) => !i.done);
  const add = () => { const t = draft.trim(); if (!t) return; setDraft(''); mut('addItem', { docId: doc.id, data: { text: t } }); };
  const ordered = useMemo(() => [...doc.items].sort((a, b) => Number(a.done) - Number(b.done)), [doc.items]);
  return (
    <>
      <div className="flex items-center gap-4 px-1 pb-3">
        <Ring done={done} total={total} color={k.color} />
        <div className="flex-1 min-w-0 text-[13px] text-slate-500">
          {total ? <><b className="text-slate-700">{done}</b> of <b className="text-slate-700">{total}</b> done{open.length ? ` · ${open.length} open` : ' · all clear 🎉'}</> : 'Nothing here yet — add the first item below.'}
        </div>
        {open.length > 1 && <DelegateMenu disabled={busy} label={`Hand all ${open.length} open items to…`} onPick={(agent) => onDelegate(open, agent)} />}
      </div>
      <ul className="space-y-0.5">
        <AnimatePresence initial={false}>
          {ordered.map((it) => <ItemRow key={it.id} item={it} doc={doc} accent={k.color} mut={mut} busy={busy} onDelegate={onDelegate} />)}
        </AnimatePresence>
      </ul>
      <div className="mt-3 flex items-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-3 py-2 focus-within:border-slate-400">
        <Plus size={16} className="text-slate-400" />
        <input
          dir="auto" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()}
          placeholder="Add an item…"
          className="flex-1 bg-transparent text-[14px] text-slate-800 placeholder-slate-400 focus:outline-none"
        />
        <button onClick={add} disabled={!draft.trim()} className="text-[12px] rounded-md px-2 py-1 text-text disabled:opacity-30" style={{ background: k.color }}>Add</button>
      </div>
    </>
  );
}

/* ── QA template (user-only problem reports: title, description, image, tick, priority) ── */
function QaImage({ api, projectPath, rel }) {
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let dead = false;
    setUrl(''); setErr('');
    (async () => {
      try {
        const r = await api.fs.readBinary(projectPath, rel);
        if (dead) return;
        if (r?.ok) setUrl(`data:${r.mime};base64,${r.base64}`); else setErr(r?.error || 'Cannot load image');
      } catch (e) { if (!dead) setErr(String(e?.message || e)); }
    })();
    return () => { dead = true; };
  }, [api, projectPath, rel]);
  if (err) return <div className="mt-1 flex items-center gap-1 text-[11.5px] text-error"><AlertTriangle size={12} />{rel}: {err}</div>;
  if (!url) return <div className="mt-1 text-[11.5px] text-slate-400"><Loader2 size={12} className="inline animate-spin" /> {rel}</div>;
  return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={rel} className="mt-1.5 max-h-[160px] max-w-full rounded border border-slate-300" /></a>;
}

function QaRow({ item, doc, mut, api, projectPath }) {
  const [descOpen, setDescOpen] = useState(false);
  const [imgOpen, setImgOpen] = useState(false);
  const [err, setErr] = useState('');
  const priority = PRIORITY[item.priority] ? item.priority : 'normal';
  const upd = async (data) => { const r = await mut('updateItem', { docId: doc.id, itemId: item.id, data }); if (r && !r.ok) setErr(r.error || 'Could not save.'); else setErr(''); return r; };
  return (
    <motion.li layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} className="group flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-slate-900/[0.035]">
      <div className="pt-[1px]"><Check checked={item.done} color="#ef4444" onChange={() => upd({ done: !item.done })} /></div>
      <div className="min-w-0 flex-1">
        <InlineText value={item.text} onSave={(t) => upd({ text: t })} className={`block text-[15px] leading-snug ${item.done ? 'line-through text-slate-400' : 'text-slate-800'}`} />
        {priority !== 'normal' && <span className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${PRIORITY[priority].cls}`}><Flag size={11} />{PRIORITY[priority].label}</span>}
        {item.description && !descOpen && <p dir="auto" className="mt-1 whitespace-pre-wrap text-[12.5px] leading-snug text-slate-500">{item.description}</p>}
        {descOpen && (
          <textarea
            dir="auto" autoFocus defaultValue={item.description || ''} placeholder="Description…" rows={3}
            onBlur={(e) => { setDescOpen(false); if (e.target.value !== (item.description || '')) upd({ description: e.target.value }); }}
            onKeyDown={(e) => e.key === 'Escape' && setDescOpen(false)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-[12.5px] text-slate-700"
          />
        )}
        {item.image && <QaImage api={api} projectPath={projectPath} rel={item.image} />}
        {imgOpen && (
          <input
            dir="ltr" autoFocus defaultValue={item.image || ''} placeholder="path/to/screenshot.png (empty = remove)"
            onBlur={async (e) => { setImgOpen(false); if (e.target.value.trim() !== (item.image || '')) await upd({ image: e.target.value.trim() }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setImgOpen(false); }}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-0.5 text-[12px] text-slate-700"
          />
        )}
        {err && <div className="mt-1 text-[12px] text-error">{err}</div>}
      </div>
      <div className="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <button onClick={() => upd({ priority: PRI_ORDER[(PRI_ORDER.indexOf(priority) + 1) % 3] })} title={`Priority: ${PRIORITY[priority].label} (click to change)`} className="rounded-md border border-slate-300 bg-white/80 p-1 text-slate-500 hover:text-error"><Flag size={14} /></button>
        <button onClick={() => setImgOpen((o) => !o)} title="Set image" className="rounded-md border border-slate-300 bg-white/80 p-1 text-slate-500 hover:text-info"><ImageIcon size={14} /></button>
        <button onClick={() => setDescOpen((o) => !o)} title="Edit description" className="rounded-md border border-slate-300 bg-white/80 p-1 text-slate-500 hover:text-slate-800"><AlignLeft size={14} /></button>
        <button onClick={() => mut('deleteItem', { docId: doc.id, itemId: item.id })} title="Remove" className="rounded-md border border-slate-300 bg-white/80 p-1 text-slate-500 hover:text-error"><Trash2 size={14} /></button>
      </div>
    </motion.li>
  );
}

function QaTemplate({ doc, mut, api, projectPath }) {
  const { done, total } = progressOf(doc);
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [image, setImage] = useState('');
  const [priority, setPriority] = useState('normal');
  const [err, setErr] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const ordered = useMemo(() => [...doc.items].sort((a, b) => Number(a.done) - Number(b.done) || PRI_ORDER.indexOf(b.priority || 'normal') - PRI_ORDER.indexOf(a.priority || 'normal')), [doc.items]);
  const add = async () => {
    const t = title.trim();
    if (!t) return;
    const r = await mut('addItem', { docId: doc.id, data: { text: t, description: desc, priority, image: image.trim() } });
    if (r && !r.ok) { setErr(r.error || 'Could not add this report.'); return; }
    setTitle(''); setDesc(''); setImage(''); setPriority('normal'); setErr('');
  };
  const toRel = (abs) => {
    const n = (s) => s.replace(/\\/g, '/').replace(/\/+$/, '');
    const root = n(projectPath || ''), a = n(abs || '');
    const ci = /^[a-z]:/i.test(root);
    return root && (ci ? a.toLowerCase() : a).startsWith(`${ci ? root.toLowerCase() : root}/`) ? a.slice(root.length + 1) : '';
  };
  const onDrop = (e) => {
    e.preventDefault(); setDragOver(false);
    const f = [...(e.dataTransfer?.files || [])][0];
    if (!f) return;
    const rel = toRel(api.fs.pathForFile ? api.fs.pathForFile(f) : '');
    if (!rel) setErr(`${f.name}: not inside the project folder`); else if (!IMG_EXT.test(rel)) setErr(`${f.name}: not an image`); else { setImage(rel); setErr(''); }
  };
  return (
    <>
      <div className="flex items-center gap-4 px-1 pb-3">
        <Ring done={done} total={total} color="#ef4444" />
        <div className="min-w-0 flex-1 text-[13px] text-slate-500">
          {total ? <><b className="text-slate-700">{done}</b> of <b className="text-slate-700">{total}</b> resolved{total - done ? ` · ${total - done} open` : ' · all clear 🎉'}</> : 'No problems reported yet — add the first one below.'}
        </div>
      </div>
      <ul className="space-y-0.5">
        <AnimatePresence initial={false}>
          {ordered.map((it) => <QaRow key={it.id} item={it} doc={doc} mut={mut} api={api} projectPath={projectPath} />)}
        </AnimatePresence>
      </ul>
      <div
        className={`mt-3 space-y-2 rounded-lg border-2 border-dashed px-3 py-2 ${dragOver ? 'border-info bg-info/10' : 'border-slate-300'}`}
        onDragOver={(e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); setDragOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false); }}
        onDrop={onDrop}
      >
        <input dir="auto" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Problem title…" className="w-full bg-transparent text-[14px] text-slate-800 placeholder-slate-400 focus:outline-none" />
        <textarea dir="auto" value={desc} onChange={(e) => setDesc(e.target.value)} rows={2} placeholder="Description (what happened, how to reproduce)…" className="w-full rounded border border-slate-200 bg-white/70 px-2 py-1 text-[12.5px] text-slate-700 focus:outline-none" />
        <div className="flex flex-wrap items-center gap-2">
          <ImageIcon size={14} className="text-slate-400" />
          <input dir="ltr" value={image} onChange={(e) => { setImage(e.target.value); setErr(''); }} placeholder="Image path in project (or drop a file)" className="min-w-[160px] flex-1 rounded border border-slate-200 bg-white/70 px-2 py-0.5 text-[12px] text-slate-700 focus:outline-none" />
          <select value={priority} onChange={(e) => setPriority(e.target.value)} className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[12px] text-slate-700">
            {PRI_ORDER.map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
          </select>
          <button onClick={add} disabled={!title.trim()} className="rounded-md bg-error px-3 py-1 text-[12px] text-text disabled:opacity-30">Add</button>
        </div>
        {err && <div className="text-[12px] text-error">{err}</div>}
      </div>
    </>
  );
}

/* ── note template (markdown) ───────────────────────────────────────────── */
const MD = {
  h1: (p) => <h1 dir="auto" className="mt-1 mb-2 text-[22px] font-bold text-slate-900" {...p} />,
  h2: (p) => <h2 dir="auto" className="mt-4 mb-1.5 text-[18px] font-semibold text-slate-900" {...p} />,
  h3: (p) => <h3 dir="auto" className="mt-3 mb-1 text-[15px] font-semibold text-slate-800" {...p} />,
  p: (p) => <p dir="auto" className="my-2 text-[14.5px] leading-relaxed text-slate-700" {...p} />,
  ul: (p) => <ul className="my-2 list-disc ps-6 space-y-1 text-[14.5px] text-slate-700" {...p} />,
  ol: (p) => <ol className="my-2 list-decimal ps-6 space-y-1 text-[14.5px] text-slate-700" {...p} />,
  li: (p) => <li dir="auto" {...p} />,
  a: (p) => <a className="text-info underline" target="_blank" rel="noreferrer" {...p} />,
  blockquote: (p) => <blockquote dir="auto" className="my-3 border-s-4 border-info/40 bg-info/70 px-3 py-1.5 text-slate-600 rounded-e-md" {...p} />,
  code: ({ className, children, ...p }) => (className
    ? <code className={`${className} text-[12.5px]`} {...p}>{children}</code>
    : <code className="rounded bg-slate-200/80 px-1 py-0.5 text-[12.5px] text-error" {...p}>{children}</code>),
  pre: (p) => <pre dir="ltr" className="my-3 overflow-x-auto rounded-lg bg-surface p-3 text-text text-[12.5px]" {...p} />,
  hr: () => <hr className="my-4 border-slate-300" />,
  table: (p) => <table className="my-3 text-[13.5px] border-collapse" {...p} />,
  th: (p) => <th className="border border-slate-300 bg-slate-100 px-2 py-1 text-start" {...p} />,
  td: (p) => <td className="border border-slate-300 px-2 py-1" {...p} />,
};

const TEXT_EXT = /\.(md|markdown|mdx|txt|json|js|jsx|ts|tsx|css|html|yml|yaml|toml|log|csv)$/i;
const IMG_EXT = /\.(png|jpe?g|gif|webp|svg)$/i;
const PDF_EXT = /\.pdf$/i;
const MD_EXT = /\.(md|markdown|mdx)$/i;

/** Preview of one attached project file, loaded through the guarded fs channels. */
function AttachmentPreview({ api, projectPath, att, onClose }) {
  const [st, setSt] = useState({ loading: true });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let dead = false;
    setSt({ loading: true });
    const done = (v) => { if (!dead) setSt(v); };
    (async () => {
      try {
        if (IMG_EXT.test(att.rel) || PDF_EXT.test(att.rel)) {
          const r = await api.fs.readBinary(projectPath, att.rel);
          done(r?.ok ? { kind: PDF_EXT.test(att.rel) ? 'pdf' : 'img', url: `data:${r.mime};base64,${r.base64}` } : { error: r?.error || 'Cannot preview this file.' });
        } else {
          const r = await api.fs.read(projectPath, att.rel);
          if (!r?.ok) done({ error: r?.error || 'Cannot read this file.' });
          else if (r.binary) done({ error: 'Binary file — no preview.' });
          else done({ kind: MD_EXT.test(att.rel) ? 'md' : 'text', text: r.content, truncated: r.truncated, mtimeMs: r.mtimeMs });
        }
      } catch (e) { done({ error: String(e?.message || e) }); }
    })();
    return () => { dead = true; };
  }, [api, projectPath, att.rel, reloadKey]);
  useEffect(() => { setEditing(false); setSaveErr(''); }, [att.rel]);
  const canEdit = (st.kind === 'md' || st.kind === 'text') && !st.truncated && TEXT_EXT.test(att.rel);
  const save = async () => {
    setSaving(true); setSaveErr('');
    try {
      // The main process shows the native "Save changes?" confirmation before anything is written.
      const r = await api.fs.mutate(projectPath, 'write', att.rel, { content: draft, expectedMtimeMs: st.mtimeMs });
      if (r?.ok) { setEditing(false); setReloadKey((k) => k + 1); }
      else if (r?.cancelled) setSaveErr('Save cancelled — nothing was written.');
      else if (r?.code === 'CONFLICT') setSaveErr('The file changed on disk since you opened it. Reload to get the latest version (your edit stays in the box until then).');
      else setSaveErr(r?.error || 'Could not save the file.');
    } catch (e) { setSaveErr(String(e?.message || e)); } finally { setSaving(false); }
  };
  return (
    <div className="mt-2 rounded-lg border border-slate-300 bg-white/80 p-3">
      <div className="mb-2 flex items-center gap-2 text-[12px] text-slate-500">
        <FileText size={13} /><span dir="ltr" className="truncate">{att.rel}</span>
        {canEdit && !editing && <button onClick={() => { setDraft(st.text); setEditing(true); setSaveErr(''); }} title="Edit this file" className="ms-auto flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 hover:text-info"><Pencil size={12} />Edit</button>}
        {editing && (
          <span className="ms-auto flex items-center gap-1.5">
            <button onClick={() => { setEditing(false); setSaveErr(''); }} disabled={saving} className="rounded border border-slate-300 px-2 py-0.5 hover:text-slate-900 disabled:opacity-40">Cancel</button>
            <button onClick={() => { setEditing(false); setSaveErr(''); setReloadKey((k) => k + 1); }} disabled={saving} title="Reload from disk (discards your edit)" className="rounded border border-slate-300 px-2 py-0.5 hover:text-slate-900 disabled:opacity-40">Reload</button>
            <button onClick={save} disabled={saving || draft === st.text} className="flex items-center gap-1 rounded bg-info px-2 py-0.5 text-text disabled:opacity-40">{saving && <Loader2 size={11} className="animate-spin" />}Save…</button>
          </span>
        )}
        <button onClick={onClose} title="Close preview" className={`${canEdit || editing ? '' : 'ms-auto '}p-0.5 rounded hover:text-slate-800`}><X size={14} /></button>
      </div>
      {saveErr && <div className="mb-2 flex items-center gap-2 text-[12px] text-error"><AlertTriangle size={13} />{saveErr}</div>}
      {editing && <textarea dir="auto" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} className="h-[320px] w-full rounded border border-slate-300 bg-white p-2 font-mono text-[12.5px] text-slate-800 focus:outline-none focus:border-accent" />}
      {st.loading && <div className="flex items-center gap-2 text-[12px] text-slate-400"><Loader2 size={13} className="animate-spin" /> Loading…</div>}
      {st.error && <div className="flex items-center gap-2 text-[12px] text-error"><AlertTriangle size={13} />{st.error}</div>}
      {st.kind === 'img' && <img src={st.url} alt={att.name} className="max-h-[360px] max-w-full rounded" />}
      {st.kind === 'pdf' && <iframe title={att.name} src={st.url} className="h-[420px] w-full rounded border border-slate-200" />}
      {st.kind === 'md' && !editing && <Markdown components={MD}>{st.text}</Markdown>}
      {st.kind === 'text' && !editing && <pre dir="ltr" className="max-h-[360px] overflow-auto rounded bg-surface p-3 text-[12px] text-text">{st.text}</pre>}
      {st.truncated && <div className="mt-1 text-[11px] text-warning">Showing the first part of the file only.</div>}
    </div>
  );
}

function Attachments({ doc, mut, api, projectPath }) {
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState('');
  const [openId, setOpenId] = useState(null);
  const list = doc.attachments || [];
  const opened = list.find((a) => a.id === openId) || null;
  useEffect(() => { setOpenId(null); setErr(''); setDraft(''); }, [doc.id]);
  const [dragOver, setDragOver] = useState(false);
  const attach = async (rel) => {
    const r = await mut('addAttachment', { docId: doc.id, data: { rel } });
    if (r?.ok) { setErr(''); return true; }
    setErr(r?.error || 'Could not attach this file (already attached, or not inside the project).');
    return false;
  };
  const add = async () => {
    const rel = draft.trim();
    if (rel && (await attach(rel))) setDraft('');
  };
  // Absolute path of a dropped OS file -> project-relative path ('' when it is outside the project).
  const toRel = (abs) => {
    const norm = (s) => s.replace(/\\/g, '/').replace(/\/+$/, '');
    const root = norm(projectPath || ''), a = norm(abs || '');
    const ci = /^[a-z]:/i.test(root) || /^\/\//.test(root); // Windows paths compare case-insensitively
    const [r2, a2] = ci ? [root.toLowerCase(), a.toLowerCase()] : [root, a];
    return root && a2.startsWith(`${r2}/`) ? a.slice(root.length + 1) : '';
  };
  const onDrop = async (e) => {
    e.preventDefault(); setDragOver(false);
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) { setErr('Drop files from your file explorer.'); return; }
    const problems = [];
    for (const f of files) {
      const abs = api.fs.pathForFile ? api.fs.pathForFile(f) : '';
      const rel = toRel(abs);
      if (!abs) problems.push(`${f.name}: path not available`);
      else if (!rel) problems.push(`${f.name}: not inside the project folder`);
      else if (!(await attach(rel))) problems.push(`${f.name}: could not be attached`);
    }
    if (problems.length) setErr(problems.join(' · '));
  };
  const previewable = (a) => IMG_EXT.test(a.rel) || PDF_EXT.test(a.rel) || TEXT_EXT.test(a.rel);
  return (
    <section
      className={`mt-6 border-t border-slate-300/70 pt-4 rounded-lg transition-colors ${dragOver ? 'bg-info/10 outline outline-2 outline-dashed outline-info' : ''}`}
      onDragOver={(e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false); }}
      onDrop={onDrop}
    >
      <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-slate-700"><Paperclip size={14} />Attachments<span className="font-normal text-slate-400">{list.length}</span></div>
      {!list.length && <p className="text-[12.5px] text-slate-400">No files attached. Drag files from your explorer here, or type a path relative to the project folder (e.g. docs/spec.pdf).</p>}
      <ul className="space-y-1">
        {list.map((a) => (
          <li key={a.id} className="group flex items-center gap-2 rounded-md px-2 py-1 hover:bg-slate-900/[0.035]">
            <FileText size={14} className="shrink-0 text-slate-400" />
            <button disabled={!previewable(a)} onClick={() => setOpenId(openId === a.id ? null : a.id)} title={previewable(a) ? 'Preview' : 'No preview for this file type'} className="flex min-w-0 flex-1 items-baseline gap-2 text-start disabled:cursor-default">
              <span dir="auto" className="truncate text-[13.5px] text-slate-800">{a.name}</span>
              <span dir="ltr" className="truncate text-[11px] text-slate-400">{a.rel}</span>
            </button>
            {previewable(a) && <Eye size={13} className="text-slate-400" />}
            <button onClick={() => { if (openId === a.id) setOpenId(null); mut('removeAttachment', { docId: doc.id, data: { attachmentId: a.id } }); }} title="Remove attachment" className="p-1 rounded-md text-slate-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-error"><Trash2 size={13} /></button>
          </li>
        ))}
      </ul>
      {opened && <AttachmentPreview api={api} projectPath={projectPath} att={opened} onClose={() => setOpenId(null)} />}
      <div className="mt-2 flex items-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-3 py-1.5 focus-within:border-slate-400">
        <Plus size={15} className="text-slate-400" />
        <input dir="ltr" value={draft} onChange={(e) => { setDraft(e.target.value); setErr(''); }} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Attach a project file: path/to/file.pdf" className="flex-1 bg-transparent text-[13px] text-slate-800 placeholder-slate-400 focus:outline-none" />
        <button onClick={add} disabled={!draft.trim()} className="rounded-md bg-info px-2 py-1 text-[12px] text-text disabled:opacity-30">Attach</button>
      </div>
      {err && <div className="mt-1 text-[12px] text-error">{err}</div>}
    </section>
  );
}

function NoteTemplate({ doc, mut, api, projectPath }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(doc.body);
  useEffect(() => { setDraft(doc.body); setEditing(false); }, [doc.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => { setEditing(false); if (draft !== doc.body) mut('updateDoc', { docId: doc.id, data: { body: draft } }); };
  const cancel = () => { setDraft(doc.body); setEditing(false); };
  return (
    <>
      <div className="flex justify-end gap-2 pb-2">
        {editing
          ? <>
              <button onClick={cancel} className="rounded-md border border-slate-300 bg-white/80 px-3 py-1 text-[12px] text-slate-600 hover:text-slate-900">Cancel</button>
              <button onClick={save} className="flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium text-text bg-info hover:bg-info"><Eye size={13} /> Save & preview</button>
            </>
          : <button onClick={() => setEditing(true)} className="flex items-center gap-1.5 rounded-md border border-slate-300 bg-white/80 px-3 py-1 text-[12px] text-slate-600 hover:text-info"><Pencil size={13} /> Edit markdown</button>}
      </div>
      {editing
        ? (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <textarea dir="auto" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Write markdown…" className="w-full min-h-[320px] rounded-lg border border-slate-300 bg-white p-3 font-mono text-[13px] text-slate-800 focus:outline-none focus:border-accent" />
            <div className="min-h-[320px] overflow-auto rounded-lg border border-dashed border-slate-300 bg-white/60 px-4 py-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-widest text-slate-400">Live preview</div>
              {draft.trim() ? <Markdown components={MD}>{draft}</Markdown> : <p className="py-6 text-center text-[12.5px] text-slate-400">Nothing to preview yet.</p>}
            </div>
          </div>
        )
        : doc.body.trim()
          ? <Markdown components={MD}>{doc.body}</Markdown>
          : <p className="py-10 text-center text-[13px] text-slate-400">This note is empty — click “Edit markdown”.</p>}
      <Attachments doc={doc} mut={mut} api={api} projectPath={projectPath} />
    </>
  );
}

/* ── the whiteboard ─────────────────────────────────────────────────────── */
function Whiteboard({ doc, mut, api, projectPath, busy, onDelegate, editTitle, onTitleDone, onDelete }) {
  const k = doc && KIND[doc.kind];
  const [confirmDel, setConfirmDel] = useState(false);
  useEffect(() => setConfirmDel(false), [doc?.id]);
  return (
    <div className="relative h-full rounded-2xl p-[10px] shadow-[0_24px_70px_rgba(0,0,0,0.65)]" style={{ background: 'linear-gradient(145deg,#d9dde5,#9aa1ae 55%,#c9ced8)' }}>
      <div className="relative h-full overflow-hidden rounded-xl" style={{ background: 'linear-gradient(160deg,#fbfcfe,#eef1f6)' }}>
        {/* faint marker-board sheen */}
        <div className="pointer-events-none absolute inset-0 opacity-60" style={{ background: 'radial-gradient(120% 60% at 20% 0%, rgba(255,255,255,0.9), transparent 60%)' }} />
        {!doc ? (
          <div className="relative h-full flex flex-col items-center justify-center gap-3 text-slate-400">
            <FolderOpen size={46} strokeWidth={1.3} />
            <div className="text-[15px] font-medium text-slate-500">Pick a file from the drawers</div>
            <div className="text-[12px]">It will be pinned here on the whiteboard.</div>
          </div>
        ) : (
          <div className="relative h-full overflow-y-auto px-7 py-6">
            <AnimatePresence mode="wait">
              <motion.div key={doc.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
                <header className="mb-4 flex items-start gap-3">
                  <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style={{ background: `${k.color}22` }}><k.Icon size={19} style={{ color: k.ink }} /></div>
                  <div className="flex-1 min-w-0">
                    <InlineText
                      value={doc.title} className="block text-[24px] font-bold leading-tight text-slate-900" startEditing={editTitle}
                      onSave={(t) => { mut('updateDoc', { docId: doc.id, data: { title: t } }); onTitleDone?.(); }}
                    />
                    <div className="mt-1 flex items-center gap-2 text-[12px] text-slate-500">
                      <span className="rounded-full px-2 py-0.5 font-medium" style={{ background: `${k.color}22`, color: k.ink }}>{k.single}</span>
                      <span>{doc.createdBy === 'user' ? 'by you' : <>by <b className="text-slate-600">{doc.createdBy}</b></>}</span>
                      <span>·</span><span>updated {ago(doc.updatedAt)}</span>
                    </div>
                  </div>
                  {doc.kind === 'checklist' && <ExportMenu doc={doc} />}
                  <button
                    onClick={() => (confirmDel ? onDelete(doc.id) : setConfirmDel(true))}
                    onBlur={() => setConfirmDel(false)}
                    className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] ${confirmDel ? 'border-error bg-error/10 text-error' : 'border-slate-300 bg-white/80 text-slate-500 hover:text-error'}`}
                  >
                    <Trash2 size={13} />{confirmDel ? 'Confirm delete' : 'Delete'}
                  </button>
                </header>
                <div className="mb-4 h-px bg-gradient-to-r from-slate-300 via-slate-200 to-transparent" />
                {doc.kind === 'article' ? <ArticleTemplate doc={doc} /> : doc.kind === 'qa' ? <QaTemplate doc={doc} mut={mut} api={api} projectPath={projectPath} /> : doc.kind === 'note' ? <NoteTemplate doc={doc} mut={mut} api={api} projectPath={projectPath} /> : <ListTemplate doc={doc} mut={mut} busy={busy} onDelegate={onDelegate} />}
              </motion.div>
            </AnimatePresence>
          </div>
        )}
      </div>
      {/* marker tray */}
      <div className="absolute -bottom-2 left-1/2 flex h-3 w-[46%] -translate-x-1/2 items-center justify-center gap-3 rounded-b-md bg-gradient-to-b from-slate-400 to-slate-500 shadow-lg">
        {['#2563eb', '#16a34a', '#dc2626'].map((c) => <span key={c} className="h-1.5 w-9 rounded-full" style={{ background: c }} />)}
      </div>
    </div>
  );
}

/* ── drawers (file list) ────────────────────────────────────────────────── */
function TemplateMenu({ onPick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div className="relative mt-1.5" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-line py-1.5 text-[11px] text-text-dim hover:bg-white/5">
        <Sparkles size={12} className="text-warning" />From template<ChevronDown size={12} />
      </button>
      {open && (
        <ul className="absolute left-0 right-0 top-full z-30 mt-1 rounded-lg border border-line bg-surface-2 p-1 shadow-xl">
          {Object.entries(TEMPLATES).map(([id, t]) => {
            const K = KIND[t.kind];
            return (
              <li key={id}>
                <button onClick={() => { setOpen(false); onPick(id); }} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-text hover:bg-white/10">
                  <K.Icon size={13} style={{ color: K.color }} />{t.label}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SourceBadge({ source }) {
  if (!source) return null;
  const by = {
    server: { Icon: Cloud, label: 'سرور', cls: 'text-success border-success/30 bg-success/10' },
    local: { Icon: HardDrive, label: 'لوکال', cls: 'text-info border-info/30 bg-info/10' },
    offline: { Icon: CloudOff, label: 'سرور (آفلاین)', cls: 'text-error border-error/30 bg-error/10' },
  }[source.mode] || null;
  if (!by) return null;
  const { Icon, label, cls } = by;
  return (
    <span dir="auto" title={source.serverUrl || ''} className={`flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${cls}`}>
      <Icon size={10} />{label}
    </span>
  );
}

function Drawers({ docs, selectedId, onSelect, onCreate, onTemplate, source }) {
  const [q, setQ] = useState('');
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? docs.filter((d) => d.title.toLowerCase().includes(t) || d.body.toLowerCase().includes(t) || d.items.some((i) => i.text.toLowerCase().includes(t) || (i.description || '').toLowerCase().includes(t) || (i.tags || []).some((g) => g.toLowerCase().includes(t)))) : docs;
  }, [docs, q]);
  const [showDone, setShowDone] = useState(false);
  const completed = filtered.filter(isCompletedList).sort((a, b) => b.updatedAt - a.updatedAt);
  const active = filtered.filter((d) => !isCompletedList(d));
  const searching = q.trim().length > 0;
  return (
    <div className="flex h-full flex-col rounded-2xl border border-line bg-surface/95 shadow-[0_24px_70px_rgba(0,0,0,0.6)] backdrop-blur">
      <div className="px-4 pt-4 pb-3">
        <div className="flex items-center gap-2 text-text"><FolderOpen size={17} className="text-warning" /><span className="text-[14px] font-semibold">Document Cabinet</span><SourceBadge source={source} /><span className="ml-auto text-[11px] text-text-mute">{docs.length} files</span></div>
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-line bg-black/30 px-2.5 py-1.5 focus-within:border-warning/50">
          <Search size={14} className="text-text-mute" />
          <input dir="auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files…" className="flex-1 bg-transparent text-[12.5px] text-text placeholder:text-text-mute focus:outline-none" />
        </div>
        <div className="mt-2.5 grid grid-cols-4 gap-1.5">
          {KINDS.map((kind) => {
            const K = KIND[kind];
            return (
              <button key={kind} onClick={() => onCreate(kind)} className="flex flex-col items-center gap-0.5 rounded-lg border border-line py-1.5 text-[11px] text-text-dim hover:bg-white/5" title={`New ${K.single.toLowerCase()}`}>
                <span className="flex items-center gap-1"><Plus size={11} /><K.Icon size={13} style={{ color: K.color }} /></span>{K.single}
              </button>
            );
          })}
        </div>
        <TemplateMenu onPick={onTemplate} />
      </div>
      <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-3">
        {KINDS.map((kind) => {
          const K = KIND[kind];
          const list = active.filter((d) => d.kind === kind);
          if (!list.length) return null;
          return (
            <section key={kind}>
              {/* drawer label plate */}
              <div className="mb-1.5 flex items-center gap-2 rounded-md px-2 py-1" style={{ background: `${K.color}18` }}>
                <K.Icon size={13} style={{ color: K.color }} />
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: K.color }}>{K.label}</span>
                <span className="ml-auto text-[11px] text-text-mute">{list.length}</span>
              </div>
              <ul className="space-y-1">
                {list.map((d) => {
                  const { done, total } = progressOf(d);
                  const sel = d.id === selectedId;
                  return (
                    <li key={d.id}>
                      <button
                        onClick={() => onSelect(d.id)}
                        className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${sel ? 'bg-white/[0.08]' : 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.05]'}`}
                        style={sel ? { borderColor: `${K.color}88` } : undefined}
                      >
                        <div dir="auto" className="truncate text-[13px] text-text">{d.title}</div>
                        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-text-mute">
                          <span className="truncate">{d.createdBy === 'user' ? 'you' : d.createdBy}</span><span>·</span><span>{ago(d.updatedAt)}</span>
                          {d.kind !== 'note' && d.kind !== 'article' && <span className="ml-auto" style={{ color: total && done === total ? K.color : undefined }}>{done}/{total}</span>}
                        </div>
                        {d.kind !== 'note' && d.kind !== 'article' && total > 0 && (
                          <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full transition-all" style={{ width: `${(done / total) * 100}%`, background: K.color }} /></div>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {completed.length > 0 && (
          <section>
            <button onClick={() => setShowDone((v) => !v)} className="mb-1.5 flex w-full items-center gap-2 rounded-md px-2 py-1 text-left" style={{ background: '#10b98118' }}>
              <CheckCircle2 size={13} style={{ color: '#10b981' }} />
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: '#10b981' }}>Completed</span>
              <span className="ml-auto text-[11px] text-text-mute">{completed.length}</span>
              <ChevronDown size={13} className={`text-text-mute transition-transform ${showDone || searching ? '' : '-rotate-90'}`} />
            </button>
            {(showDone || searching) && (
              <ul className="space-y-1">
                {completed.map((d) => {
                  const { done, total } = progressOf(d);
                  const sel = d.id === selectedId;
                  return (
                    <li key={d.id}>
                      <button onClick={() => onSelect(d.id)} className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${sel ? 'bg-white/[0.08] border-success/50' : 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.05]'}`}>
                        <div dir="auto" className="truncate text-[13px] text-text-dim line-through decoration-gray-600">{d.title}</div>
                        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-text-mute">
                          <span className="truncate">{d.createdBy === 'user' ? 'you' : d.createdBy}</span><span>·</span><span>{ago(d.updatedAt)}</span>
                          <span className="ml-auto text-success">{done}/{total}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
        {!filtered.length && (
          <div className="px-2 py-8 text-center text-[12.5px] text-text-mute">
            <Sparkles size={22} className="mx-auto mb-2 text-text-mute" />
            {docs.length ? 'No file matches your search.' : 'The cabinet is empty. Create a file above — or ask aminDamon to remember something for you.'}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── main ───────────────────────────────────────────────────────────────── */
export default function CabinetPanel({ open, api, projectPath, docs, onDocs, busy, onClose, onDelegate }) {
  const [selectedId, setSelectedId] = useState(null);
  const [editTitleId, setEditTitleId] = useState(null);
  const [source, setSource] = useState(null);
  const selected = docs.find((d) => d.id === selectedId) || null;

  useEffect(() => {
    if (!open || !projectPath || !api?.cabinet?.source) { setSource(null); return undefined; }
    let cancelled = false;
    api.cabinet.source(projectPath).then((r) => { if (!cancelled) setSource(r); }).catch(() => { if (!cancelled) setSource(null); });
    return () => { cancelled = true; };
  }, [open, projectPath, api, docs]);

  useEffect(() => { if (selectedId && !docs.some((d) => d.id === selectedId)) setSelectedId(null); }, [docs, selectedId]);
  useEffect(() => { if (!open) { setEditTitleId(null); } }, [open]);
  useEffect(() => { setSelectedId(null); }, [projectPath]);
  useEffect(() => {
    if (!open) return undefined;
    const h = (e) => { if (e.key === 'Escape' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);

  const mut = async (action, extra = {}) => {
    const r = await api.cabinet.mutate({ projectPath, action, ...extra });
    if (r?.docs) onDocs(projectPath, r.docs);
    return r;
  };
  const create = async (kind) => {
    const r = await mut('createDoc', { data: { kind, title: `New ${KIND[kind].single.toLowerCase()}` } });
    if (r?.result?.id) { setSelectedId(r.result.id); setEditTitleId(r.result.id); }
  };
  const createFromTemplate = async (id) => {
    const t = TEMPLATES[id];
    if (!t) return;
    const data = { kind: t.kind, title: t.title };
    if (t.body) data.body = t.body;
    if (t.items) data.items = t.items.map((i) => ({ ...i }));
    const r = await mut('createDoc', { data });
    if (r?.result?.id) { setSelectedId(r.result.id); setEditTitleId(r.result.id); }
  };
  const remove = async (id) => { await mut('deleteDoc', { docId: id }); setSelectedId(null); };
  const delegate = (items, agent) => selected && onDelegate({ doc: selected, items, agent, mut });

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="absolute inset-0 z-20 pointer-events-none" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ delay: 0.35, duration: 0.3 }}>
          <button onClick={onClose} className="pointer-events-auto absolute right-5 max-md:right-2 top-5 max-md:top-2 z-30 flex items-center gap-1.5 rounded-full border border-border bg-black/50 px-3 py-1.5 max-md:min-h-11 text-[12px] text-text-dim backdrop-blur hover:text-text">
            <X size={14} /> Back to the floor <kbd className="ml-1 rounded border border-border px-1 text-[10px] text-text-mute max-md:hidden">Esc</kbd>
          </button>
          <div className="absolute inset-x-5 bottom-6 top-16 flex gap-5 max-md:inset-x-2 max-md:bottom-2 max-md:top-14 max-md:flex-col max-md:gap-2">
            <motion.div className="pointer-events-auto w-[290px] shrink-0 max-md:w-full max-md:max-h-[38%] max-md:overflow-y-auto" initial={{ x: -30, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.45 }}>
              <Drawers docs={docs} selectedId={selectedId} onSelect={setSelectedId} onCreate={create} onTemplate={createFromTemplate} source={source} />
            </motion.div>
            <motion.div className="pointer-events-auto min-w-0 flex-1" initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.55 }}>
              <Whiteboard
                doc={selected} mut={mut} api={api} projectPath={projectPath} busy={busy} onDelegate={delegate} onDelete={remove}
                editTitle={selected && editTitleId === selected.id} onTitleDone={() => setEditTitleId(null)}
              />
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

