import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, AlertTriangle, RefreshCw, Trash2, Brain, ShieldCheck, Sparkles, Plug, UserMinus, Crown, Info, MessageSquareQuote } from 'lucide-react';
import { ago } from './FounderFloor.jsx';

/* Pieces of the employee card (AgentProfileModal) for Founder mode, plus "Explain me", which every agent has. */

const label = 'text-[11px] uppercase tracking-wider text-text-dim';
const KIND_STYLE = {
  preference: 'text-[#f59e0b] border-[#f59e0b]/40', decision: 'text-[#60a5fa] border-[#60a5fa]/40', direction: 'text-[#a78bfa] border-[#a78bfa]/40',
  goal: 'text-[#a78bfa] border-[#a78bfa]/40', pitfall: 'text-[#f87171] border-[#f87171]/40', lesson: 'text-[#34d399] border-[#34d399]/40',
  skill: 'text-[#22d3ee] border-[#22d3ee]/40', fact: 'text-text-dim border-white/15',
};

function Chip({ children, title }) {
  return <span title={title} className="rounded-full border border-white/[0.1] bg-white/[0.03] px-2 py-0.5 text-[11px] text-text-dim">{children}</span>;
}

/** "Explain me": the agent introduces itself in 10-15 lines (generated once, cached until it learns more). */
export function ExplainTab({ api, projectPath, agentId }) {
  const [lang, setLang] = useState(() => { try { return localStorage.getItem('damon.explainLang') || 'fa'; } catch { return 'fa'; } });
  const [text, setText] = useState('');
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const req = useRef(0);
  const run = useCallback(async (force) => {
    if (!api?.founder || !projectPath) { setError('Explain me is only available in the desktop app with an open project.'); return; }
    const id = ++req.current;
    setLoading(true); setError('');
    const r = await api.founder.explain(projectPath, agentId, lang, force).catch((err) => ({ ok: false, error: err.message }));
    if (id !== req.current) return;
    setLoading(false);
    if (r?.ok) { setText(r.text); setMeta({ cached: r.cached, at: r.at }); } else setError(r?.error || 'Could not get an explanation.');
  }, [api, projectPath, agentId, lang]);
  useEffect(() => { setText(''); setMeta(null); run(false); return () => { req.current++; }; }, [run]);
  const pick = (l) => { setLang(l); try { localStorage.setItem('damon.explainLang', l); } catch { /* ignore */ } };

  return (
    <div className="space-y-3" data-testid="agent-explain">
      <div className="flex items-center gap-2">
        <div className="flex rounded-full border border-border p-0.5 text-[11px]" role="group" aria-label="Language">
          {[['fa', 'فارسی'], ['en', 'English']].map(([id, l]) => (
            <button key={id} onClick={() => pick(id)} aria-pressed={lang === id} className={`rounded-full px-3 py-0.5 ${lang === id ? 'bg-accent font-semibold text-black' : 'text-text-dim hover:text-text'}`}>{l}</button>
          ))}
        </div>
        {meta?.cached && <span className="text-[11px] text-text-mute">saved{meta.at ? ` ${ago(meta.at)} ago` : ''}</span>}
        <button onClick={() => run(true)} disabled={loading} className="ml-auto flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-[12px] text-text-dim hover:text-text disabled:opacity-50" title="Ask again (uses a few credits)">
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />Regenerate
        </button>
      </div>
      {loading && !text && (
        <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 text-[13px] text-text-dim">
          <Loader2 size={15} className="animate-spin text-accent" />Thinking about how to introduce myself…
        </div>
      )}
      {error && <div className="flex items-start gap-1.5 text-[12.5px] text-error"><AlertTriangle size={14} className="mt-px shrink-0" /><span className="select-text">{error}</span></div>}
      {text && (
        <div className={`relative rounded-xl border border-accent/20 bg-accent/[0.04] p-4 ${loading ? 'opacity-60' : ''}`}>
          <MessageSquareQuote size={16} className={`absolute top-3 text-accent/60 ${lang === 'fa' ? 'left-3' : 'right-3'}`} />
          <div dir={lang === 'fa' ? 'rtl' : 'ltr'} className="select-text whitespace-pre-wrap text-[13.5px] leading-[1.9] text-text" style={lang === 'fa' ? { fontFamily: 'Vazirmatn, Tahoma, sans-serif' } : undefined}>{text}</div>
        </div>
      )}
      <p className="text-[11px] text-text-mute">Written by the agent itself from its role, tools, skills and what it has learned in this project. It is saved and only re-written when it learns something new or you press Regenerate.</p>
    </div>
  );
}

