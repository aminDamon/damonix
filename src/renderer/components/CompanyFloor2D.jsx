import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  FolderOpen, ScrollText, MoreHorizontal, Code2, ListTree, GitBranch, FileText, Search, Megaphone,
  PenLine, Lightbulb, FlaskConical, ShieldCheck, BarChart3, MessageCircleQuestion, Crown, Bot, Video,
} from 'lucide-react';
import { AGENTS, AGENT_BY_ID, dynamicAgentMeta } from '../lib/agents.js';
import LicenseBadge, { isFeatureLocked, FeatureLockBadge } from './LicenseControls.jsx';

/* ──────────────────────────────────────────────────────────────────────────
   CompanyFloor2D — lightweight 2D twin of CompanyFloor (no three.js, no canvas).
   Same props and data as before. Layout: the director on top, role zones in a
   CSS grid below; flow lines are drawn in pixel coordinates measured from the
   real card positions (refs + ResizeObserver).
   ────────────────────────────────────────────────────────────────────────── */

const ZONES = [
  { id: 'eng', label: 'Engineering', ids: ['flow', 'coding', 'github'] },
  { id: 'content', label: 'Content & Growth', ids: ['docs', 'seo', 'marketing', 'video', 'blog', 'idea'] },
  { id: 'quality', label: 'Quality & Security', ids: ['testing', 'security', 'analyze'] },
  { id: 'ops', label: 'Ops', ids: ['asking', '__cabinet'] },
];

// While a goal is active the built-in zones are replaced by this one (plus the Goal team zone): only what goal mode may use.
const REVIEWER_META = { id: 'reviewer', label: 'reviewer', title: 'Code Reviewer', color: '#3b82f6' }; // not on the normal floor; mandatory reviewer while a goal runs
const GOAL_ZONE = { id: 'goal-office', label: 'Cabinet & review', ids: ['reviewer', 'docs', '__cabinet'] };

const ICONS = {
  aminDamon: Crown, coding: Code2, flow: ListTree, github: GitBranch, docs: FileText, seo: Search,
  marketing: Megaphone, video: Video, blog: PenLine, idea: Lightbulb, testing: FlaskConical, security: ShieldCheck,
  analyze: BarChart3, asking: MessageCircleQuestion, reviewer: ShieldCheck,
};

const STATUS_LABEL = { idle: 'Idle', thinking: 'Thinking', working: 'Working', error: 'Error' };

