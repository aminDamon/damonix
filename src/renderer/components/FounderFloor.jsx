import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Crown, Brain, Users, Building2, Sparkles, ShieldCheck, Check, X, Loader2, FolderOpen, ScrollText, Hand, History, GraduationCap, RefreshCw, Plug, CalendarClock, Pause, Play, Trash2, Zap } from 'lucide-react';

/* ──────────────────────────────────────────────────────────────────────────
   FounderFloor — the office of a Founder-mode project (founder-store.js).
   aminDamon on top (founder & CEO, with his learning stats), the departments he
   created below with the employees he hired, and a side rail with what he needs
   from the user and the company's timeline. Clicking anyone opens the employee
   card (AgentProfileModal), which has "Explain me".
   ────────────────────────────────────────────────────────────────────────── */

const STATUS_LABEL = { idle: 'Idle', thinking: 'Thinking', working: 'Working', error: 'Error' };

const CSS = `
.ff{background:radial-gradient(120% 90% at 50% 0%,var(--surface-2) 0%,var(--bg) 60%,var(--bg) 100%);overflow:auto}
.ff-wrap{min-height:100%;padding:56px 24px 28px;display:grid;gap:20px;grid-template-columns:minmax(0,1fr) 290px;align-items:start}
@media (max-width:1100px){.ff-wrap{grid-template-columns:minmax(0,1fr)}}
@media (max-width:767px){.ff-wrap{padding:112px 12px 24px;gap:14px}.ff-depts{grid-template-columns:minmax(0,1fr)}}
.ff-main{display:flex;flex-direction:column;gap:18px;min-width:0}
.ff-ceo{position:relative;overflow:hidden;border:1px solid rgba(245,158,11,.35);border-radius:18px;padding:16px 18px;background:linear-gradient(135deg,rgba(245,158,11,.09),var(--surface) 55%);cursor:pointer;outline:none;transition:box-shadow .2s,border-color .2s}
.ff-ceo:hover{border-color:rgba(245,158,11,.6)}
.ff-ceo:focus-visible{box-shadow:0 0 0 2px rgba(245,158,11,.55)}
.ff-ceo[data-s=working],.ff-ceo[data-s=thinking]{box-shadow:0 0 26px -8px #f59e0b}
.ff-ceo-av{width:52px;height:52px;border-radius:16px;display:grid;place-items:center;background:#f59e0b;color:#000;flex-shrink:0}
.ff-stat{display:flex;flex-direction:column;gap:1px;padding:6px 10px;border-radius:10px;background:var(--line);min-width:78px}
.ff-stat b{font-size:15px;color:var(--text);font-weight:650;line-height:1.1}
.ff-stat span{font-size:10px;color:var(--text-mute);letter-spacing:.04em}
.ff-meter{height:4px;border-radius:4px;background:var(--line);overflow:hidden}
.ff-meter i{display:block;height:100%;background:linear-gradient(90deg,#f59e0b,#fde68a);border-radius:4px;transition:width .6s}
.ff-depts{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}
.ff-dept{border:1px solid var(--line);border-radius:16px;padding:10px 10px 12px;background:var(--surface)}
.ff-dept-h{display:flex;align-items:center;gap:7px;font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:var(--text-dim);font-weight:600;margin:2px 4px 9px}
.ff-dept-h i{width:8px;height:8px;border-radius:3px;background:var(--c)}
.ff-cards{display:grid;gap:8px;grid-template-columns:repeat(auto-fill,minmax(112px,1fr))}
.ff-card{position:relative;overflow:hidden;border-radius:12px;padding:10px 8px 9px;text-align:center;cursor:pointer;border:1px solid var(--border);background:var(--surface-2);transition:border-color .2s,box-shadow .2s;outline:none}
.ff-card:hover{border-color:var(--text-mute)}
.ff-card:focus-visible{border-color:var(--c);box-shadow:0 0 0 2px color-mix(in srgb,var(--c) 55%,transparent)}
.ff-card[data-s=working],.ff-card[data-s=thinking]{border-color:var(--c);box-shadow:0 0 18px -6px var(--c)}
.ff-card[data-s=error]{border-color:var(--error)}
.ff-av{width:34px;height:34px;margin:0 auto 6px;border-radius:50%;display:grid;place-items:center;color:#000;background:var(--c);font-size:12px;font-weight:700;letter-spacing:.02em}
.ff-name{font-size:12px;font-weight:600;color:var(--text);line-height:1.15;word-break:break-word}
.ff-title{font-size:10px;color:var(--text-dim);margin-top:2px;line-height:1.25}
.ff-chip{display:inline-flex;align-items:center;gap:4px;margin-top:6px;padding:1px 7px;border-radius:999px;font-size:9px;color:var(--text-dim);background:var(--line)}
.ff-chip i{width:6px;height:6px;border-radius:50%;background:var(--text-mute)}
.ff-chip[data-s=working]{color:var(--success)}.ff-chip[data-s=working] i{background:var(--success)}
.ff-chip[data-s=thinking]{color:var(--accent)}.ff-chip[data-s=thinking] i{background:var(--accent)}
.ff-chip[data-s=error]{color:var(--error)}.ff-chip[data-s=error] i{background:var(--error)}
.ff-mini{display:flex;justify-content:center;gap:8px;margin-top:5px;font-size:9.5px;color:var(--text-mute)}
.ff-mini span{display:inline-flex;align-items:center;gap:2px}
.ff-badge{position:absolute;top:5px;right:5px;color:var(--c)}
.ff-msg{margin-top:5px;font-size:10px;color:var(--text-dim);max-height:2.6em;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.ff-shimmer{position:absolute;left:0;right:0;bottom:0;height:2px;overflow:hidden;opacity:0;transition:opacity .2s}
.ff-card[data-s=working] .ff-shimmer,.ff-card[data-s=thinking] .ff-shimmer,.ff-ceo[data-s=working] .ff-shimmer,.ff-ceo[data-s=thinking] .ff-shimmer{opacity:1}
.ff-shimmer::after{content:'';position:absolute;inset:0;width:45%;background:linear-gradient(90deg,transparent,var(--c,#f59e0b),transparent);animation:ff-shim 1.3s linear infinite}
.ff-rail{display:flex;flex-direction:column;gap:14px;position:sticky;top:12px}
.ff-panel{border:1px solid var(--line);border-radius:16px;background:var(--surface);padding:12px}
.ff-panel-h{display:flex;align-items:center;gap:6px;font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:var(--text-mute);margin-bottom:9px}
.ff-empty{border:1px dashed var(--border);border-radius:18px;padding:30px 20px;text-align:center;color:var(--text-dim);background:var(--surface)}
.ff-log{display:flex;flex-direction:column;gap:8px;max-height:340px;overflow:auto}
.ff-log-row{display:flex;gap:8px;font-size:11.5px;line-height:1.4;color:var(--text-dim)}
.ff-log-row time{flex-shrink:0;width:42px;color:var(--text-mute);font-size:10px;padding-top:1px}
@keyframes ff-shim{from{transform:translateX(-100%)}to{transform:translateX(230%)}}
@media (prefers-reduced-motion:reduce){.ff *{animation:none!important;transition:none!important}}
`;

