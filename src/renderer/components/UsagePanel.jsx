import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ArrowDownRight, Minus, Lightbulb, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { agentMeta } from '../lib/agents.js';

// Usage panel: three scopes (this chat / project / app) over the permanent usage ledger (src/main/usage-ledger.js,
// reports from src/main/usage-report.js). Charts are hand-written SVG/CSS (no chart library).
// RTL: labels that may hold Persian text (chat titles, project names, insights) use dir="auto"; every number, chart and
// date is wrapped in dir="ltr" so digits and axes never flip.

// Mirrors AGENT_COLORS in src/shared/constants.js (CommonJS, not importable here) plus the core agents.
const AGENT_COLORS = {
  aminDamon: '#f59e0b', flow: '#22c55e', coding: '#3b82f6', docs: '#a3e635',
  asking: '#f59e0b', analyze: '#3b82f6', testing: '#ec4899', security: '#f97316', seo: '#10b981', marketing: '#d946ef', blog: '#f43f5e', idea: '#f59e0b', github: '#e6edf3', video: '#f59e0b', reviewer: '#3b82f6',
};
const colorOf = (a) => AGENT_COLORS[a] || agentMeta(a)?.color || '#a3a3a0';
const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n || 0)));
const fmtCost = (c) => `$${(c || 0).toFixed(c >= 1 ? 2 : 4)}`;
const fmtPct = (x) => `${Math.round((x || 0) * 100)}%`;
const shortDay = (d) => (d ? d.slice(5) : '');

const card = 'rounded-xl border border-white/[0.08] bg-white/[0.02] p-4';
const sectionLabel = 'text-[11px] font-semibold uppercase tracking-[0.14em] text-text-dim';

const SCOPES = [
  { id: 'chat', label: 'This chat' },
  { id: 'project', label: 'This project' },
  { id: 'app', label: 'Whole app' },
];
const RANGES = [
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: '90d', label: '90 days' },
  { id: 'all', label: 'All time' },
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Change badge. `goodWhen`: 'down' (spend), 'up' (cache hit) or null (neutral volume). `abs` = delta is absolute, not relative. */
function Delta({ value, goodWhen = null, abs = false }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <span className="text-[11px] text-text-mute" dir="ltr">no prior data</span>;
  const n = Math.round(value * 100);
  if (n === 0) return <span className="inline-flex items-center gap-0.5 text-[11px] text-text-dim" dir="ltr"><Minus size={11} />0%</span>;
  const up = n > 0;
  const good = goodWhen === null ? null : (goodWhen === 'up') === up;
  const tone = good === null ? 'text-text-dim' : good ? 'text-success' : 'text-warning';
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return <span className={`inline-flex items-center gap-0.5 text-[11px] ${tone}`} dir="ltr"><Icon size={12} />{up ? '+' : ''}{n}{abs ? ' pp' : '%'}</span>;
}

function Kpi({ label, value, delta, goodWhen, abs, sub }) {
  return (
    <div className={`${card} !p-3`}>
      <div className="text-[11px] text-text-mute">{label}</div>
      <div className="mt-1 text-[18px] font-semibold text-text tabular-nums" dir="ltr">{value}</div>
      <div className="mt-0.5 flex items-center gap-2 min-h-[16px]">
        <Delta value={delta} goodWhen={goodWhen} abs={abs} />
        {sub && <span className="text-[10px] text-text-mute" dir="ltr">{sub}</span>}
      </div>
    </div>
  );
}