/** The long-term memory ("training") of aminDamon (employeeId null) or of one employee. */
export function TrainingTab({ api, projectPath, employeeId, memory = [], brief = '', reflections = 0, onReflect = null, reflecting = false }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const sorted = [...memory].sort((a, b) => (b.weight || 1) - (a.weight || 1) || (b.updatedAt || 0) - (a.updatedAt || 0));
  const forget = async (m) => {
    setBusy(m.id); setError('');
    const r = await api?.founder?.forget(projectPath, employeeId, m.id).catch((err) => ({ ok: false, error: err.message }));
    setBusy('');
    if (!r?.ok) setError(r?.error || 'Could not remove it.');
  };
  return (
    <div className="space-y-3" data-testid="agent-training">
      <div className="flex items-start gap-2 rounded-xl border border-accent/20 bg-accent/[0.05] p-3 text-[12px] leading-relaxed text-text-dim">
        <Info size={14} className="mt-0.5 shrink-0 text-accent" />
        <span>
          {employeeId ? 'This employee' : 'aminDamon'} learns this project while working: lessons are recorded after tasks, a repeated lesson gets
          stronger (×n) instead of being duplicated, weak old ones are forgotten when the memory is full, and every few tasks aminDamon reflects and
          consolidates everything. Only the strongest lessons are sent with each task. Remove anything that is wrong.
        </span>
      </div>
      {!employeeId && (
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
          <div className="mb-1.5 flex items-center gap-2">
            <div className={label}>Project brief</div>
            <span className="text-[11px] text-text-mute">{reflections} reflection{reflections === 1 ? '' : 's'}</span>
            {onReflect && (
              <button onClick={onReflect} disabled={reflecting || !memory.length} className="ml-auto flex h-7 items-center gap-1.5 rounded-lg border border-accent/40 px-2.5 text-[11.5px] text-accent hover:bg-accent/10 disabled:opacity-40">
                {reflecting ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}Reflect now
              </button>
            )}
          </div>
          <p dir="auto" className="select-text whitespace-pre-wrap text-[12.5px] leading-relaxed text-text">{brief || 'Not written yet. aminDamon writes it at his first reflection (after a few tasks, or press Reflect now).'}</p>
        </div>
      )}
      <div className="flex items-center justify-between">
        <div className={label}>What {employeeId ? 'it' : 'he'} learned</div>
        <span className="text-[11px] text-text-mute">{memory.length} lesson{memory.length === 1 ? '' : 's'}</span>
      </div>
      {error && <div className="text-[12px] text-error">{error}</div>}
      {sorted.length === 0 && <div className="rounded-xl border border-dashed border-white/[0.1] p-4 text-center text-[12.5px] text-text-mute">Nothing yet. Lessons appear here as the work goes on.</div>}
      <div className="space-y-1.5">
        {sorted.map((m) => (
          <div key={m.id} className="group flex items-start gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2">
            <span className={`mt-0.5 shrink-0 rounded-full border px-1.5 text-[10px] ${KIND_STYLE[m.kind] || KIND_STYLE.fact}`}>{m.kind}</span>
            <p dir="auto" className="min-w-0 flex-1 select-text text-[12.5px] leading-relaxed text-text">{m.text}</p>
            {(m.weight || 1) > 1 && <span className="shrink-0 text-[11px] font-semibold text-accent" title="Confirmed this many times">×{m.weight}</span>}
            <span className="shrink-0 text-[10.5px] text-text-mute" title={new Date(m.updatedAt || m.createdAt).toLocaleString()}>{ago(m.updatedAt || m.createdAt)}</span>
            <button onClick={() => forget(m)} disabled={busy === m.id} aria-label="Forget this lesson" title="Forget this lesson" className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-text-mute opacity-0 hover:text-error group-hover:opacity-100 focus-visible:opacity-100">
              {busy === m.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Overview of a founder employee (role, setup, track record, its instructions) + "Let go". */
export function EmployeeOverview({ api, projectPath, card, onFired }) {
  const e = card.employee;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fire = async () => {
    setBusy(true); setError('');
    const r = await api?.founder?.fire(projectPath, e.id).catch((err) => ({ ok: false, error: err.message }));
    setBusy(false);
    if (r?.ok) onFired?.(); else { setError(r?.error || 'Could not let this employee go.'); setConfirm(false); }
  };
  const s = e.stats || {};
  return (
    <div className="space-y-4">
      <div>
        <p dir="auto" className="text-[14px] leading-relaxed text-text">{e.role}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Chip>{card.department?.name || 'General'}</Chip>
          <Chip title="Hired by aminDamon">hired {new Date(e.hiredAt).toLocaleDateString()}</Chip>
          {e.reviews && <span className="flex items-center gap-1 rounded-full border border-accent/40 px-2 py-0.5 text-[11px] text-accent"><ShieldCheck size={11} />Company reviewer</span>}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {[['Tasks', s.tasks], ['Done', s.ok], ['Failed', s.failed], ['Approved', s.approved], ['Rework', s.changesRequested], ['Lessons', e.memory?.length]].map(([k, v]) => (
          <div key={k} className="rounded-lg bg-white/[0.04] px-2 py-1.5 text-center">
            <div className="text-[15px] font-semibold text-text">{v || 0}</div>
            <div className="text-[10px] uppercase tracking-wider text-text-mute">{k}</div>
          </div>
        ))}
      </div>
      <div className="space-y-2 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
        <div className={label}>Setup (chosen by aminDamon)</div>
        <div className="flex flex-wrap gap-1.5">
          <Chip>{e.model || 'default model'}{e.effort ? ` · ${e.effort}` : ''}</Chip>
          {(e.tools || []).length === 0 ? <Chip>No tools</Chip> : e.tools.map((t) => <Chip key={t}>{t}</Chip>)}
        </div>
        {e.avatar && (
          <div className="flex flex-wrap items-center gap-1.5" title="3D look aminDamon built from the templates">
            <span className="text-[11px] text-text-mute">3D look</span>
            <Chip>{e.avatar.template}</Chip>
            {e.avatar.skin && <Chip>skin {e.avatar.skin}</Chip>}
            {e.avatar.hair && <Chip>{e.avatar.hair} hair{e.avatar.hairStyle ? ` · ${e.avatar.hairStyle}` : ''}</Chip>}
            {e.avatar.outfit && <Chip>{e.avatar.outfit} outfit</Chip>}
            {(e.avatar.accessories || []).map((a) => <Chip key={a}>{a}</Chip>)}
          </div>
        )}
        {(card.mcp || []).length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5"><Plug size={12} className="text-text-mute" />{card.mcp.map((m) => <Chip key={m}>{m}</Chip>)}</div>
        )}
        {s.lastTaskAt && <div className="text-[11px] text-text-mute">Last task {ago(s.lastTaskAt)} ago</div>}
      </div>
      <details className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
        <summary className={`${label} cursor-pointer select-none`}>Job description (its instructions)</summary>
        <pre dir="auto" className="mt-2 max-h-60 select-text overflow-auto whitespace-pre-wrap font-sans text-[12px] leading-relaxed text-text-dim">{e.prompt}</pre>
      </details>
      <div className="flex items-center gap-2 border-t border-white/[0.07] pt-3">
        {error && <span className="text-[12px] text-error">{error}</span>}
        {!confirm ? (
          <button onClick={() => setConfirm(true)} className="ml-auto flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-[12px] text-text-dim hover:border-error/50 hover:text-error" data-testid="founder-fire">
            <UserMinus size={13} />Let go
          </button>
        ) : (
          <div className="ml-auto flex items-center gap-2">
            <span className="text-[12px] text-text-dim">Let {e.id} go? Its lessons are kept if aminDamon rehires it.</span>
            <button onClick={() => setConfirm(false)} className="h-8 rounded-lg border border-border px-3 text-[12px] text-text-dim hover:text-text">Cancel</button>
            <button onClick={fire} disabled={busy} className="flex h-8 items-center gap-1.5 rounded-lg bg-error/90 px-3 text-[12px] font-medium text-white hover:bg-error disabled:opacity-50">
              {busy && <Loader2 size={12} className="animate-spin" />}Let go
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Installed skills of a founder employee (aminDamon installs, writes and removes them himself). */
export function EmployeeSkills({ card }) {
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2 rounded-xl border border-accent/20 bg-accent/[0.05] p-3 text-[12px] leading-relaxed text-text-dim">
        <Info size={14} className="mt-0.5 shrink-0 text-accent" />
        <span>In Founder mode aminDamon decides which skills each employee gets: he installs catalog skills or writes playbooks for this project himself. Ask him in the chat to add or remove one.</span>
      </div>
      {card.skills.length === 0 && <div className="text-[12.5px] text-text-mute">No skills yet.</div>}
      {card.skills.map((s) => (
        <div key={s.name} className="flex items-start gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10"><Sparkles size={15} className="text-accent" /></div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2"><span className="text-[13.5px] font-medium text-text">{s.title || s.name}</span><span dir="ltr" className="font-mono text-[11px] text-text-mute">{s.name}</span></div>
            {s.description && <p dir="auto" className="mt-1 text-[12.5px] leading-relaxed text-text-dim">{s.description}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

/** aminDamon's overview in Founder mode. */
export function CeoOverview({ state }) {
  const d = state.director || {};
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 rounded-xl border border-accent/25 bg-accent/[0.05] p-3.5">
        <Crown size={18} className="mt-0.5 shrink-0 text-accent" />
        <p className="text-[13px] leading-relaxed text-text-dim">
          <b className="text-text">Founder mode.</b> aminDamon started this project alone and has full authority over its company: he hires and fires,
          writes job descriptions, creates and closes departments, gives employees skills and MCP servers, and asks you for anything only a human can do.
          He also reads the project himself (read-only) and keeps learning it task after task.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[['Employees', state.employees.length], ['Departments', state.departments.length], ['Tasks', d.tasks], ['Lessons', (d.memory || []).length]].map(([k, v]) => (
          <div key={k} className="rounded-lg bg-white/[0.04] px-2 py-1.5 text-center"><div className="text-[15px] font-semibold text-text">{v || 0}</div><div className="text-[10px] uppercase tracking-wider text-text-mute">{k}</div></div>
        ))}
      </div>
      <div className="space-y-2">
        <div className={label}>Organisation</div>
        {state.departments.length === 0 && <div className="text-[12.5px] text-text-mute">No departments yet.</div>}
        {state.departments.map((dep) => {
          const members = state.employees.filter((e) => e.department === dep.id);
          return (
            <div key={dep.id} className="flex items-start gap-2 rounded-lg border border-white/[0.06] px-3 py-2">
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-sm" style={{ background: dep.color }} />
              <div className="min-w-0">
                <div className="text-[12.5px] font-medium text-text">{dep.name} <span className="text-text-mute">· {members.length}</span></div>
                <div className="text-[11.5px] text-text-dim">{members.map((m) => `${m.id} (${m.title})`).join(', ') || 'empty'}</div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5 text-[11px] text-text-mute"><Brain size={12} />See Training for his project brief and lessons.</div>
    </div>
  );
}
