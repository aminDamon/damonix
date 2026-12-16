import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import Markdown from 'react-markdown';
import { X, Sparkles, Download, Check, Trash2, Loader2, AlertTriangle, BookOpen, Braces, Bot, Info, Plug, Brain, MessageSquareQuote, Crown } from 'lucide-react';
import { ExplainTab, TrainingTab, EmployeeOverview, EmployeeSkills, CeoOverview } from './FounderProfile.jsx';
import { agentMeta } from '../lib/agents.js';
import BlogConfigPanel from './BlogConfigPanel.jsx';
import { BlogFormatEditor } from './BlogFormatModal.jsx';
import { VideoMcpConnection } from './InvideoMcpTab.jsx';
import { MediaKeysCard } from './MediaKeysCard.jsx';

/* Employee card: opens when a desk is clicked.
   Overview  short markdown description of the employee + its runtime facts (model, tools, MCP, browser)
   Skills    5-10 suggested skills for this employee (agent-catalog.js), each installed with one click into the
             employee's own skills folder; the employee is told about a skill on its next message (agent-skills.js)
   JSON      blog only: the per-project activation JSON and the article format JSON
   Explain   every agent: "Explain me" — the agent introduces itself in 10-15 lines (FounderProfile.jsx ExplainTab)
   Founder mode (founderState set): an employee aminDamon hired gets Overview / Training / Skills / Explain from the
   founder store; aminDamon gets Overview / Training (project brief + lessons, Reflect now) / Explain. */

const BROWSER_LABEL = { none: 'No browser', chrome: 'Chrome', 'on-demand': 'Chrome on demand', playwright: 'Playwright' };
const MCP_LABEL = { none: 'No MCP servers', servers: 'Your MCP servers', all: 'All MCP servers + connectors' };
const sectionLabel = 'text-[11px] uppercase tracking-wider text-text-dim';

function Chip({ children, title }) {
  return <span title={title} className="rounded-full border border-white/[0.1] bg-white/[0.03] px-2 py-0.5 text-[11px] text-text-dim">{children}</span>;
}

function Facts({ facts }) {
  if (!facts) return null;
  const tools = facts.tools;
  return (
    <div className="mt-5 space-y-2 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
      <div className={sectionLabel}>Default setup</div>
      <div className="flex flex-wrap gap-1.5">
        <Chip title="Default model (you can change it per chat)">{facts.model || 'CLI default model'}{facts.effort ? ` · ${facts.effort}` : ''}</Chip>
        <Chip>{MCP_LABEL[facts.mcp] || facts.mcp}</Chip>
        <Chip>{BROWSER_LABEL[facts.browser] || facts.browser}</Chip>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {tools === null && <Chip>All built-in tools</Chip>}
        {tools && tools.length === 0 && <Chip>No tools (routes only)</Chip>}
        {tools && tools.map((t) => <Chip key={t}>{t}</Chip>)}
      </div>
    </div>
  );
}

const SKILL_SCOPE_LABEL = { 'agent-project': 'This project', 'agent-account': 'This account', agent: 'All projects (legacy)' };
const skillKey = (skill) => `${skill.scope || 'suggested'}:${skill.name}`;