const initials = (id) => {
  const parts = String(id || '?').split(/[-_]/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : String(id).slice(0, 2)).toUpperCase();
};

export function ago(ts, now = Date.now()) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function EmployeeCard({ e, color, status, message, reason, onOpen, variants }) {
  return (
    <motion.div variants={variants} layout="position">
      <div
        className="ff-card" data-s={status} role="button" tabIndex={0} style={{ '--c': color }}
        title={reason || e.role} aria-label={`${e.id}, ${e.title}, ${STATUS_LABEL[status] || status}`} aria-haspopup="dialog"
        data-testid={`founder-employee-${e.id}`}
        onClick={onOpen}
        onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onOpen(); } }}
      >
        {e.reviews && <span className="ff-badge" title="The company's reviewer: reviews every non-trivial change"><ShieldCheck size={13} /></span>}
        <div className="ff-av">{initials(e.id)}</div>
        <div className="ff-name" dir="ltr">{e.id}</div>
        <div className="ff-title" dir="auto">{e.title}</div>
        <span className="ff-chip" data-s={status}><i />{STATUS_LABEL[status] || status}</span>
        <div className="ff-mini">
          <span title="Lessons learned in this project"><Brain size={10} />{e.memory?.length || 0}</span>
          <span title="Tasks handled"><Check size={10} />{e.stats?.tasks || 0}</span>
          {e.skills?.length > 0 && <span title="Skills"><Sparkles size={10} />{e.skills.length}</span>}
          {e.mcp?.length > 0 && <span title="MCP servers"><Plug size={10} />{e.mcp.length}</span>}
        </div>
        <AnimatePresence initial={false}>
          {message && status !== 'idle' && (
            <motion.div key="m" className="ff-msg" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>{message}</motion.div>
          )}
        </AnimatePresence>
        <div className="ff-shimmer" />
      </div>
    </motion.div>
  );
}

