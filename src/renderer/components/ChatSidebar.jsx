import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Markdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import {
  Send, Loader2, PanelLeftClose, PanelLeftOpen, Maximize2, Minimize2, FolderOpen,
  Search, FileText, FolderTree, Settings, Eraser, Shrink, Zap, X, ListPlus, ArrowRight, MessageSquare, Sparkles, Activity, ThumbsUp, ThumbsDown, Paperclip, ScrollText, Check, Wand2, DollarSign, MoreHorizontal, Target, Copy,
} from 'lucide-react';
import ContextMeter, { meterColor } from './ContextMeter.jsx';
import AgentBadge from './AgentBadge.jsx';
import TeamControls from './TeamControls.jsx';
import { agentMeta } from '../lib/agents.js';
import TaskStatusBar from './TaskStatusBar.jsx';
import ChangedFilesPanel from './ChangedFilesPanel.jsx';
import CommandsPanel from './CommandsPanel.jsx';
import SchedulePanel from './SchedulePanel.jsx';
import GoalStatusBar, { GOAL_INPUT_MAX, useGoalToggle } from './GoalControls.jsx';
import SkillsPanel from './SkillsPanel.jsx';
import { detectRTL, dirOf, nodeText } from '../lib/rtl.js';
import { fuzzyFilter } from '../lib/fuzzy.js';