const CSS = `
.f2d{background:radial-gradient(120% 90% at 50% 0%,var(--surface-2) 0%,var(--bg) 60%,var(--bg) 100%);overflow:auto}
.f2d-wrap{position:relative;min-height:100%;padding:56px 24px 28px;display:flex;flex-direction:column;gap:28px}
/* Phone: the mode + floor-view toggles wrap to two rows and the Rules button sits below them, so start the content under all three. */
@media (max-width:767px){.f2d-wrap{padding:164px 12px calc(24px + env(safe-area-inset-bottom));gap:20px}}
.f2d-zones{position:relative;z-index:2;display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.f2d-zone{border:1px solid var(--line);border-radius:16px;padding:10px 10px 12px;background:var(--surface)}
.f2d-zone-h{font-size:10px;letter-spacing:.22em;text-transform:uppercase;color:var(--text-mute);margin:2px 4px 8px}
.f2d-cards{display:grid;gap:8px;grid-template-columns:repeat(auto-fill,minmax(104px,1fr))}
.f2d-boss{position:relative;z-index:2;width:min(240px,70%);margin:0 auto}
.f2d-card{position:relative;overflow:hidden;border-radius:12px;padding:10px 8px 9px;text-align:center;user-select:none;cursor:pointer;
  border:1px solid var(--border);background:var(--surface-2);
  transition:border-color .2s,box-shadow .2s,opacity .25s;outline:none}
.f2d-card:hover{border-color:var(--text-mute)}
.f2d-card:focus-visible{border-color:var(--c);box-shadow:0 0 0 2px color-mix(in srgb,var(--c) 55%,transparent)}
.f2d-card[data-s=working],.f2d-card[data-s=thinking]{border-color:var(--c);box-shadow:0 0 18px -6px var(--c)}
.f2d-card[data-s=error]{border-color:var(--error)}
.f2d-card[data-off=true]{opacity:.38;filter:grayscale(1)}
.f2d-zone[data-goal=true]{grid-column:1/-1;border-color:rgba(245,158,11,.35);background:var(--surface)}
.f2d-zone[data-goal=true] .f2d-zone-h{color:var(--accent)}
.f2d-card[data-dyn=true]{border-style:dashed}
.f2d-avatar{width:34px;height:34px;margin:0 auto 6px;border-radius:50%;display:grid;place-items:center;color:#000;background:var(--c)}
.f2d-name{font-size:12px;font-weight:600;color:var(--text);line-height:1.1}
.f2d-title{font-size:10px;color:var(--text-dim);margin-top:2px}
.f2d-chip{display:inline-flex;align-items:center;gap:4px;margin-top:6px;padding:1px 7px;border-radius:999px;font-size:9px;letter-spacing:.04em;color:var(--text-dim);background:var(--line)}
.f2d-chip i{width:6px;height:6px;border-radius:50%;background:var(--text-mute)}
.f2d-chip[data-s=working]{color:var(--success)}.f2d-chip[data-s=working] i{background:var(--success)}
.f2d-chip[data-s=thinking]{color:var(--accent)}.f2d-chip[data-s=thinking] i{background:var(--accent)}
.f2d-chip[data-s=error]{color:var(--error)}.f2d-chip[data-s=error] i{background:var(--error)}
.f2d-msg{margin-top:5px;font-size:10px;color:var(--text-dim);max-height:2.6em;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.f2d-shimmer{position:absolute;left:0;right:0;bottom:0;height:2px;overflow:hidden;opacity:0;transition:opacity .2s}
.f2d-card[data-s=working] .f2d-shimmer,.f2d-card[data-s=thinking] .f2d-shimmer{opacity:1}
.f2d-shimmer::after{content:'';position:absolute;inset:0;width:45%;background:linear-gradient(90deg,transparent,var(--c),transparent);animation:f2d-shim 1.3s linear infinite}
.f2d-card[data-dyn]{cursor:default}
.f2d-more{position:absolute;top:4px;right:4px;width:20px;height:20px;border-radius:6px;display:grid;place-items:center;color:var(--text-dim);background:transparent;border:0;opacity:0;transition:opacity .15s,background .15s}
.f2d-card:hover .f2d-more,.f2d-card:focus-within .f2d-more,.f2d-more:focus-visible{opacity:1}
.f2d-more:hover{background:var(--line);color:var(--text)}
.f2d-cab-count{position:absolute;top:4px;left:4px;min-width:18px;padding:0 5px;border-radius:9px;background:var(--accent);color:#000;font-size:10px;font-weight:700;line-height:18px}
.f2d-flow{fill:none;stroke-width:2;stroke-dasharray:6 8;stroke-linecap:round;animation:f2d-dash .8s linear infinite}
.f2d-flow-base{fill:none;stroke-width:1.5;opacity:.25}
@keyframes f2d-shim{from{transform:translateX(-100%)}to{transform:translateX(230%)}}
@keyframes f2d-dash{to{stroke-dashoffset:-28}}
@media (prefers-reduced-motion:reduce){.f2d *{animation:none!important;transition:none!important}}
`;

function Flow({ from, to, color, active, reduced }) {
  const my = (from.y + to.y) / 2;
  const d = `M${from.x} ${from.y} C${from.x} ${my} ${to.x} ${my} ${to.x} ${to.y}`;
  return (
    <g style={{ opacity: active ? 1 : 0, transition: 'opacity .5s' }}>
      <path className="f2d-flow-base" d={d} stroke={color} />
      <path className="f2d-flow" d={d} stroke={color} />
      {active && !reduced && (
        <motion.circle
          r="3.5"
          fill={color}
          style={{ offsetPath: `path("${d}")`, offsetRotate: '0deg' }}
          initial={{ offsetDistance: '0%' }}
          animate={{ offsetDistance: '100%' }}
          transition={{ duration: 1.4, repeat: Infinity, ease: 'linear' }}
        />
      )}
    </g>
  );
}