function ActionRow({ a, onClose }) {
  const [busy, setBusy] = useState('');
  const act = async (status) => { setBusy(status); try { await onClose(a.id, status); } finally { setBusy(''); } };
  return (
    <div className="rounded-xl border border-accent/25 bg-accent/[0.05] p-2.5" data-testid="founder-action">
      <p dir="auto" className="text-[12px] leading-relaxed text-text">{a.text}</p>
      <div className="mt-2 flex items-center gap-1.5">
        {a.employee && <span className="mr-auto text-[10.5px] text-text-mute" dir="ltr">for {a.employee}</span>}
        <button onClick={() => act('done')} disabled={!!busy} className="ml-auto flex h-7 items-center gap-1 rounded-lg bg-success/15 px-2.5 text-[11.5px] text-success hover:bg-success/25 disabled:opacity-50">
          {busy === 'done' ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}Done
        </button>
        <button onClick={() => act('dismissed')} disabled={!!busy} title="I will not do this" className="flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-[11.5px] text-text-dim hover:text-text disabled:opacity-50">
          <X size={12} />Skip
        </button>
      </div>
    </div>
  );
}

const DAY_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const RUN_LABEL = { running: 'running', ok: 'done', error: 'failed', interrupted: 'interrupted', skipped: 'skipped (too late)' };
const RUN_TONE = { running: 'text-accent', ok: 'text-success', error: 'text-error', interrupted: 'text-error', skipped: 'text-text-mute' };

function fmtEvery(min = 0) {
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`;
  if (min % 60 === 0) return `${min / 60} h`;
  return min > 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}

export function autoTaskWhen(t) {
  const times = (t.times || []).join(', ');
  switch (t.cadence) {
    case 'once': return `Once · ${(t.dates || []).join(', ')} · ${times}`;
    case 'weekly': return `Weekly · ${(t.days || []).map((d) => DAY_LABEL[d]).join(', ')} · ${times}`;
    case 'monthly': return `Monthly · day ${(t.monthDays || []).map((d) => (d === -1 ? 'last' : d)).join(', ')} · ${times}`;
    case 'interval': return `Every ${fmtEvery(t.every)}${times ? ` from ${times}` : ''}${Array.isArray(t.between) ? ` · ${t.between[0]}–${t.between[1]}` : ''}`;
    default: return `Daily · ${times}`;
  }
}

/** The optional limits of a task, as short chips. */
export function autoTaskOptions(t) {
  const out = [];
  if (t.startDate) out.push(`from ${t.startDate}`);
  if (t.endDate) out.push(`until ${t.endDate}`);
  if (t.maxRuns) out.push(`${t.runCount || 0}/${t.maxRuns} runs`);
  if (t.skipIfLateMin) out.push(`skip if > ${t.skipIfLateMin} min late`);
  if (t.retries) out.push(`${t.retries} retr${t.retries === 1 ? 'y' : 'ies'}`);
  return out;
}

function fmtNext(ts, now = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (new Date(now).toDateString() === d.toDateString()) return time;
  if (Math.abs(ts - now) < 6 * 86400000) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' })} ${time}`;
}

const STATUS_TONE = { active: 'bg-success/15 text-success', proposed: 'bg-accent/15 text-accent', completed: 'bg-line text-text-dim', paused: 'bg-line text-text-mute' };