/** Daily bars for the chosen metric with the previous period as a dashed line (same length, aligned by index). */
function TrendChart({ trend, prevTrend, metric }) {
  const W = 560, H = 120;
  const val = (d) => (metric === 'cost' ? d.cost : d.tokens);
  const fmt = metric === 'cost' ? fmtCost : fmtTok;
  const max = Math.max(1e-9, ...trend.map(val), ...(prevTrend || []).map(val));
  const n = trend.length;
  const bw = W / n;
  const y = (v) => H - (v / max) * (H - 6) - 1;
  const prevPath = prevTrend ? prevTrend.map((d, i) => `${i ? 'L' : 'M'}${((i + 0.5) * bw).toFixed(1)},${y(val(d)).toFixed(1)}`).join(' ') : null;
  return (
    <div dir="ltr">
      <div className="flex justify-between text-[10px] text-text-mute mb-1"><span>{fmt(max)}</span><span>{prevTrend ? '--- previous period' : ''}</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-28" preserveAspectRatio="none" role="img" aria-label={`daily ${metric}`}>
        <line x1="0" y1={H - 0.5} x2={W} y2={H - 0.5} stroke="rgba(255,255,255,0.12)" />
        {trend.map((d, i) => {
          const v = val(d);
          const h = Math.max(v > 0 ? 1.5 : 0, H - y(v) - 1);
          return (
            <g key={d.day}>
              <rect x={i * bw + bw * 0.12} y={H - 1 - h} width={Math.max(0.5, bw * 0.76)} height={h} fill="#f59e0b" fillOpacity={i === n - 1 ? 1 : 0.7} rx="1" />
              <rect x={i * bw} y="0" width={bw} height={H} fill="transparent"><title>{`${d.day}: ${fmt(v)} · ${d.turns} turns`}</title></rect>
            </g>
          );
        })}
        {prevPath && <path d={prevPath} fill="none" stroke="#a3a3a0" strokeWidth="1.2" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="flex justify-between text-[10px] text-text-mute mt-1"><span>{shortDay(trend[0]?.day)}</span><span>{shortDay(trend[n - 1]?.day)}</span></div>
    </div>
  );
}

/** Weekday x hour activity grid (turns). Aggregated old days carry no hour, so it only covers the last ~90 days. */
function Heatmap({ heat }) {
  if (!heat || !heat.total) return <div className="text-[11px] text-text-mute">No hourly data in this range.</div>;
  return (
    <div dir="ltr" className="overflow-x-auto">
      <div className="inline-grid gap-[2px]" style={{ gridTemplateColumns: `28px repeat(24, minmax(10px, 1fr))`, minWidth: 420 }}>
        {heat.cells.map((row, wd) => (
          <React.Fragment key={wd}>
            <div className="text-[9px] text-text-mute leading-[12px] pr-1">{WEEKDAYS[wd]}</div>
            {row.map((v, h) => (
              <div key={h} className="h-3 rounded-[2px]" title={`${WEEKDAYS[wd]} ${String(h).padStart(2, '0')}:00 — ${v} turns`}
                style={{ background: v ? `rgba(245,158,11,${(0.15 + 0.85 * (v / heat.max)).toFixed(2)})` : 'rgba(255,255,255,0.04)' }} />
            ))}
          </React.Fragment>
        ))}
        <div />
        {Array.from({ length: 24 }, (_, h) => <div key={h} className="text-[8px] text-text-mute text-center">{h % 6 === 0 ? h : ''}</div>)}
      </div>
    </div>
  );
}

/** Horizontal share bars for a breakdown list ({label|key, cost, tokens, share, costNA}). */
function ShareList({ items, colorFor, labelFor = (g) => g.label || g.key, limit = 8 }) {
  const shown = items.slice(0, limit);
  const rest = items.length - shown.length;
  return (
    <div className="space-y-2">
      {shown.map((g) => (
        <div key={g.key}>
          <div className="flex items-baseline justify-between gap-3 text-[12px]">
            <span className="truncate text-text" dir="auto">
              {colorFor && <span className="inline-block w-2 h-2 rounded-full mr-1.5" style={{ background: colorFor(g) }} />}{labelFor(g)}
            </span>
            <span className="shrink-0 tabular-nums text-text-dim" dir="ltr">{g.costNA ? 'n/a' : fmtCost(g.cost)} · {fmtTok(g.tokens)} · {g.turns}t</span>
          </div>
          <div className="mt-1 h-1.5 w-full rounded-full bg-white/10 overflow-hidden" dir="ltr">
            <div className="h-full rounded-full" style={{ width: `${Math.max(1, Math.round(g.share * 100))}%`, background: colorFor ? colorFor(g) : '#f59e0b' }} />
          </div>
        </div>
      ))}
      {rest > 0 && <div className="text-[11px] text-text-mute">+{rest} more</div>}
    </div>
  );
}

const INSIGHT_STYLE = {
  warn: { Icon: AlertTriangle, cls: 'text-warning border-warning/20 bg-warning/[0.05]' },
  good: { Icon: CheckCircle2, cls: 'text-success border-success/20 bg-success/[0.05]' },
  info: { Icon: Lightbulb, cls: 'text-info border-info/20 bg-info/[0.05]' },
};

function Segmented({ items, value, onChange, small = false }) {
  return (
    <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.02] p-0.5" role="tablist">
      {items.map((it) => (
        <button key={it.id} role="tab" aria-selected={value === it.id} onClick={() => onChange(it.id)}
          className={`rounded-md ${small ? 'px-2 py-1 text-[11px]' : 'px-3 py-1.5 text-[12px]'} transition-colors ${value === it.id ? 'bg-white/10 text-text' : 'text-text-dim hover:text-text'}`}>
          {it.label}
        </button>
      ))}
    </div>
  );
}