function MoreMenu({ items, session }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const anyActive = items.some((i) => i.active);
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="More"
        className={`p-1.5 rounded-md transition-colors ${anyActive || open ? 'text-accent bg-accent/10' : 'text-text-dim hover:text-accent hover:bg-white/5'}`}
      >
        <MoreHorizontal size={15} />
      </button>
      {open && (
        <div className="absolute bottom-full right-0 mb-1.5 w-44 rounded-lg bg-bg border border-line shadow-xl py-1 z-30">
          {items.map(({ label, icon: Icon, onClick, active }) => (
            <button
              key={label}
              disabled={!session}
              onClick={() => { setOpen(false); onClick?.(); }}
              className={`w-full flex items-center gap-2 px-3 py-1.5 text-[12px] text-left transition-colors disabled:opacity-40 ${active ? 'text-accent bg-accent/10' : 'text-text-dim hover:text-accent hover:bg-white/5'}`}
            >
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const MIN_W = 320;
const MAX_W = 760;
const DEFAULT_W = 400;
const WIDE_W = 600;
const RAIL_W = 60;
const LS_KEY = 'damon.chatSidebar';

const folderName = (p) => (p || '').split(/[\\/]/).filter(Boolean).pop() || p || '';
// Direct API-key providers bill per token with no flat plan: a hard cost cap is mandatory for every task on
// them (src/main/index.js's BUDGET_REQUIRED check). CLI providers (claude/codex) are a fixed subscription,
// so no cap applies there.
const API_KEY_PROVIDER_IDS = ['anthropic', 'openai-compatible', 'google-genai'];

const fmtTokens = (pct) => {
  const t = Math.round(pct * 2000); // pct of a 200k window
  return t >= 1000 ? `~${(t / 1000).toFixed(1)}k tok` : `~${t} tok`;
};

// Per-block direction: Persian paragraphs go RTL, code blocks stay LTR.
const block = (Tag) => ({ node, children, ...props }) => <Tag dir={dirOf(nodeText(children))} {...props}>{children}</Tag>;
const MD_COMPONENTS = {
  p: block('p'), h1: block('h1'), h2: block('h2'), h3: block('h3'), h4: block('h4'),
  ul: block('ul'), ol: block('ol'), blockquote: block('blockquote'),
};

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return {
      collapsed: !!p.collapsed,
      width: Math.min(MAX_W, Math.max(MIN_W, Number(p.width) || DEFAULT_W)),
    };
  } catch {
    return { collapsed: false, width: DEFAULT_W };
  }
}

function HexLogo({ size = 34 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 140 160" style={{ filter: 'drop-shadow(0 0 8px rgba(245,158,11,.45))' }}>
      <path d="M0,0 L0,160 L60,160 Q140,160 140,80 Q140,0 60,0 Z" fill="#b45309" />
      <path d="M28,24 L28,136 L58,136 Q108,136 108,80 Q108,24 58,24 Z" fill="#451a03" />
      <line x1="68" y1="20" x2="110" y2="80" stroke="#fbbf24" strokeWidth="6" strokeLinecap="round" opacity="0.7" />
      <g transform="translate(104, 118)">
        <line x1="0" y1="0" x2="20" y2="20" stroke="#fbbf24" strokeWidth="5" strokeLinecap="round" />
        <line x1="20" y1="0" x2="0" y2="20" stroke="#fbbf24" strokeWidth="5" strokeLinecap="round" />
      </g>
    </svg>
  );
}

function IconBtn({ onClick, title, active, disabled, danger, children }) {
  return (
    <button
      onClick={onClick}
      title={title}
      disabled={disabled}
      className={`w-8 h-8 max-md:w-11 max-md:h-11 shrink-0 rounded-lg flex items-center justify-center transition-all duration-150 disabled:opacity-40 hover:scale-[1.07] active:scale-95 ${
        active ? 'bg-accent/15 text-accent' : danger ? 'text-error hover:bg-error/10' : 'text-text-dim hover:text-text hover:bg-white/[0.07]'
      }`}
    >
      {children}
    </button>
  );
}

function CompressButton({ onCompress, disabled }) {
  const [running, setRunning] = useState(false);
  const click = async () => {
    if (running || disabled) return;
    setRunning(true);
    try { await onCompress(); } finally { setRunning(false); }
  };
  return (
    <button
      onClick={click}
      disabled={disabled || running}
      title="Compress context: agents summarise their work and restart from the summary (safe while a task runs - happens between turns). Lowers token cost."
      className="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-accent hover:bg-accent/10 disabled:opacity-40 transition-colors"
    >
      {running ? <Loader2 size={15} className="animate-spin" /> : <Shrink size={15} />}
    </button>
  );
}

function ClearButton({ onClear }) {
  const [armed, setArmed] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const click = () => {
    if (!armed) {
      setArmed(true);
      timer.current = setTimeout(() => setArmed(false), 3000);
    } else {
      clearTimeout(timer.current);
      setArmed(false);
      onClear();
    }
  };
  return (
    <button
      onClick={click}
      onMouseLeave={() => { clearTimeout(timer.current); setArmed(false); }}
      title="Kill and respawn all agents with fresh context"
      className={`h-8 shrink-0 rounded-lg flex items-center gap-1.5 text-[11px] transition-colors ${
        armed ? 'bg-error text-text px-2.5' : 'w-8 justify-center text-error hover:bg-error/10'
      }`}
    >
      <Eraser size={15} />{armed && <span>Click again to clear</span>}
    </button>
  );
}

function CopyButton({ text, className = '' }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  const click = async (e) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(text || ''); } catch { /* clipboard unavailable */ }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      onClick={click}
      title="Copy"
      className={`shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-text-dim hover:text-text hover:bg-white/[0.07] transition-colors ${className}`}
    >
      {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
    </button>
  );
}

function Message({ m, trust, onVote, vote }) {
  if (m.role === 'user') {
    const rtl = detectRTL(m.text);
    return (
      <div className="group flex justify-end items-start gap-1.5">
        <CopyButton text={m.text} className="mt-2 opacity-0 group-hover:opacity-100" />
        <div
          dir={rtl ? 'rtl' : 'ltr'}
          className="max-w-[88%] rounded-2xl rounded-br-md px-3.5 py-2 text-[14px] leading-relaxed text-text whitespace-pre-wrap break-words select-text"
          style={{ background: 'var(--accent-glow)', border: '1px solid rgba(245,158,11,0.3)' }}
        >
          {m.text}
        </div>
      </div>
    );
  }
  if (m.error) {
    return (
      <div dir={dirOf(m.text)} className="rounded-2xl rounded-bl-md px-3.5 py-2 text-[13px] text-error border border-error/30 bg-error/[0.07] select-text">
        {m.text}
      </div>
    );
  }
  return (
    <div className="group space-y-1.5">
      {m.trail?.length > 0 && (
        <div className="flex items-center gap-1 flex-wrap">
          {m.trail.map((a, i) => {
            return (
              <React.Fragment key={i}>
                {i > 0 && <ArrowRight size={10} className="text-text-mute" />}
                <AgentBadge agent={a} trust={trust?.[a]} />
              </React.Fragment>
            );
          })}
        </div>
      )}
      <div className="flex items-start gap-1.5">
        <div className="md flex-1 rounded-2xl rounded-bl-md px-3.5 py-2.5 text-[14px] text-text bg-white/[0.04] border border-white/[0.06] select-text overflow-x-auto">
          <Markdown rehypePlugins={[rehypeHighlight]} components={MD_COMPONENTS}>{m.text}</Markdown>
        </div>
        <CopyButton text={m.text} className="mt-2 opacity-0 group-hover:opacity-100" />
      </div>
      {m.trail?.length > 0 && onVote && (
        <div className="flex items-center gap-1 px-1">
          {[['up', ThumbsUp, 'Good answer — raises trust of the agents involved'], ['down', ThumbsDown, 'Bad answer — lowers trust of the agents involved']].map(([v, Icon, tip]) => (
            <button
              key={v}
              onClick={() => onVote(m, v)}
              disabled={!!vote}
              title={tip}
              className={`w-6 h-6 rounded-md flex items-center justify-center transition-colors disabled:cursor-default ${
                vote === v ? (v === 'up' ? 'text-success bg-success/10' : 'text-error bg-error/10') : 'text-text-dim hover:text-text hover:bg-white/[0.07] disabled:opacity-30'
              }`}
            >
              <Icon size={13} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

import { ProviderChip, ModelChip } from './ProviderPanel.jsx';
import PowerSelector from './PowerSelector.jsx';
import { isFeatureLocked, FeatureLockBadge } from './LicenseControls.jsx';

export default function ChatSidebar({
  providerState = null,
  models = null,
  mobile = false, mobileHidden = false,
  session, chatName = '', messages = [], contextUsage = 0, busy, full, taskRows = [], focusTaskId, onFocusTask, onTaskPause, onTaskResume, onTaskCancel, onSend, onClearContext, onCompressContext, onReport,
  projectsOpen, onToggleProjects, inviteCount = 0, onSeo, seoActive, onClaudeMd, claudeMdActive, onFiles, filesActive, onResources, resourcesActive, onSettings,
  queued = [], onQueue, onUnqueue, onInject, rules = { global: [], project: [] }, onOpenRules,
  statuses, statusMessages, pausedAgents, taskPaused, cancelling, onAgentPause, onAgentResume, onAgentCancel,
  fileChanges = [], onOpenFile, onClearFileChanges, commandRuns = [], onClearCommandRuns, onCancelCommand,
  inlineRequest = null, goalState, agentGoalQuestion, license = null, summaryInstallCards = {}, onPower,
}) {
  const [prefs, setPrefs] = useState(loadPrefs);
  const [dragging, setDragging] = useState(false);
  const [text, setText] = useState('');
  const [images, setImages] = useState([]); // pasted pictures: { id, url (preview), path (saved by main) }
  const [imgError, setImgError] = useState('');
  const [pickedRules, setPickedRules] = useState([]); // rules attached to the next prompt: 'scope:name'
  const [rulesMenu, setRulesMenu] = useState(false);
  const [tempSkills, setTempSkills] = useState([]); // one-task skills: { name, description, body }, sent as a "[Temporary skills]" block
  const [skillForm, setSkillForm] = useState(null); // { name, description, body } while the temp-skill form is open
  const [trust, setTrust] = useState({});
  const [votes, setVotes] = useState({}); // messageId -> 'up' | 'down' (this run only)
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const [pickedFiles, setPickedFiles] = useState([]); // project files attached with "@" (paths only)
  const [projFiles, setProjFiles] = useState([]);     // workspace file list for the picker
  const [mention, setMention] = useState(null);       // { start, query } while typing "@..."
  const [mentionSel, setMentionSel] = useState(0);
  const [maxCostUsd, setMaxCostUsd] = useState('');    // mandatory on API-key providers (see budgetRequired below)
  const budgetRequired = API_KEY_PROVIDER_IDS.includes(providerState?.active);
  const [goalOn, setGoalOn] = useGoalToggle();
  const goalAvailable = !!goalState.api;
  const goalStarting = goalAvailable && goalOn;
  const lockedGoal = isFeatureLocked(license, 'goal');
  const [goalBudget, setGoalBudget] = useState('');
  const [goalErr, setGoalErr] = useState(null);
  const [startingChat, setStartingChat] = useState(null);
  const chatRef = useRef(null);
  chatRef.current = session?.id;
  const costField = goalStarting ? goalBudget : maxCostUsd;
  const budgetShown = goalStarting || budgetRequired;
  const budgetValid = (!budgetRequired && costField === '') || (Number.isFinite(Number(costField)) && Number(costField) > 0);

  useEffect(() => {
    window.damon?.trust?.get().then((t) => t && setTrust(t)).catch(() => {});
  }, []);

  // Workspace files for the "@" picker: loaded when the chat changes (and refreshed when "@" is typed).
  const loadFiles = useCallback(() => {
    if (!session?.projectPath) { setProjFiles([]); return; }
    window.damon?.fs?.files?.(session.projectPath).then((r) => setProjFiles(r?.ok ? r.files : [])).catch(() => setProjFiles([]));
  }, [session?.projectPath]);
  useEffect(() => { setPickedFiles([]); setMention(null); loadFiles(); }, [session?.id, loadFiles]);
  const mentionList = mention ? fuzzyFilter(mention.query, projFiles.filter((f) => !pickedFiles.includes(f)), 8) : [];
  const detectMention = (value, caret) => {
    const m = /(^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
    if (!m) { setMention(null); return; }
    if (!mention) loadFiles();
    setMention({ start: caret - m[2].length - 1, query: m[2] });
    setMentionSel(0);
  };
  const pickFile = (rel) => {
    if (!mention) return;
    const el = inputRef.current;
    const end = mention.start + 1 + mention.query.length;
    setText((t) => (t.slice(0, mention.start) + t.slice(end)).replace(/^ /, ''));
    setPickedFiles((p) => (p.includes(rel) ? p : [...p, rel]));
    setMention(null);
    el?.focus();
  };

  const vote = async (m, v) => {
    if (votes[m.id]) return;
    setVotes((p) => ({ ...p, [m.id]: v }));
    const r = await window.damon?.trust?.vote([...new Set(m.trail)], v);
    if (r?.ok) setTrust(r.trust);
    else setVotes((p) => { const n = { ...p }; delete n[m.id]; return n; });
  };
  // Mobile: the chat is a full-width screen (never the 60px rail, never resizable).
  const collapsed = !mobile && prefs.collapsed;
  const { width } = prefs;
  const rtl = text ? detectRTL(text) : true; // empty: RTL so the Persian placeholder sits right

  useEffect(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
  }, [prefs]);

  // Stick to the bottom as messages / status change.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages, busy, collapsed, session?.id]);

  // Auto-grow textarea.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text, collapsed, width]);

  const setCollapsed = (v) => setPrefs((p) => ({ ...p, collapsed: v }));
  const isWide = width >= (DEFAULT_W + WIDE_W) / 2;
  const toggleSize = () => setPrefs((p) => ({ ...p, collapsed: false, width: isWide ? DEFAULT_W : WIDE_W }));

  const startDrag = useCallback((e) => {
    e.preventDefault();
    setDragging(true);
    const left = e.currentTarget.parentElement.getBoundingClientRect().left;
    const move = (ev) => setPrefs((p) => ({ ...p, width: Math.min(MAX_W, Math.max(MIN_W, ev.clientX - left)) }));
    const up = () => {
      setDragging(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);

  // Pasted / dropped pictures are saved by the main process; the agents get the file paths and open them with Read.
  const addImageFiles = async (files) => {
    if (!session) return;
    setImgError('');
    for (const file of files) {
      if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) { setImgError('Only PNG, JPEG, GIF and WebP images are supported.'); continue; }
      if (file.size > 10 * 1024 * 1024) { setImgError('Image is larger than 10 MB.'); continue; }
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const url = URL.createObjectURL(file);
      setImages((p) => [...p, { id, url, path: null }]);
      try {
        const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
        const r = await window.damon?.saveImage?.(session.id, file.type, String(dataUrl).split(',')[1]);
        if (!r?.ok) throw new Error(r?.error || 'Could not save the image.');
        setImages((p) => p.map((x) => (x.id === id ? { ...x, path: r.path } : x)));
      } catch (err) {
        setImages((p) => p.filter((x) => x.id !== id));
        URL.revokeObjectURL(url);
        setImgError(err.message || 'Could not add the image.');
      }
    }
  };
  const onPaste = (e) => {
    const files = [...(e.clipboardData?.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return; // plain text paste: default behaviour
    e.preventDefault();
    addImageFiles(files);
  };
  const onDrop = (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addImageFiles(files);
  };
  const removeImage = (id) => setImages((p) => { const x = p.find((i) => i.id === id); if (x) URL.revokeObjectURL(x.url); return p.filter((i) => i.id !== id); });
  // Rules attached to this prompt (only ones that still exist); sent as an "[Attached rules]" block the main process resolves.
  const allRules = [...rules.global, ...rules.project];
  const attached = allRules.filter((r) => pickedRules.includes(r.scope + ':' + r.name));
  const toggleRule = (r) => setPickedRules((p) => { const k = r.scope + ':' + r.name; return p.includes(k) ? p.filter((x) => x !== k) : [...p, k]; });
  const uploading = images.some((i) => !i.path);
  const hasInput = !!text.trim() || images.some((i) => i.path) || pickedFiles.length > 0;
  // Prompt text = what the user typed + the saved picture paths.
  const compose = (forGoal = false) => {
    const paths = images.filter((i) => i.path).map((i) => i.path);
    const t = text.trim() || (paths.length ? 'Please look at the attached image(s).' : pickedFiles.length ? 'Please look at the attached file(s).' : '');
    const nl = String.fromCharCode(10);
    const list = paths.map((p) => '- ' + p).join(nl);
    let out = paths.length ? t + nl + nl + '[Attached images]' + nl + list : t;
    if (attached.length && !forGoal) out += nl + nl + '[Attached rules]' + nl + attached.map((r) => '- [' + r.scope + '] ' + r.name).join(nl);
    // Temporary skills: one JSON object per line; the main process strips the block and deletes the skills when the task ends.
    if (tempSkills.length && !forGoal) out += nl + nl + '[Temporary skills]' + nl + tempSkills.map((s) => JSON.stringify(s)).join(nl);
    // Project files picked with "@": only the relative paths are sent; the agent reads them if it needs to.
    if (pickedFiles.length) out += nl + nl + '[Attached files]' + nl + pickedFiles.map((f) => '- ' + f).join(nl);
    return out;
  };
  const goalLength = goalStarting ? compose(true).length : 0;
  const goalBlocked = !goalStarting ? '' : lockedGoal ? 'Goal is locked by your plan.'
    : !goalState.loaded ? 'Loading the Goal for this chat…'
    : goalState.active ? 'This chat already has an active Goal. Select Chat to send a message.'
    : startingChat === session?.id ? 'Starting Goal…'
    : attached.length || tempSkills.length ? 'Switch to Chat or remove the selected rules and temporary skills.'
    : goalLength > GOAL_INPUT_MAX ? `Goal input is over the ${GOAL_INPUT_MAX}-character limit.` : '';
  const goalBar = (rail) => <GoalStatusBar key={`${session?.id}:${goalState.goal?.id}`} state={goalState} collapsed={rail} locked={lockedGoal} agentQuestion={agentGoalQuestion} />;
  const clearInput = () => { setPickedFiles([]); setMention(null); setPickedRules([]); setRulesMenu(false); setTempSkills([]); setSkillForm(null); setText(''); images.forEach((i) => URL.revokeObjectURL(i.url)); setImages([]); setImgError(''); };

  const submit = () => {
    if (!hasInput || uploading || !session || !budgetValid || goalBlocked) return;
    if (goalStarting) { startGoal(); return; }
    const t = compose();
    if (full) onQueue(t); // every task slot is taken: run it as soon as one finishes
    else onSend(t, undefined, budgetRequired ? Number(maxCostUsd) : undefined);
    clearInput();
  };
  // The prompt of the main box becomes the goal text; aminDamon then builds a team and works until done (see GoalControls).
  const startGoal = async () => {
    const sid = session.id;
    const t = compose(true);
    setStartingChat(sid);
    setGoalErr(null);
    try {
      const r = await goalState.api.start({ sessionId: sid, text: t, budgetUsd: goalBudget === '' ? null : Number(goalBudget) });
      if (!r?.ok) { setGoalErr({ sid, text: r?.error || 'Could not start the Goal.' }); return; }
      goalState.accept(r);
      if (chatRef.current === sid) {
        setGoalBudget('');
        clearInput();
      }
    } catch (e) { setGoalErr({ sid, text: e.message }); }
    finally { setStartingChat((prev) => prev === sid ? null : prev); }
  };
  const injectNow = () => {
    if (!hasInput || uploading || !busy || !session) return;
    onInject(compose()); // add to the running task
    clearInput();
  };

  const onKeyDown = (e) => {
    if (mention && mentionList.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionSel((i) => (i + 1) % mentionList.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMentionSel((i) => (i - 1 + mentionList.length) % mentionList.length); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) { e.preventDefault(); pickFile(mentionList[Math.min(mentionSel, mentionList.length - 1)]); return; }
    }
    if (mention && e.key === 'Escape') { e.preventDefault(); setMention(null); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const color = meterColor(contextUsage);
  const contextLabel = (models?.provider || providerState?.active) === 'codex'
    ? `${Math.round(contextUsage)}%`
    : fmtTokens(contextUsage);

  /* ---------- collapsed rail ---------- */
  if (collapsed) {
    return (
      <aside
        className="shrink-0 flex flex-col items-center gap-1.5 bg-bg border-r border-white/[0.06] pt-9 pb-3 noise relative z-[3] animate-[fadeIn_0.2s_ease]"
        style={{ width: RAIL_W }}
      >
        <div className="relative z-[2] mb-2 transition-transform duration-300 hover:rotate-[8deg]"><HexLogo size={32} /></div>
        <div className="relative z-[2] flex flex-col items-center gap-1.5">
          <IconBtn onClick={() => setCollapsed(false)} title="Open chat"><PanelLeftOpen size={17} /></IconBtn>
          {goalBar(true)}
          <div className="relative">
            <IconBtn onClick={() => setCollapsed(false)} title="Chat"><MessageSquare size={17} /></IconBtn>
            {busy && <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-accent animate-pulse" />}
          </div>
          <div className="relative">
            <IconBtn onClick={onToggleProjects} title="Projects" active={projectsOpen}><FolderOpen size={17} /></IconBtn>
            {inviteCount > 0 && <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-accent animate-pulse" />}
          </div>
        </div>
        <div className="flex-1" />
        <div className="relative z-[2] flex flex-col items-center gap-1.5">
          <div className="w-1.5 h-14 rounded-full bg-white/[0.08] overflow-hidden flex items-end" title={`Context ${contextLabel}`}>
            <div className="w-full rounded-full transition-[height] duration-500 ease-out" style={{ height: `${Math.min(100, contextUsage)}%`, background: color }} />
          </div>
          <IconBtn onClick={onFiles} title="Files" disabled={!session} active={filesActive}><FolderTree size={16} /></IconBtn>
          <IconBtn onClick={onResources} title="Resources" disabled={!session} active={resourcesActive}><Activity size={16} /></IconBtn>
          <IconBtn onClick={onClaudeMd} title="CLAUDE.md" disabled={!session} active={claudeMdActive}><FileText size={16} /></IconBtn>
          <IconBtn onClick={onSeo} title="SEO Specialist" disabled={!session} active={seoActive}><Search size={16} /></IconBtn>
          <IconBtn onClick={onSettings} title="Settings"><Settings size={16} /></IconBtn>
        </div>
      </aside>
    );
  }

  /* ---------- expanded chat ---------- */
  return (
    <aside
      className={`${mobile ? 'flex-1 min-w-0 pt-2' : 'shrink-0 pt-9 border-r border-white/[0.06]'} ${mobileHidden ? 'hidden' : 'flex'} flex-col bg-bg noise relative z-[3]`}
      style={mobile ? undefined : { width, maxWidth: '100vw', transition: dragging ? 'none' : 'width 0.2s ease' }}
    >
      {/* header */}
      <div className="px-3 pb-3 flex items-center gap-2 relative z-[2]">
        <div className="transition-transform duration-300 hover:rotate-[8deg]"><HexLogo size={30} /></div>
        <div className="leading-none min-w-0 flex-1">
          <div className="text-[17px] font-extrabold tracking-[0.08em] text-text">DAMONIX</div>
        </div>
        <div className="flex items-center gap-0.5 rounded-lg bg-white/[0.03] border border-white/[0.06] p-0.5">
          <div className="relative">
            <IconBtn onClick={onToggleProjects} title="Project list" active={projectsOpen}><FolderOpen size={16} /></IconBtn>
            {inviteCount > 0 && <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-accent animate-pulse" />}
          </div>
          <span className="contents max-md:hidden">
            <IconBtn onClick={toggleSize} title={isWide ? 'Shrink' : 'Enlarge'}>{isWide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</IconBtn>
            <div className="w-px h-5 bg-white/[0.08] mx-0.5" />
            <IconBtn onClick={() => setCollapsed(true)} title="Close sidebar"><PanelLeftClose size={16} /></IconBtn>
          </span>
        </div>
      </div>

      {/* current project */}
      <div className="mx-3 mb-2 px-3 py-2 rounded-lg bg-white/[0.03] border border-white/[0.06] flex items-center gap-2 relative z-[2] transition-colors duration-150 hover:border-accent/25 hover:bg-white/[0.045]">
        <FolderOpen size={14} className="text-accent shrink-0" />
        <div className="min-w-0 flex-1" dir="ltr" title={session?.projectPath}>
          <div className="text-[13px] text-text truncate">{session ? folderName(session.projectPath) : 'No project selected'}{session && chatName ? <span className="text-accent"> · {chatName}</span> : null}</div>
          {session && <div className="font-mono text-[10px] text-text-dim truncate">{session.projectPath}</div>}
        </div>
        <div className="flex items-center gap-0.5 shrink-0 rounded-md bg-black/15 p-0.5">
          <CompressButton onCompress={onCompressContext} disabled={!session || !onCompressContext} />
          <ClearButton onClear={onClearContext} />
        </div>
      </div>

      <ChangedFilesPanel changes={fileChanges} onOpenFile={onOpenFile} onClear={onClearFileChanges} />
      <CommandsPanel commands={commandRuns} onClear={onClearCommandRuns} onCancel={onCancelCommand} />
      {goalBar(false)}
      <SchedulePanel sessionId={session?.id} />
      <SkillsPanel session={session} />

      {/* messages */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-3 relative z-[2]">
        {messages.length === 0 && !busy && (
          <div className="h-full flex flex-col items-center justify-center text-center gap-2 text-text-dim px-6 animate-[fadeIn_0.3s_ease]">
            <Sparkles size={26} className="text-accent/70 animate-pulse" />
            <div className="text-[14px] text-text-dim">Give aminDamon a task</div>
            <div className="text-[12px]">Type your prompt below; replies and the hand-off trail between agents appear here.</div>
          </div>
        )}
        <AnimatePresence initial={false}>
          {messages.map((m) => (
            <motion.div key={m.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
              <Message m={m} trust={trust} vote={votes[m.id]} onVote={vote} />
              {m.taskId && summaryInstallCards[m.taskId]}
            </motion.div>
          ))}
        </AnimatePresence>
        {Object.entries(summaryInstallCards).filter(([taskId]) => !messages.some((m) => m.taskId === taskId)).map(([, card]) => card)}
        {busy && (
          <TaskStatusBar tasks={taskRows} focusId={focusTaskId} onFocus={onFocusTask} onPause={onTaskPause} onResume={onTaskResume} onCancel={onTaskCancel} onReport={onReport} />
        )}
        {busy && (
          <div className="-mx-3 pt-1 sticky bottom-0 bg-gradient-to-t from-bg via-bg/95 to-transparent">
            <TeamControls
          statuses={busy ? statuses : {}}
          messages={statusMessages}
          agentModels={models?.agents}
          pausedAgents={pausedAgents}
          taskPaused={taskPaused}
          cancelling={cancelling}
          onPause={onAgentPause}
          onResume={onAgentResume}
          onCancel={onAgentCancel}
        />
          </div>
        )}
      </div>

      {/* inline agent requests (why questions, idea picks) */}
      {inlineRequest && <div className="mx-3 mb-2 relative z-[2] max-h-[60%] flex flex-col min-h-0">{inlineRequest}</div>}

      {/* queued prompts */}
      {queued.length > 0 && (
        <div className="mx-3 mb-2 rounded-lg bg-white/[0.03] border border-white/[0.06] py-1 relative z-[2] max-h-28 overflow-y-auto">
          {queued.map((q, i) => (
            <div key={i} className="flex items-center gap-2 px-2.5 py-0.5 text-[11px] text-text-dim animate-[fadeIn_0.15s_ease]">
              <ListPlus size={12} className="shrink-0 text-accent" />
              <span className="flex-1 min-w-0 truncate" dir="auto" title={q}>{q}</span>
              <button onClick={() => onUnqueue(i)} title="Remove from queue" className="shrink-0 text-text-mute hover:text-error transition-colors duration-150"><X size={12} /></button>
            </div>
          ))}
        </div>
      )}

      {/* composer */}
      <div className="p-3 border-t relative z-[2]" style={{ borderColor: 'rgba(245,158,11,0.2)', boxShadow: '0 -1px 24px rgba(245,158,11,0.06)' }}>
        <div className="relative rounded-xl border bg-white/[0.03] focus-within:border-accent/60 focus-within:shadow-[0_0_0_3px_rgba(245,158,11,0.08)] transition-all duration-200" style={{ borderColor: 'rgba(255,255,255,0.1)' }}>
          <AnimatePresence>
            {mention && (
              <motion.div
                dir="ltr"
                initial={{ opacity: 0, y: 6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.98 }}
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                className="absolute bottom-full left-0 right-0 mb-1 z-20 rounded-lg border border-line bg-bg shadow-xl max-h-56 overflow-y-auto py-1 origin-bottom"
              >
                {mentionList.length === 0 && <div className="px-3 py-1.5 text-[12px] text-text-dim">No matching workspace file</div>}
                {mentionList.map((f, i) => {
                  const k = f.lastIndexOf('/');
                  return (
                    <button key={f} onMouseDown={(e) => { e.preventDefault(); pickFile(f); }} onMouseEnter={() => setMentionSel(i)} title={f}
                      className={`w-full flex items-center gap-2 px-3 py-1 text-left text-[12px] transition-colors duration-100 ${i === mentionSel ? 'bg-accent/15 text-text' : 'text-text-dim'}`}>
                      <FileText size={12} className="shrink-0 text-accent" />
                      <span className="truncate"><span className="text-text">{f.slice(k + 1)}</span>{k > 0 && <span className="text-text-dim"> {f.slice(0, k)}</span>}</span>
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>
          <textarea
            ref={inputRef}
            rows={1}
            dir={rtl ? 'rtl' : 'ltr'}
            value={text}
            disabled={!session || startingChat === session?.id}
            onChange={(e) => { setText(e.target.value); detectMention(e.target.value, e.target.selectionStart); }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onDrop={onDrop}
            placeholder={goalStarting ? 'Describe the Goal for the team…' : full ? 'All task slots are busy... Enter = queue until one finishes, ⚡ = add to a running task' : busy ? 'Working... Enter = start another task in parallel, ⚡ = add to the running task' : 'Give aminDamon a task...'}
            className="w-full resize-none bg-transparent outline-none text-[14px] text-text placeholder:text-text-mute px-3 pt-2.5 pb-1 max-h-40 transition-[height] duration-150"
          />
          {(images.length > 0 || imgError) && (
            <div className="px-3 pb-1.5 flex flex-wrap items-center gap-2">
              {images.map((im) => (
                <div key={im.id} className="relative group w-14 h-14 rounded-lg overflow-hidden border border-border bg-black/30 animate-[fadeIn_0.15s_ease] transition-transform duration-150 hover:scale-105">
                  <img src={im.url} alt="attached" className={`w-full h-full object-cover ${im.path ? '' : 'opacity-40'}`} />
                  {!im.path && <Loader2 size={14} className="absolute inset-0 m-auto animate-spin text-accent" />}
                  <button onClick={() => removeImage(im.id)} title="Remove image" className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-text flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150"><X size={10} /></button>
                </div>
              ))}
              {imgError && <span className="text-[11px] text-error">{imgError}</span>}
            </div>
          )}
          {pickedFiles.length > 0 && (
            <div dir="ltr" className="px-3 pb-1.5 flex flex-wrap items-center gap-1.5">
              {pickedFiles.map((f) => (
                <span key={f} className="flex items-center gap-1 max-w-full rounded-full border border-accent/35 px-2 py-0.5 text-[11px] text-accent animate-[fadeIn_0.15s_ease]" title={f}>
                  <FileText size={10} /><span className="truncate">{f}</span>
                  <button onClick={() => setPickedFiles((p) => p.filter((x) => x !== f))} title="Remove" className="opacity-70 hover:opacity-100"><X size={10} /></button>
                </span>
              ))}
            </div>
          )}
          {tempSkills.length > 0 && (
            <div className="px-3 pb-1.5 flex flex-wrap items-center gap-1.5">
              {tempSkills.map((s) => (
                <span key={s.name} dir="auto" className="flex items-center gap-1 max-w-full rounded-full border border-accent/40 px-2 py-0.5 text-[11px] text-accent animate-[fadeIn_0.15s_ease]" title="Temporary skill: used for this task only">
                  <Wand2 size={10} /><span className="truncate">{s.name}</span>
                  <button onClick={() => setTempSkills((p) => p.filter((x) => x.name !== s.name))} title="Remove" className="opacity-70 hover:opacity-100"><X size={10} /></button>
                </span>
              ))}
            </div>
          )}
          {skillForm && (
            <div className="mx-3 mb-1.5 space-y-1.5 rounded-lg border border-accent/30 p-2">
              <div className="text-[10px] uppercase tracking-wider text-accent">Temporary skill — this task only</div>
              <input dir="ltr" value={skillForm.name} maxLength={64} onChange={(e) => setSkillForm((f) => ({ ...f, name: e.target.value }))} placeholder="skill-name" className="w-full rounded-md bg-bg border border-border px-2 py-1 text-[12px] text-text outline-none" />
              <input dir="auto" value={skillForm.description} maxLength={300} onChange={(e) => setSkillForm((f) => ({ ...f, description: e.target.value }))} placeholder="When should it be used? (optional)" className="w-full rounded-md bg-bg border border-border px-2 py-1 text-[12px] text-text outline-none" />
              <textarea dir="auto" value={skillForm.body} maxLength={20000} rows={4} onChange={(e) => setSkillForm((f) => ({ ...f, body: e.target.value }))} placeholder="Instructions…" className="w-full rounded-md bg-bg border border-border px-2 py-1 text-[12px] text-text outline-none resize-y" />
              <div className="flex justify-end gap-1.5">
                <button onClick={() => setSkillForm(null)} className="px-2 py-1 text-[11px] text-text-dim hover:text-text">Cancel</button>
                <button
                  disabled={!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(skillForm.name.trim()) || !skillForm.body.trim() || tempSkills.length >= 5 || tempSkills.some((s) => s.name.toLowerCase() === skillForm.name.trim().toLowerCase())}
                  onClick={() => { setTempSkills((p) => [...p, { name: skillForm.name.trim(), description: skillForm.description.trim(), body: skillForm.body.trim() }]); setSkillForm(null); }}
                  className="px-2.5 py-1 rounded-md text-[11px] bg-accent/20 text-accent disabled:opacity-40"
                >Add</button>
              </div>
            </div>
          )}
          {attached.length > 0 && (
            <div className="px-3 pb-1.5 flex flex-wrap items-center gap-1.5">
              {attached.map((r) => (
                <span key={r.scope + r.id} dir="auto" className="flex items-center gap-1 max-w-full rounded-full border px-2 py-0.5 text-[11px] animate-[fadeIn_0.15s_ease]" style={{ color: r.scope === 'global' ? '#f59e0b' : '#fbbf24', borderColor: r.scope === 'global' ? 'rgba(245,158,11,.35)' : 'rgba(251,191,36,.35)' }} title={r.scope === 'global' ? 'Company rule' : 'Project rule'}>
                  <ScrollText size={10} /><span className="truncate">{r.name}</span>
                  <button onClick={() => toggleRule(r)} title="Detach" className="opacity-70 hover:opacity-100"><X size={10} /></button>
                </span>
              ))}
            </div>
          )}
          {goalAvailable && <div className="flex items-center justify-between gap-2 px-2.5 pb-1.5 text-[11px]">
            <div role="group" aria-label="Send mode" className="inline-flex rounded-md border border-white/10">
              <button type="button" aria-pressed={!goalOn} className={`rounded-l-md px-3 py-1 max-md:min-h-11 ${!goalOn ? 'bg-accent/20 text-accent' : 'text-text-dim'}`} onClick={() => setGoalOn(false)}>Chat</button>
              <button type="button" data-testid="goal-toggle" aria-pressed={goalOn} className={`inline-flex items-center gap-1 rounded-r-md px-3 py-1 max-md:min-h-11 ${goalOn ? 'bg-accent/20 text-accent' : 'text-text-dim'}`} onClick={() => setGoalOn(true)}>
                <Target size={12} />Goal{lockedGoal && <FeatureLockBadge title="Goal is locked by your plan" />}
              </button>
            </div>
            {goalStarting && <span className={goalLength > GOAL_INPUT_MAX ? 'text-error' : 'text-text-dim'} dir="ltr">{goalLength} / {GOAL_INPUT_MAX}</span>}
          </div>}
          <div className="flex items-center gap-2 px-2.5 pb-2">
            {/* tools cluster: rules, goal mode, temp skill */}
            <div className="flex items-center gap-0.5 shrink-0 rounded-lg bg-black/15 p-0.5">
              <div className="relative shrink-0">
                <button
                  onClick={() => setRulesMenu((v) => !v)}
                  disabled={!session}
                  title="Attach rules to this task"
                  className={`w-9 h-9 max-md:w-11 max-md:h-11rounded-lg flex items-center justify-center transition-colors disabled:opacity-40 ${attached.length ? 'text-accent bg-accent/15' : 'text-text-dim hover:text-text hover:bg-white/[0.07]'}`}
                >
                  <Paperclip size={16} />
                  {attached.length > 0 && <span className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-accent text-[9px] font-semibold text-black flex items-center justify-center">{attached.length}</span>}
                </button>
                <AnimatePresence>
                  {rulesMenu && (
                    <>
                      <div className="fixed inset-0 z-[20]" onClick={() => setRulesMenu(false)} />
                      <motion.div
                        initial={{ opacity: 0, y: 8, scale: 0.97 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.97 }}
                        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                        className="absolute bottom-11 left-0 z-[21] w-[280px] max-h-72 overflow-y-auto rounded-xl border border-line bg-surface shadow-2xl p-2 origin-bottom-left"
                      >
                        {allRules.length === 0 && <div className="px-2 py-2 text-[12px] text-text-mute">No rules yet. Create some in Rules.</div>}
                        {[['global', 'Company rules', rules.global], ['project', 'Project rules', rules.project]].map(([scope, label, list]) => list.length > 0 && (
                          <div key={scope} className="mb-1">
                            <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-text-dim">{label}</div>
                            {list.map((r) => {
                              const on = pickedRules.includes(r.scope + ':' + r.name);
                              return (
                                <button key={r.id} onClick={() => toggleRule(r)} dir="auto" className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-[12.5px] text-text hover:bg-white/[0.06]">
                                  <span className={`w-4 h-4 shrink-0 rounded border flex items-center justify-center ${on ? 'bg-accent border-accent text-black' : 'border-border'}`}>{on && <Check size={11} strokeWidth={3} />}</span>
                                  <span className="truncate">{r.name}</span>
                                </button>
                              );
                            })}
                          </div>
                        ))}
                        <button onClick={() => { setRulesMenu(false); onOpenRules && onOpenRules(); }} className="w-full mt-1 flex items-center gap-2 px-2 py-1.5 rounded-md text-[12px] text-accent hover:bg-white/[0.06] border-t border-white/[0.07]"><ScrollText size={13} />Manage rules…</button>
                      </motion.div>
                    </>
                  )}
                </AnimatePresence>
              </div>
              <button
                onClick={() => setSkillForm((f) => (f ? null : { name: '', description: '', body: '' }))}
                disabled={!session}
                title="Add a temporary skill for this task only"
                className={`w-9 h-9 max-md:w-11 max-md:h-11shrink-0 rounded-lg flex items-center justify-center transition-all duration-150 hover:scale-[1.07] active:scale-95 disabled:opacity-40 ${tempSkills.length ? 'text-accent bg-accent/15' : 'text-text-dim hover:text-text hover:bg-white/[0.07]'}`}
              >
                <Wand2 size={16} />
              </button>
            </div>
            <div className="w-px h-7 bg-white/[0.08] shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[9px] uppercase tracking-wider text-text-dim">Context</span>
                <span className="text-[10px] px-1.5 py-px rounded-full border font-mono" style={{ color, borderColor: `${color}55` }}>{contextLabel}</span>
              </div>
              <ContextMeter value={contextUsage} />
            </div>
            {/* action cluster: inject (if busy) + send */}
            <div className="flex items-center gap-1.5 shrink-0">
              {busy && !goalStarting && (
                <button
                  onClick={injectNow}
                  disabled={!hasInput || uploading || !session}
                  title="Add this instruction to the task that is running right now"
                  className="w-9 h-9 max-md:w-11 max-md:h-11shrink-0 rounded-lg flex items-center justify-center text-warning bg-warning/15 hover:bg-warning/25 disabled:opacity-40 transition-colors"
                >
                  <Zap size={16} />
                </button>
              )}
              <button
                onClick={submit}
                disabled={!hasInput || uploading || !session || !budgetValid || !!goalBlocked}
                title={goalBlocked || (!budgetValid ? (goalStarting ? 'Set a max budget for this goal first' : 'Set a maximum cost for this task first') : goalStarting ? 'Start goal (Enter)' : full ? 'Queue — runs when a task slot frees up (Enter)' : busy ? 'Start another task in parallel (Enter)' : 'Send (Enter) — new line: Shift+Enter')}
                className="w-9 h-9 max-md:w-11 max-md:h-11shrink-0 rounded-lg flex items-center justify-center text-black disabled:opacity-40 transition-all duration-150 hover:scale-105 hover:!bg-accent-dim active:scale-95"
                style={{ background: 'var(--accent)', color: '#000', boxShadow: '0 0 20px var(--accent-glow)' }}
              >
                <Send size={16} />
              </button>
            </div>
          </div>
          {budgetShown && (
            <div className="flex items-center gap-2 px-2.5 pb-2 -mt-1.5">
              <DollarSign size={13} className={`shrink-0 ${goalStarting ? 'text-accent' : 'text-warning'}`} />
              <span className={`text-[11px] shrink-0 ${goalStarting ? 'text-accent' : 'text-warning/90'}`}>{goalStarting ? 'Max budget' : 'Max cost for this task'}</span>
              <div className="relative flex-1 max-w-[120px]">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[12px] text-text-mute">$</span>
                <input
                  dir="ltr"
                  type="number"
                  min="0"
                  step="0.01"
                  value={costField}
                  onChange={(e) => (goalStarting ? setGoalBudget(e.target.value) : setMaxCostUsd(e.target.value))}
                  data-testid={goalStarting ? 'goal-budget' : undefined}
                  placeholder={budgetRequired ? 'required' : 'optional'}
                  className={`w-full rounded-lg border bg-bg pl-5 pr-2 py-1 text-[12px] text-text outline-none ${budgetValid ? 'border-border focus:border-accent' : 'border-warning/50'}`}
                />
              </div>
              <span className="text-[10px] text-text-mute flex-1 min-w-0 truncate">{goalStarting ? 'The goal pauses once spend reaches this cap; you can raise it later.' : 'The task stops once spend reaches this cap (tries to finish within it first).'}</span>
            </div>
          )}
          {goalBlocked && goalStarting && <p className="px-2.5 pb-2 text-[11px] text-warning">{goalBlocked}</p>}
          {goalStarting && goalErr?.sid === session?.id && <p role="alert" className="px-2.5 pb-2 text-[11px] text-error">{goalErr.text}</p>}
        </div>
        <div className="mt-3 px-1 space-y-2">
          {session && onPower && <PowerSelector value={session.power} onChange={(power) => onPower(session.id, power)} />}
          {models?.agents && (
            <details className="pt-2 border-t border-white/[0.06] text-[11px]" data-testid="agent-models-list">
              <summary className="cursor-pointer text-text-dim hover:text-accent select-none">Model per agent</summary>
              <div className="mt-1 space-y-0.5">
                {Object.entries(models.agents).map(([id, m]) => (
                  <div key={id} className="flex items-baseline justify-between gap-2">
                    <span className="truncate" style={{ color: agentMeta(id)?.color }}>{id}</span>
                    <span className="text-text-dim truncate" title={m.id || ''}>{m.label}{m.effortLabel ? ` · ${m.effortLabel}` : ''}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
            <div className="flex items-center gap-3 min-w-0">
              <ProviderChip state={providerState} onClick={onSettings} />
              <ModelChip models={models} sessionId={session?.id} onClick={onSettings} />
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              <MoreMenu session={session} items={[
                { label: 'Files', icon: FolderTree, onClick: onFiles, active: filesActive },
                { label: 'SEO Specialist', icon: Search, onClick: onSeo, active: seoActive },
                { label: 'CLAUDE.md', icon: FileText, onClick: onClaudeMd, active: claudeMdActive },
                { label: 'Resources', icon: Activity, onClick: onResources, active: resourcesActive },
              ]} />
              <button onClick={onSettings} className="flex items-center gap-1.5 text-[12px] text-text-dim hover:text-accent transition-colors px-2 py-1.5 max-md:min-h-11 max-md:px-3 rounded-md hover:bg-white/5">
                <Settings size={14} /> Settings
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* resize handle */}
      <div
        onPointerDown={startDrag}
        onDoubleClick={() => setPrefs((p) => ({ ...p, width: DEFAULT_W }))}
        title="Drag to resize (double-click: default)"
        className="max-md:hidden absolute top-0 right-0 sm:right-[-3px] bottom-0 w-[6px] cursor-col-resize z-[5] group"
      >
        <div className={`mx-auto h-full w-px transition-all duration-150 ${dragging ? 'bg-accent w-[2px]' : 'bg-transparent group-hover:bg-accent/60'}`} />
      </div>
    </aside>
  );
}