function AutoTaskRow({ t, onDecide }) {
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const act = async (decision) => { setBusy(decision); try { await onDecide(t.id, decision); } finally { setBusy(''); } };
  const runs = t.runs || [];
  const last = runs[0];
  const proposed = t.status === 'proposed';
  const running = last?.status === 'running';
  const due = (t.status === 'active' || t.manual) && t.nextRunAt && t.nextRunAt <= Date.now();
  const opts = autoTaskOptions(t);
  const btn = 'flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11.5px] disabled:opacity-50';
  const runLine = (r) => `${ago(r.at)} ago · ${r.kind === 'manual' ? 'manual' : r.slot}${r.attempt ? ` · retry ${r.attempt}` : ''}${r.delayedMin >= 5 && r.kind !== 'manual' ? ` · ${r.delayedMin} min late` : ''}`;
  return (
    <div className={`rounded-xl border p-2.5 ${proposed || t.proposal ? 'border-accent/30 bg-accent/[0.05]' : 'border-border bg-surface-2'}`} data-testid="founder-auto-task">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div dir="auto" className="text-[12.5px] font-medium text-text">{t.title}</div>
          <div className="mt-0.5 text-[10.5px] text-text-mute" dir="ltr">{autoTaskWhen(t)}</div>
          {opts.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1" dir="ltr">
              {opts.map((o) => <span key={o} className="rounded-md bg-line px-1.5 py-0.5 text-[9.5px] text-text-dim">{o}</span>)}
            </div>
          )}
        </div>
        <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] ${STATUS_TONE[t.status] || STATUS_TONE.paused}`}>
          {proposed ? 'needs approval' : t.status}
        </span>
      </div>
      {(t.status === 'active' || t.manual) && !running && (
        <div className="mt-1.5 text-[11px] text-text-dim">
          {due && t.waiting?.reason === 'offline' ? '📡 No internet: the run moves to the first moment it is back.'
            : due && t.waiting?.reason === 'busy' ? '⏳ Due: waiting for a free task slot.'
              : due ? 'Starting…'
                : t.nextRunAt ? `Next run: ${fmtNext(t.nextRunAt)}${t.retry && t.retry.at === t.nextRunAt ? ` (retry ${t.retry.attempt})` : ''}` : 'Nothing scheduled.'}
        </div>
      )}
      {running && <div className="mt-1.5 flex items-center gap-1 text-[11px] text-accent"><Loader2 size={11} className="animate-spin" />Running now…</div>}
      {t.status === 'completed' && <div className="mt-1.5 text-[11px] text-text-dim">✅ Completed{t.completedAt ? ` ${ago(t.completedAt)} ago` : ''} · {t.runCount || 0} run{t.runCount === 1 ? '' : 's'}</div>}
      {last && !running && (
        <div className="mt-1 text-[10.5px] text-text-mute" title={last.error || ''}>
          Last run {runLine(last)}: <span className={RUN_TONE[last.status] || ''}>{RUN_LABEL[last.status] || last.status}</span>
        </div>
      )}
      {t.reason && <p dir="auto" className="mt-1.5 text-[11px] leading-relaxed text-text-dim">{t.reason}</p>}
      {t.proposal && (
        <div className="mt-1.5 rounded-lg border border-accent/25 p-1.5 text-[11px] text-text-dim">
          <div className="text-accent">aminDamon proposes a change:</div>
          <div dir="auto">{t.proposal.title} — <span dir="ltr">{autoTaskWhen(t.proposal)}</span></div>
          {autoTaskOptions(t.proposal).length > 0 && <div dir="ltr" className="mt-0.5 text-[10.5px]">{autoTaskOptions(t.proposal).filter((o) => !o.includes('/')).join(' · ')}</div>}
          {t.proposal.reason && <div dir="auto" className="mt-0.5">{t.proposal.reason}</div>}
        </div>
      )}
      <div className="mt-1.5 flex gap-3">
        <button onClick={() => setOpen((v) => !v)} className="text-[10.5px] text-text-mute hover:text-text">{open ? 'Hide instructions' : 'Show instructions'}</button>
        {runs.length > 1 && <button onClick={() => setHistory((v) => !v)} className="text-[10.5px] text-text-mute hover:text-text">{history ? 'Hide history' : `History (${runs.length})`}</button>}
      </div>
      {open && <pre dir="auto" className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-line p-2 text-[11px] leading-relaxed text-text-dim">{(t.proposal || t).prompt}</pre>}
      {history && (
        <ul className="mt-1 max-h-40 overflow-auto rounded-lg bg-line p-1.5 text-[10.5px] text-text-mute" data-testid="founder-auto-task-history">
          {runs.map((r, i) => (
            <li key={`${r.at}-${i}`} className="flex gap-2 py-0.5" title={r.error || ''}>
              <span className="min-w-0 flex-1 truncate">{runLine(r)}</span>
              <span className={`shrink-0 ${RUN_TONE[r.status] || ''}`}>{RUN_LABEL[r.status] || r.status}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        {(proposed || t.proposal) && (
          <>
            <button onClick={() => act('approve')} disabled={!!busy} className={`${btn} bg-success/15 text-success hover:bg-success/25`}>
              {busy === 'approve' ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}Approve
            </button>
            <button onClick={() => act('reject')} disabled={!!busy} className={`${btn} border border-border text-text-dim hover:text-text`}><X size={12} />Reject</button>
          </>
        )}
        {!proposed && !running && !t.manual && (
          <button onClick={() => act('run_now')} disabled={!!busy} title="Start one extra run now (does not change the schedule)" className={`${btn} border border-border text-text-dim hover:text-text`}>
            {busy === 'run_now' ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}Run now
          </button>
        )}
        {t.manual && !running && <button onClick={() => act('cancel_run_now')} disabled={!!busy} className={`${btn} border border-border text-text-dim hover:text-text`}><X size={12} />Cancel run</button>}
        {t.status === 'active' && <button onClick={() => act('pause')} disabled={!!busy} className={`${btn} border border-border text-text-dim hover:text-text`}><Pause size={12} />Pause</button>}
        {t.status === 'paused' && <button onClick={() => act('resume')} disabled={!!busy} className={`${btn} border border-border text-text-dim hover:text-text`}><Play size={12} />Resume</button>}
        {!proposed && <button onClick={() => act('delete')} disabled={!!busy} title="Delete this auto task" className={`${btn} border border-border text-text-mute hover:text-error`}><Trash2 size={12} /></button>}
      </div>
    </div>
  );
}

export default function FounderFloor({ state, limits, api, projectPath, statuses = {}, statusMessages = {}, routeReasons = {}, onAgentOpen = () => {}, cabinetDocs = [], onCabinetOpen = () => {}, onRulesOpen = () => {}, rulesCount = 0 }) {
  const reduced = useReducedMotion();
  const [reflecting, setReflecting] = useState(false);
  const [note, setNote] = useState('');
  const employees = state?.employees || [];
  const departments = state?.departments || [];
  const director = state?.director || { memory: [], tasks: 0, reflections: 0 };
  const openActions = (state?.actions || []).filter((a) => a.status === 'open');
  const deptOf = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const groups = useMemo(() => {
    const out = departments.map((d) => ({ dept: d, members: employees.filter((e) => e.department === d.id) }));
    const orphans = employees.filter((e) => !deptOf.has(e.department));
    if (orphans.length) out.push({ dept: { id: '__none', name: 'General', color: '#a3a3a0' }, members: orphans });
    return out;
  }, [departments, employees, deptOf]);
  const totalLessons = director.memory.length + employees.reduce((n, e) => n + (e.memory?.length || 0), 0);
  const knowledge = Math.min(100, Math.round(((director.memory.length || 0) / (limits?.DIRECTOR_MEMORY || 60)) * 100));
  const openCount = cabinetDocs.reduce((n, d) => n + (d.items || []).filter((i) => !i.done).length, 0);
  const ceoStatus = statuses.aminDamon || 'idle';

  const container = { hidden: {}, show: { transition: { staggerChildren: reduced ? 0 : 0.04 } } };
  const item = reduced ? { hidden: { opacity: 1 }, show: { opacity: 1 } } : { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.25 } } };

  const reflect = async () => {
    if (!api?.founder || reflecting) return;
    setReflecting(true); setNote('');
    const r = await api.founder.reflect(projectPath).catch((err) => ({ ok: false, error: err.message }));
    setReflecting(false);
    setNote(r?.ok ? 'Memory consolidated.' : r?.error || 'Reflection failed.');
    setTimeout(() => setNote(''), 5000);
  };
  const closeAction = (id, status) => api?.founder?.action(projectPath, id, status);
  const autoTasks = state?.autoTasks || [];
  const autoPending = autoTasks.filter((t) => t.status === 'proposed' || t.proposal).length;
  const [autoErr, setAutoErr] = useState('');
  const decideAuto = async (id, decision) => {
    const r = await api?.founder?.autoTask?.(projectPath, id, decision).catch((err) => ({ ok: false, error: err.message }));
    setAutoErr(r && !r.ok ? r.error || 'Failed.' : '');
  };

  return (
    <div className="floor-root ff relative flex-1 min-h-0" data-testid="founder-floor">
      <style>{CSS}</style>
      <div className="ff-wrap">
        <div className="ff-main">
          {/* aminDamon — founder & CEO */}
          <div
            className="ff-ceo" data-s={ceoStatus} role="button" tabIndex={0} style={{ '--c': '#f59e0b' }} aria-haspopup="dialog"
            aria-label={`aminDamon, founder and CEO, ${STATUS_LABEL[ceoStatus] || ceoStatus}`} data-testid="founder-ceo"
            onClick={() => onAgentOpen('aminDamon')}
            onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onAgentOpen('aminDamon'); } }}
          >
            <div className="flex items-start gap-4">
              <div className="ff-ceo-av"><Crown size={24} /></div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-[17px] font-semibold text-text">aminDamon</span>
                  <span className="text-[12px] text-accent">Founder &amp; CEO</span>
                  <span className="ff-chip" data-s={ceoStatus}><i />{STATUS_LABEL[ceoStatus] || ceoStatus}</span>
                </div>
                <p className="mt-1 text-[12px] leading-relaxed text-text-dim" dir="auto">
                  {statusMessages.aminDamon && ceoStatus !== 'idle'
                    ? statusMessages.aminDamon
                    : director.brief ? director.brief.slice(0, 220) + (director.brief.length > 220 ? '…' : '') : 'Runs this project’s company alone: hires, trains and restructures the team as the work needs it.'}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <div className="ff-stat"><b>{employees.length}</b><span>EMPLOYEES</span></div>
                  <div className="ff-stat"><b>{departments.length}</b><span>DEPARTMENTS</span></div>
                  <div className="ff-stat"><b>{totalLessons}</b><span>LESSONS</span></div>
                  <div className="ff-stat"><b>{director.tasks || 0}</b><span>TASKS</span></div>
                  <div className="ff-stat"><b>{director.reflections || 0}</b><span>REFLECTIONS</span></div>
                </div>
                <div className="mt-3 flex items-center gap-3">
                  <div className="flex-1">
                    <div className="mb-1 flex items-center justify-between text-[10px] text-text-mute">
                      <span className="flex items-center gap-1"><Brain size={11} />Project knowledge</span><span>{director.memory.length}/{limits?.DIRECTOR_MEMORY || 60}</span>
                    </div>
                    <div className="ff-meter"><i style={{ width: `${Math.max(3, knowledge)}%` }} /></div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); reflect(); }} disabled={reflecting || totalLessons === 0}
                    title="Ask aminDamon to reflect now: rewrite his project brief and clean up everyone's memory"
                    className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-accent/40 px-3 text-[12px] text-accent hover:bg-accent/10 disabled:opacity-40"
                    data-testid="founder-reflect"
                  >
                    {reflecting ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}Reflect
                  </button>
                </div>
                {note && <div className="mt-1.5 text-[11px] text-text-dim">{note}</div>}
              </div>
            </div>
            <div className="ff-shimmer" />
          </div>

          {employees.length === 0 ? (
            <div className="ff-empty" data-testid="founder-empty">
              <Users className="mx-auto mb-3 text-accent" size={26} />
              <div className="text-[14px] font-medium text-text">aminDamon is working alone</div>
              <p className="mx-auto mt-1.5 max-w-[460px] text-[12.5px] leading-relaxed">
                Tell him what you want to build. He decides who to hire, writes their job descriptions, puts them in departments,
                gives them skills and tools, and trains them on this project as you work together. The team stays in this project only.
              </p>
            </div>
          ) : (
            <motion.div className="ff-depts" variants={container} initial="hidden" animate="show">
              {groups.map(({ dept, members }) => (
                <section key={dept.id} className="ff-dept" style={{ '--c': dept.color }} aria-label={dept.name} data-testid={`founder-dept-${dept.id}`}>
                  <div className="ff-dept-h" title={dept.description || ''}><i />{dept.name}<span className="ml-auto tracking-normal">{members.length}</span></div>
                  {members.length === 0
                    ? <div className="px-1 py-3 text-center text-[11px] text-text-mute">No one here yet</div>
                    : (
                      <div className="ff-cards">
                        {members.map((e) => (
                          <EmployeeCard key={e.id} e={e} color={dept.color} status={statuses[e.id] || 'idle'} message={statusMessages[e.id] || null} reason={routeReasons[e.id] || null} onOpen={() => onAgentOpen(e.id)} variants={item} />
                        ))}
                      </div>
                    )}
                </section>
              ))}
            </motion.div>
          )}
        </div>

        <aside className="ff-rail">
          <div className="grid grid-cols-2 gap-2">
            <button onClick={onCabinetOpen} className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface text-[12px] text-text-dim hover:text-text" title="Open the document cabinet">
              <FolderOpen size={14} />Cabinet{openCount > 0 && <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold text-black">{openCount}</span>}
            </button>
            <button onClick={onRulesOpen} className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface text-[12px] text-text-dim hover:text-text" title="Project rules">
              <ScrollText size={14} />Rules{rulesCount > 0 && <span className="text-[10px] text-text-mute">{rulesCount}</span>}
            </button>
          </div>

          <div className="ff-panel" data-testid="founder-actions">
            <div className="ff-panel-h"><Hand size={12} />Needs you{openActions.length > 0 && <span className="ml-auto rounded-full bg-accent px-1.5 text-[10px] font-semibold tracking-normal text-black">{openActions.length}</span>}</div>
            {openActions.length === 0
              ? <p className="text-[11.5px] text-text-mute">Nothing. When aminDamon needs you to do something by hand (a login, an API key, a payment) it shows up here.</p>
              : <div className="flex flex-col gap-2">{openActions.map((a) => <ActionRow key={a.id} a={a} onClose={closeAction} />)}</div>}
          </div>

          <div className="ff-panel" data-testid="founder-auto-tasks">
            <div className="ff-panel-h"><CalendarClock size={12} />Auto tasks{autoPending > 0 && <span className="ml-auto rounded-full bg-accent px-1.5 text-[10px] font-semibold tracking-normal text-black">{autoPending}</span>}</div>
            {autoTasks.length === 0
              ? <p className="text-[11.5px] text-text-mute">None yet. Ask aminDamon for scheduled work: one-time (“publish this on Friday at 18:00”), daily, weekly, monthly or every few hours. He sets the schedule, you approve, and every run opens its own chat.</p>
              : <div className="flex flex-col gap-2">{autoTasks.map((t) => <AutoTaskRow key={t.id} t={t} onDecide={decideAuto} />)}</div>}
            {autoErr && <div className="mt-1.5 text-[11px] text-error">{autoErr}</div>}
          </div>

          <div className="ff-panel">
            <div className="ff-panel-h"><History size={12} />Company timeline</div>
            {(state?.log || []).length === 0
              ? <p className="text-[11.5px] text-text-mute">No events yet.</p>
              : (
                <div className="ff-log">
                  {state.log.slice(0, 30).map((l, i) => (
                    <div key={`${l.at}-${i}`} className="ff-log-row">
                      <time dateTime={new Date(l.at).toISOString()} title={new Date(l.at).toLocaleString()}>{ago(l.at)}</time>
                      <span dir="auto">{l.op === 'hire' ? '👔 ' : l.op === 'fire' ? '🚪 ' : l.op === 'reflect' ? '🧠 ' : l.op.startsWith('dept') ? '🏢 ' : l.op.startsWith('skill') ? '✨ ' : l.op.startsWith('mcp') ? '🔌 ' : l.op === 'auto_task' ? '⏰ ' : ''}{l.text}</span>
                    </div>
                  ))}
                </div>
              )}
          </div>

          {(state?.alumni || []).length > 0 && (
            <div className="ff-panel">
              <div className="ff-panel-h"><GraduationCap size={12} />Former employees</div>
              <div className="flex flex-wrap gap-1.5">
                {state.alumni.slice(0, 12).map((a) => (
                  <span key={a.id} title={`${a.title}${a.reason ? ` — ${a.reason}` : ''}`} className="rounded-full border border-border px-2 py-0.5 font-mono text-[10.5px] text-text-mute">{a.id}</span>
                ))}
              </div>
            </div>
          )}
          <div className="flex items-center gap-1.5 px-1 text-[10.5px] text-text-mute"><Building2 size={11} />Founder mode · this company lives in this project only</div>
        </aside>
      </div>
    </div>
  );
}