export default function UsagePanel({ api, sessionId, projectPath, open }) {
  const [scope, setScope] = useState('chat');
  const [range, setRange] = useState('30d');
  const [metric, setMetric] = useState('cost');
  const [report, setReport] = useState(null);
  const [err, setErr] = useState('');
  const [legacy, setLegacy] = useState(null); // pre-ledger totals of this chat (token-watcher), shown only when the ledger has nothing for it

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setErr('');
    api.usage?.report?.({ scope, range, sessionId, projectPath }).then((r) => {
      if (!alive) return;
      if (r?.ok) setReport(r.report); else { setReport(null); setErr(r?.error || 'Failed to load usage.'); }
    }).catch((e) => alive && setErr(e?.message || 'Failed to load usage.'));
    return () => { alive = false; };
  }, [open, scope, range, sessionId, projectPath, api]);

  useEffect(() => {
    setLegacy(null);
    if (!open || scope !== 'chat' || !sessionId || !report || report.hasAnyData) return;
    let alive = true;
    api.token?.getStats?.(sessionId).then((s) => { if (alive && s && s.totalTokens > 0) setLegacy(s); }).catch(() => {});
    return () => { alive = false; };
  }, [open, scope, sessionId, report, api]);

  const k = report?.kpi;
  const needsChat = scope === 'chat' && !sessionId;
  const needsProject = scope === 'project' && !projectPath;
  const sumTokens = useMemo(() => (report?.byAgent || []).reduce((s, r) => s + r.tokens, 0), [report]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented items={SCOPES} value={scope} onChange={setScope} />
        <Segmented items={RANGES} value={range} onChange={setRange} small />
      </div>

      {err && <div className="text-[12px] text-error">{err}</div>}
      {(needsChat || needsProject) && <div className="text-[12px] text-text-mute">{needsChat ? 'Open a chat to see its usage.' : 'Open a chat in a project to see its usage.'}</div>}

      {report && !needsChat && !needsProject && !report.hasData && (
        <div className={`${card} text-[12px] text-text-mute`}>
          {report.hasAnyData ? 'No usage in this range. Try a longer range.' : 'No usage recorded yet.'}
          {legacy && (
            <div className="mt-2 text-text-dim" dir="ltr">Earlier activity in this chat (before the usage ledger): {fmtTok(legacy.totalTokens)} tokens{legacy.totalCostUsd > 0 ? ` · ${fmtCost(legacy.totalCostUsd)}` : ''}.</div>
          )}
        </div>
      )}

      {report?.hasData && k && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label={k.estimated ? 'Estimated spend' : 'Spend'} value={k.naTurns && k.cost === 0 ? 'n/a' : fmtCost(k.cost)} delta={k.delta?.cost} goodWhen="down" sub={`${fmtCost(k.avgCostPerDay)}/day`} />
            <Kpi label="Tokens" value={fmtTok(k.tokens)} delta={k.delta?.tokens} sub={`${fmtTok(k.cacheRead)} cached`} />
            <Kpi label="Turns" value={String(k.turns)} delta={k.delta?.turns} sub={k.turns ? `${fmtCost(k.avgCostPerTurn)}/turn` : ''} />
            <Kpi label="Cache hit" value={k.cacheRatio === null ? '—' : fmtPct(k.cacheRatio)} delta={k.delta?.cacheRatio === null || k.delta?.cacheRatio === undefined ? null : k.delta.cacheRatio} goodWhen="up" abs sub={`${k.activeDays} active day${k.activeDays === 1 ? '' : 's'}`} />
          </div>

          <div className={card}>
            <div className="mb-2 flex items-center justify-between">
              <span className={sectionLabel}>Daily {metric === 'cost' ? 'spend' : 'tokens'}</span>
              <Segmented small value={metric} onChange={setMetric} items={[{ id: 'cost', label: 'Cost' }, { id: 'tokens', label: 'Tokens' }]} />
            </div>
            <TrendChart trend={report.trend} prevTrend={report.prevTrend} metric={metric} />
          </div>

          {report.insights.length > 0 && (
            <div className="space-y-2">
              <div className={sectionLabel}>Insights</div>
              {report.insights.map((i) => {
                const { Icon, cls } = INSIGHT_STYLE[i.level] || INSIGHT_STYLE.info;
                return (
                  <div key={i.id} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px] ${cls}`}>
                    <Icon size={14} className="mt-0.5 shrink-0" />
                    <span className="text-text" dir="auto">{i.text}</span>
                  </div>
                );
              })}
            </div>
          )}

          <div className={`${card} space-y-3`}>
            <div className={sectionLabel}>By agent</div>
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/10" dir="ltr">
              {report.byAgent.map((r) => r.tokens > 0 && (
                <div key={r.key} title={`${r.key}: ${fmtTok(r.tokens)}`} style={{ width: `${(r.tokens / (sumTokens || 1)) * 100}%`, background: colorOf(r.key) }} />
              ))}
            </div>
            <ShareList items={report.byAgent} colorFor={(g) => colorOf(g.key)} />
          </div>

          {report.byModel.length > 0 && (
            <div className={`${card} space-y-3`}>
              <div className={sectionLabel}>By model</div>
              <ShareList items={report.byModel} labelFor={(g) => `${g.label}${g.provider ? ` · ${g.provider}` : ''}`} />
            </div>
          )}

          {report.byChat && report.byChat.length > 0 && (
            <div className={`${card} space-y-3`}>
              <div className={sectionLabel}>By chat</div>
              <ShareList items={report.byChat} labelFor={(g) => (g.deleted ? `${g.label} (deleted)` : g.label)} />
            </div>
          )}

          {report.byProject && report.byProject.length > 0 && (
            <div className={`${card} space-y-3`}>
              <div className={sectionLabel}>By project</div>
              <ShareList items={report.byProject} />
            </div>
          )}

          <div className={`${card} space-y-2`}>
            <div className={sectionLabel}>When you work (turns per hour)</div>
            <Heatmap heat={report.heatmap} />
          </div>

          <div className="text-[10px] text-text-mute" dir="ltr">{report.from} → {report.to} · usage is kept after “Clear context” and chat deletion; raw records are condensed to daily totals after 90 days.</div>
        </>
      )}
    </div>
  );
}