function SkillRow({ skill, busy, error, onInstall, onRemove, removable = true }) {
  const scopeLabel = SKILL_SCOPE_LABEL[skill.scope];
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3" data-testid={`skill-${skill.name}`}>
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10"><Sparkles size={15} className="text-accent" /></div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[13.5px] font-medium text-text">{skill.title || skill.name}</span>
            <span dir="ltr" className="font-mono text-[11px] text-text-mute">{skill.name}</span>
            {scopeLabel && <span className="text-[11px] text-text-dim">{scopeLabel}</span>}
          </div>
          {skill.description && <p dir="auto" className="mt-1 text-[12.5px] leading-relaxed text-text-dim">{skill.description}</p>}
          {(skill.author || skill.license) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-text-mute">
              {skill.author && <span>by {skill.author}</span>}
              {skill.url && <span dir="ltr" className="select-text font-mono">{skill.url.replace(/^https:\/\//, '')}</span>}
              {skill.license && <span className="rounded-full border border-white/[0.1] px-1.5">{skill.license}</span>}
            </div>
          )}
          {error && <div className="mt-1.5 flex items-start gap-1 text-[11.5px] text-error"><AlertTriangle size={12} className="mt-px shrink-0" /><span className="select-text">{error}</span></div>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {busy ? (
            <span className="flex h-8 items-center gap-1.5 px-2 text-[12px] text-text-dim"><Loader2 size={13} className="animate-spin" />{skill.installed ? 'Removing…' : 'Installing…'}</span>
          ) : skill.installed ? (
            <>
              <span className="flex h-8 items-center gap-1 rounded-lg border border-success/30 bg-success/10 px-2.5 text-[12px] text-success"><Check size={13} />Installed</span>
              {removable && (
                <button onClick={onRemove} title="Remove this skill (moves it to the trash)" aria-label={`Remove ${skill.name}${scopeLabel ? ` · ${scopeLabel}` : ''}`} className="grid h-8 w-8 place-items-center rounded-lg border border-border text-text-dim hover:border-error/50 hover:text-error">
                  <Trash2 size={13} />
                </button>
              )}
            </>
          ) : (
            <button onClick={onInstall} className="btn-glow flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] text-black">
              <Download size={13} />Install
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SkillsTab({ api, agentId, card, reload }) {
  const [busy, setBusy] = useState({}); // name -> true
  const [errors, setErrors] = useState({}); // name -> message
  useEffect(() => { setBusy({}); setErrors({}); }, [agentId]);

  const run = async (name, fn) => {
    setBusy((b) => ({ ...b, [name]: true }));
    setErrors((e) => ({ ...e, [name]: '' }));
    const r = await fn().catch((err) => ({ ok: false, error: err.message }));
    if (!r?.ok) setErrors((e) => ({ ...e, [name]: r?.error || 'Failed.' }));
    await reload();
    setBusy((b) => ({ ...b, [name]: false }));
  };
  const install = (s) => run(skillKey(s), () => api.installSkill(agentId, s.id));
  const remove = (s) => run(skillKey(s), () => api.removeSkill(agentId, s.name, { scope: s.scope, projectPath: card.projectPath }));

  if (!card.skillsSupported) {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 text-[13px] text-text-dim">
        <Info size={15} className="mt-0.5 shrink-0 text-accent" />
        <span>This employee only routes work and has no tools, so it cannot open a skill. Install skills on the employees that do the work.</span>
      </div>
    );
  }
  const installed = card.skills.filter((s) => s.installed).length + card.extra.length;
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2 rounded-xl border border-accent/20 bg-accent/[0.05] p-3 text-[12px] leading-relaxed text-text-dim">
        <Info size={14} className="mt-0.5 shrink-0 text-accent" />
        <span>
          A skill is a short playbook this employee can open when a task matches it. Only its name and one-line description are sent to the employee
          (a few dozen tokens); the full instructions are read only when needed. Installed skills apply from the employee&apos;s next message.
          Install the few that fit your work rather than all of them.
        </span>
      </div>
      <div className="flex items-center justify-between">
        <div className={sectionLabel}>Suggested for this employee</div>
        <span className="text-[11px] text-text-mute">{installed} installed</span>
      </div>
      {card.skills.length === 0 && <div className="text-[12.5px] text-text-mute">No suggestions for this employee yet.</div>}
      {card.skills.map((s) => (
        <SkillRow key={s.id} skill={s} busy={!!busy[skillKey(s)]} error={errors[skillKey(s)]} onInstall={() => install(s)} onRemove={() => remove(s)} />
      ))}
      {card.extra.length > 0 && (
        <>
          <div className={`${sectionLabel} pt-2`}>Other skills of this employee</div>
          {card.extra.map((s) => (
            <SkillRow key={skillKey(s)} skill={{ ...s, installed: true }} busy={!!busy[skillKey(s)]} error={errors[skillKey(s)]} onRemove={() => remove(s)} />
          ))}
        </>
      )}
      <p className="text-[11px] leading-relaxed text-text-mute">
        Skills are downloaded from their public GitHub repository at a fixed, listed version. Nothing in a skill is executed during install, and every install is listed under Settings → Installs.
      </p>
    </div>
  );
}

export default function AgentProfileModal({ api, agentId, projectPath, founderState = null, onClose }) {
  const cardApi = api?.agentCard;
  const founderEmployee = !!(founderState && agentId && agentId !== 'aminDamon' && (founderState.employees || []).some((e) => e.id === agentId));
  const liveEmployee = founderEmployee ? founderState.employees.find((e) => e.id === agentId) : null;
  const founderCeo = !!(founderState && agentId === 'aminDamon');
  const [reflecting, setReflecting] = useState(false);
  const reflect = async () => {
    setReflecting(true);
    await api?.founder?.reflect(projectPath).catch(() => null);
    setReflecting(false);
  };
  const [card, setCard] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('overview');
  const request = useRef(0);
  const current = useRef(null);
  current.current = { agentId, projectPath };

  const load = useCallback(async () => {
    if (!agentId || current.current.agentId !== agentId || current.current.projectPath !== projectPath) return;
    if (founderEmployee) {
      // An employee aminDamon hired in this project: its card comes from the founder store.
      const id = ++request.current;
      const r = await (api?.founder?.card(projectPath, agentId) || Promise.resolve({ ok: false, error: 'Founder mode is only available in the desktop app.' })).catch((err) => ({ ok: false, error: err.message }));
      if (id !== request.current || current.current.agentId !== agentId) return;
      if (r?.ok) { setCard({ founder: true, employee: r.employee, department: r.department, skills: r.skills || [], mcp: r.mcp || [] }); setError(''); } else setError(r?.error || 'Could not load this employee.');
      return;
    }
    if (!cardApi) { setError('Employee cards are only available in the desktop app.'); return; }
    const id = ++request.current;
    const r = await cardApi.get(agentId, projectPath).catch((err) => ({ ok: false, error: err.message }));
    if (id !== request.current || current.current.agentId !== agentId || current.current.projectPath !== projectPath) return;
    if (r?.ok) { setCard(r.result); setError(''); } else setError(r?.error || 'Could not load this employee.');
  }, [cardApi, api, agentId, projectPath, founderEmployee]);

  useEffect(() => {
    setCard(null); setError(''); setTab('overview');
    if (agentId) load();
    return () => { request.current++; };
  }, [agentId, load]);
  useEffect(() => {
    if (agentId) return api?.install?.onChanged?.(load);
  }, [agentId, api, load]);
  useEffect(() => {
    if (!agentId) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [agentId, onClose]);

  const meta = agentId ? agentMeta(agentId) || { id: agentId, label: agentId, title: '', color: '#f59e0b' } : null;
  const explainTab = { id: 'explain', label: 'Explain me', Icon: MessageSquareQuote };
  const tabs = founderEmployee ? [
    { id: 'overview', label: 'Overview', Icon: BookOpen },
    { id: 'training', label: 'Training', Icon: Brain },
    { id: 'skills', label: 'Skills', Icon: Sparkles },
    explainTab,
  ] : founderCeo ? [
    { id: 'overview', label: 'Overview', Icon: BookOpen },
    { id: 'training', label: 'Training', Icon: Brain },
    explainTab,
  ] : [
    { id: 'overview', label: 'Overview', Icon: BookOpen },
    { id: 'skills', label: 'Skills', Icon: Sparkles },
    ...(agentId === 'video' ? [{ id: 'mcp', label: 'MCP', Icon: Plug }] : []),
    ...(agentId === 'blog' ? [{ id: 'json', label: 'JSON', Icon: Braces }] : []),
    explainTab,
  ];
  const installedCount = !card ? 0 : card.founder ? card.skills.length : card.skills.filter((s) => s.installed).length + card.extra.length;
  const founderCard = card?.founder ? { ...card, employee: liveEmployee || card.employee } : null;
  const title = founderCeo ? 'Founder & CEO' : meta?.title;

  return (
    <AnimatePresence>
      {agentId && meta && (
        <motion.div
          key="agent-profile" className="modal-overlay fixed inset-0 z-[55] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={onClose}
        >
          <motion.div
            role="dialog" aria-modal="true" aria-label={`${meta.label} profile`} data-testid="agent-profile-modal"
            className="flex h-[640px] max-h-[90vh] w-[680px] max-w-full flex-col rounded-2xl border border-line bg-surface text-text shadow-2xl"
            initial={{ scale: 0.96, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 12 }} transition={{ duration: 0.16 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-white/[0.07] px-5 py-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: `${meta.color}22`, color: meta.color }}>{founderCeo ? <Crown size={22} /> : <Bot size={22} />}</div>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-[16px] font-semibold">{meta.label}</h3>
                <p className="truncate text-[12px] text-text-mute" dir="auto">{title}{founderEmployee && meta.department ? ` · ${meta.department}` : ''}</p>
              </div>
              {tab !== 'explain' && (
                <button onClick={() => setTab('explain')} data-testid="agent-explain-button" title="Let this employee introduce itself"
                  className="flex h-8 items-center gap-1.5 rounded-lg border border-accent/40 px-3 text-[12px] text-accent hover:bg-accent/10">
                  <MessageSquareQuote size={13} />Explain me
                </button>
              )}
              <button onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-text-dim hover:bg-white/10 hover:text-text"><X size={16} /></button>
            </div>

            <div className="flex gap-1 border-b border-white/[0.07] px-4 pt-2" role="tablist">
              {tabs.map(({ id, label, Icon }) => (
                <button
                  key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} data-testid={`agent-tab-${id}`}
                  className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12.5px] transition-colors ${tab === id ? 'border-accent text-text' : 'border-transparent text-text-dim hover:text-text'}`}
                >
                  <Icon size={13} />{label}
                  {id === 'skills' && installedCount > 0 && <span className="rounded-full bg-accent/90 px-1.5 text-[10px] font-semibold text-black">{installedCount}</span>}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {error && <div className="flex items-start gap-1.5 text-[12.5px] text-error"><AlertTriangle size={14} className="mt-px shrink-0" />{error}</div>}
              {!card && !error && tab !== 'explain' && <div className="grid h-full place-items-center text-text-dim"><Loader2 className="animate-spin" /></div>}
              {tab === 'explain' && <ExplainTab key={`${agentId}|${projectPath}`} api={api} projectPath={projectPath} agentId={agentId} />}
              {founderCard && tab === 'overview' && <EmployeeOverview api={api} projectPath={projectPath} card={founderCard} onFired={onClose} />}
              {founderCard && tab === 'training' && <TrainingTab api={api} projectPath={projectPath} employeeId={agentId} memory={founderCard.employee.memory || []} />}
              {founderCard && tab === 'skills' && <EmployeeSkills card={founderCard} />}
              {founderCeo && tab === 'overview' && <CeoOverview state={founderState} />}
              {founderCeo && tab === 'training' && <TrainingTab api={api} projectPath={projectPath} employeeId={null} memory={founderState.director?.memory || []} brief={founderState.director?.brief || ''} reflections={founderState.director?.reflections || 0} onReflect={reflect} reflecting={reflecting} />}
              {card && !card.founder && !founderCeo && tab === 'overview' && (
                <>
                  <div className="md !text-[13.5px] text-text-dim" data-testid="agent-overview"><Markdown>{card.overview}</Markdown></div>
                  <Facts facts={card.facts} />
                </>
              )}
              {card && !card.founder && tab === 'skills' && <SkillsTab api={cardApi} agentId={agentId} card={card} reload={load} />}
              {tab === 'mcp' && agentId === 'video' && (
                <div className="space-y-5 divide-y divide-line [&>section+section]:pt-5">
                  <VideoMcpConnection service={api?.invideoMcp} name="invideo" label="invideo" />
                  <VideoMcpConnection service={api?.elevenLabsMcp} name="elevenlabs" label="ElevenLabs" />
                  <MediaKeysCard api={api?.mediaKeys} />
                </div>
              )}
              {card && tab === 'json' && agentId === 'blog' && (
                <div className="space-y-6">
                  <BlogConfigPanel api={api} projectPath={projectPath} open labelCls={sectionLabel} embedded />
                  <div><BlogFormatEditor api={api} projectPath={projectPath} rows={10} /></div>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