function AgentCard({ agent, status, message, reason, model, disabled, onMenu, onOpen, cardRef, variants }) {
  const Icon = ICONS[agent.id] || Bot;
  const dyn = !!agent.dynamic; // goal-team agent: lives only while the goal runs, so no enable/disable menu
  const openMenuAt = (el) => { const r = el.getBoundingClientRect(); onMenu(r.left + 8, r.bottom - 4); };
  return (
    <motion.div variants={variants} layout="position">
      <div
        ref={cardRef}
        className="f2d-card"
        data-s={status}
        data-off={disabled}
        data-dyn={dyn || undefined}
        role="button"
        tabIndex={0}
        aria-label={`${agent.label}, ${agent.title}, ${STATUS_LABEL[status] || status}${disabled ? ', disabled' : ''}`}
        aria-haspopup="dialog"
        title={reason || agent.title}
        style={{ '--c': agent.color }}
        onClick={() => { if (!dyn) onOpen(); }}
        onContextMenu={(e) => { e.preventDefault(); if (!dyn) onMenu(e.clientX, e.clientY); }}
        onKeyDown={(e) => {
          if (dyn) return;
          if (e.target !== e.currentTarget) return; // the "more" button handles its own keys
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); return; } // click = open the employee card
          if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
            e.preventDefault();
            openMenuAt(e.currentTarget);
          }
        }}
      >
        {!dyn && <button
          type="button"
          className="f2d-more"
          aria-label={`Actions for ${agent.label}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); openMenuAt(e.currentTarget); }}
        >
          <MoreHorizontal size={14} />
        </button>}
        <div className="f2d-avatar"><Icon size={18} /></div>
        <div className="f2d-name">{agent.label}</div>
        <div className="f2d-title">{agent.title}</div>
        <span className="f2d-chip" data-s={status}><i />{STATUS_LABEL[status] || status}</span>
        {model && <div className="f2d-title" data-testid={`agent-model-${agent.id}`} title={model.id || ''} style={{ fontSize: 10, opacity: 0.8 }}>{model.label}{model.effortLabel ? ` · ${model.effortLabel}` : ''}</div>}
        <AnimatePresence initial={false}>
          {message && status !== 'idle' && (
            <motion.div
              key="msg"
              className="f2d-msg"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18 }}
            >
              {message}
            </motion.div>
          )}
        </AnimatePresence>
        <div className="f2d-shimmer" />
      </div>
    </motion.div>
  );
}

export default function CompanyFloor2D({ statuses = {}, statusMessages = {}, routeReasons = {}, disabledAgents = [], onToggleAgent = () => {}, onAgentOpen = () => {}, onAgentJson = () => {}, onAgentEmail = () => {}, onAgentAnalytics = () => {}, cabinetDocs = [], cabinetOpen = false, onCabinetOpen = () => {}, onRulesOpen = () => {}, rulesCount = 0, agentModels = null, goalAgents = [], license = null, onLicenseUpgrade = () => {} }) {
  const reduced = useReducedMotion();
  const [menu, setMenu] = useState(null);
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', onKey); window.removeEventListener('blur', close); };
  }, [menu]);

  // Goal team: the custom agents aminDamon created for the running goal (shown in their own zone, gone when the goal ends).
  const goalMetas = useMemo(() => (Array.isArray(goalAgents) ? goalAgents : []).filter((d) => d && d.id && !AGENT_BY_ID[d.id]).map((d, i) => dynamicAgentMeta(d, i)), [goalAgents]);
  const metaById = useMemo(() => ({ ...AGENT_BY_ID, ...(goalMetas.length ? { reviewer: REVIEWER_META } : {}), ...Object.fromEntries(goalMetas.map((m) => [m.id, m])) }), [goalMetas]);
  const targets = useMemo(
    () => Object.keys(metaById).filter((id) => id !== 'aminDamon' && (statuses[id] === 'working' || statuses[id] === 'thinking')),
    [statuses, metaById]
  );
  // Flows linger (inactive) briefly after an agent finishes so they fade instead of vanishing.
  const [lingering, setLingering] = useState([]);
  useEffect(() => {
    setLingering((prev) => Array.from(new Set([...prev, ...targets])));
    const t = setTimeout(() => setLingering((prev) => prev.filter((id) => targets.includes(id))), 600);
    return () => clearTimeout(t);
  }, [targets]);

  const openCount = cabinetDocs.reduce((n, d) => n + (d.items || []).filter((i) => !i.done).length, 0);

  // ── pixel measurement of card positions (relative to the wrapper) ──
  const wrapRef = useRef(null);
  const els = useRef({});
  const [rects, setRects] = useState({});
  const [size, setSize] = useState({ w: 0, h: 0 });
  const setEl = useCallback((id) => (el) => { if (el) els.current[id] = el; else delete els.current[id]; }, []);
  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const wr = wrap.getBoundingClientRect();
    const next = {};
    for (const [id, el] of Object.entries(els.current)) {
      const r = el.getBoundingClientRect();
      next[id] = { x: Math.round(r.left - wr.left + r.width / 2), top: Math.round(r.top - wr.top), bottom: Math.round(r.bottom - wr.top) };
    }
    setRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    setSize((prev) => (prev.w === wrap.scrollWidth && prev.h === wrap.scrollHeight ? prev : { w: wrap.scrollWidth, h: wrap.scrollHeight }));
  }, []);
  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    if (wrapRef.current) ro.observe(wrapRef.current);
    Object.values(els.current).forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [measure, disabledAgents, cabinetDocs.length, goalMetas.length]);
  useEffect(() => {
    // Entry animation settles after the first paint; re-measure once it is done.
    const t = setTimeout(measure, 600);
    window.addEventListener('resize', measure);
    return () => { clearTimeout(t); window.removeEventListener('resize', measure); };
  }, [measure]);

  const container = { hidden: {}, show: { transition: { staggerChildren: reduced ? 0 : 0.04 } } };
  const item = reduced
    ? { hidden: { opacity: 1 }, show: { opacity: 1 } }
    : { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.25 } } };

  const amin = AGENT_BY_ID.aminDamon;
  const cardFor = (a) => (
    <AgentCard
      key={a.id}
      agent={a}
      status={statuses[a.id] || 'idle'}
      message={statusMessages[a.id] || null}
      reason={routeReasons[a.id] || null}
      model={agentModels?.[a.id] || null}
      disabled={disabledAgents.includes(a.id)}
      onMenu={(x, y) => setMenu({ id: a.id, x, y })}
      onOpen={() => onAgentOpen(a.id)}
      cardRef={setEl(a.id)}
      variants={item}
    />
  );

  // Any agent not listed in a zone still gets a place (Ops).
  const zoned = new Set(ZONES.flatMap((z) => z.ids));
  const extras = AGENTS.filter((a) => a.id !== 'aminDamon' && !zoned.has(a.id));

  const cabinetCard = (
    <motion.div key="__cabinet" variants={item} layout="position">
      <button
        ref={setEl('__cabinet')}
        type="button"
        onClick={onCabinetOpen}
        title="Open the document cabinet"
        className="f2d-card w-full"
        data-s={cabinetOpen ? 'working' : 'idle'}
        style={{ '--c': '#f59e0b' }}
      >
        {openCount > 0 && <span className="f2d-cab-count">{openCount}</span>}
        <div className="f2d-avatar"><FolderOpen size={18} /></div>
        <div className="f2d-name">Cabinet</div>
        <div className="f2d-title">{cabinetDocs.length} docs</div>
        <div className="f2d-shimmer" />
      </button>
    </motion.div>
  );

  const from = rects.aminDamon ? { x: rects.aminDamon.x, y: rects.aminDamon.bottom } : null;

  return (
    <div className="floor-root f2d relative flex-1 min-h-0">
      <style>{CSS}</style>
      <div className="f2d-wrap" ref={wrapRef}>
        <svg className="absolute left-0 top-0 pointer-events-none" style={{ zIndex: 1 }} width={size.w} height={size.h} aria-hidden="true">
          {from && lingering.map((id) => {
            const a = metaById[id];
            const r = rects[id];
            if (!a || !r) return null;
            return <Flow key={id} from={from} to={{ x: r.x, y: r.top }} color={a.color} active={targets.includes(id)} reduced={reduced} />;
          })}
        </svg>

        <motion.div className="f2d-boss" variants={container} initial="hidden" animate="show">
          <AgentCard
            agent={amin}
            status={statuses.aminDamon || 'idle'}
            message={statusMessages.aminDamon || null}
            reason={routeReasons.aminDamon || null}
            model={agentModels?.aminDamon || null}
            disabled={disabledAgents.includes('aminDamon')}
            onMenu={(x, y) => setMenu({ id: 'aminDamon', x, y })}
            onOpen={() => onAgentOpen('aminDamon')}
            cardRef={setEl('aminDamon')}
            variants={item}
          />
        </motion.div>

        <motion.div className="f2d-zones" variants={container} initial="hidden" animate="show">
          {(goalMetas.length > 0 ? [GOAL_ZONE] : ZONES).map((z) => (
            <section key={z.id} className="f2d-zone" aria-label={z.label}>
              <div className="f2d-zone-h">{z.label}</div>
              <div className="f2d-cards">
                {z.ids.map((id) => (id === '__cabinet' ? cabinetCard : metaById[id] ? cardFor(metaById[id]) : null))}
                {z.id === 'ops' && goalMetas.length === 0 && extras.map(cardFor)}
              </div>
            </section>
          ))}
          {goalMetas.length > 0 && (
            <section key="goal-team" className="f2d-zone" data-goal="true" data-testid="goal-team-zone" aria-label="Goal team">
              <div className="f2d-zone-h">Goal team · {goalMetas.length}</div>
              <div className="f2d-cards">{goalMetas.map(cardFor)}</div>
            </section>
          )}
        </motion.div>
      </div>

      <AnimatePresence>
        {menu && (() => {
          const off = disabledAgents.includes(menu.id);
          return (
            <motion.div
              key="menu"
              role="menu"
              initial={reduced ? false : { opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.12 }}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
              style={{ position: 'fixed', left: menu.x, top: menu.y, zIndex: 50 }}
              className="min-w-[190px] rounded-lg border border-border bg-surface/95 p-1 text-[12px] text-text shadow-xl"
            >
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-text-dim">{metaById[menu.id]?.label || menu.id}</div>
              <button
                role="menuitem"
                autoFocus
                className={`w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10 focus:bg-white/10 focus:outline-none ${off ? 'text-success' : 'text-error'}`}
                onClick={() => { onToggleAgent(menu.id, !off); setMenu(null); }}
              >
                {off ? 'Enable' : 'Disable'}
              </button>
              {AGENT_BY_ID[menu.id] && (
                <button
                  role="menuitem"
                  className="w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10 focus:bg-white/10 focus:outline-none"
                  onClick={() => { onAgentOpen(menu.id); setMenu(null); }}
                >
                  Profile &amp; skills
                </button>
              )}
              {menu.id === 'marketing' && (
                <button
                  role="menuitem"
                  className="w-full flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-left hover:bg-white/10 focus:bg-white/10 focus:outline-none"
                  onClick={() => { onAgentEmail(menu.id); setMenu(null); }}
                >
                  Email
                  {isFeatureLocked(license, 'gmail') && <FeatureLockBadge title="Gmail is locked by your plan" />}
                </button>
              )}
              {menu.id === 'seo' && (
                <button
                  role="menuitem"
                  className="w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10 focus:bg-white/10 focus:outline-none"
                  onClick={() => { onAgentAnalytics(menu.id); setMenu(null); }}
                >
                  Analytics
                </button>
              )}
              {menu.id === 'blog' && (
                <button
                  role="menuitem"
                  className="w-full flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-left hover:bg-white/10 focus:bg-white/10 focus:outline-none"
                  onClick={() => { onAgentJson(menu.id); setMenu(null); }}
                >
                  json
                  {isFeatureLocked(license, 'blog') && <FeatureLockBadge title="Blog is locked by your plan" />}
                </button>
              )}
            </motion.div>
          );
        })()}
      </AnimatePresence>

      <LicenseBadge status={license} onUpgrade={onLicenseUpgrade} className="absolute right-5 top-24 max-md:right-3 max-md:top-40 z-30" />
      <button
        onClick={onRulesOpen}
        title="Company rules and project rules"
        className="absolute right-5 top-12 max-md:right-3 max-md:top-28 z-30 flex items-center gap-2 rounded-full border border-border bg-black/40 px-3 py-1.5 max-md:min-h-11 text-[11px] tracking-wider text-text-dim hover:border-accent/60 hover:text-text"
      >
        <ScrollText size={13} className="text-accent" /> Rules
        {rulesCount > 0 && <span className="rounded-full bg-accent/90 px-1.5 text-[10px] font-semibold text-black">{rulesCount}</span>}
      </button>
      <div className="absolute left-6 top-5 max-md:hidden text-[11px] tracking-[0.3em] uppercase text-text-dim z-10 pointer-events-none">Damonix · Studio Floor</div>
    </div>
  );
}
