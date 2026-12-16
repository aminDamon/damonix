import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Cpu, MemoryStick, Coins, AlertTriangle } from 'lucide-react';
import { dirOf } from '../lib/rtl.js';

const MAX_POINTS = 90;
const fmtMem = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${Math.round((b || 0) / 1024 ** 2)} MB`);
const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n || 0));
const sumTok = (v) => (v && typeof v === 'object' ? Object.values(v).reduce((s, x) => s + (Number(x) || 0), 0) : Number(v) || 0);

function Spark({ values, color, max }) {
  const w = 220;
  const h = 40;
  if (!values.length) return <svg width={w} height={h} />;
  const top = Math.max(max || 0, ...values, 1);
  const step = w / (MAX_POINTS - 1);
  const off = (MAX_POINTS - values.length) * step;
  const pts = values.map((v, i) => `${(off + i * step).toFixed(1)},${(h - (v / top) * (h - 3) - 1).toFixed(1)}`).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function Card({ icon, title, value, sub, values, color, max }) {
  return (
    <div className="rounded-xl bg-black/20 border border-line p-4 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-[12px] text-text-dim">{icon}{title}</div>
        <div className="text-2xl font-semibold text-text mt-1" dir="ltr">{value}</div>
        <div className="text-[11px] text-text-dim" dir="ltr">{sub}</div>
      </div>
      <div dir="ltr" className="shrink-0"><Spark values={values} color={color} max={max} /></div>
    </div>
  );
}

/**
 * Resource usage: app CPU/memory with sparklines, agent processes grouped by chat, per-agent tokens.
 * Samples arrive only while this panel is mounted and visible (subscribe/unsubscribe in main).
 * Props: { api, sessions, activeId, onBack }
 */
export default function ResourcePanel({ api, sessions = [], activeId, onBack }) {
  const [sample, setSample] = useState(null);
  const [history, setHistory] = useState([]);
  const subscribed = useRef(false);

  useEffect(() => {
    const res = api?.resource;
    if (!res) return undefined;
    let alive = true;
    const off = res.onSample((s) => {
      if (!alive) return;
      setSample(s);
      setHistory((h) => [...h, { t: s.t, appCpu: s.app.cpu, appMem: s.app.mem, agentsCpu: s.agentsCpu, agentsMem: s.agentsMem }].slice(-MAX_POINTS));
    });
    const on = async () => {
      if (subscribed.current || document.hidden) return;
      subscribed.current = true;
      try {
        const r = await res.subscribe();
        if (alive && r?.ok) {
          if (r.history?.length) setHistory(r.history.slice(-MAX_POINTS));
          if (r.last) setSample(r.last);
        }
      } catch { subscribed.current = false; }
    };
    const offSub = () => { if (!subscribed.current) return; subscribed.current = false; res.unsubscribe().catch(() => {}); };
    const onVis = () => (document.hidden ? offSub() : on());
    document.addEventListener('visibilitychange', onVis);
    on();
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVis);
      off();
      offSub();
    };
  }, [api]);

  const titleOf = useMemo(() => {
    const m = new Map(sessions.map((s) => [s.id, s.title || 'Chat 1']));
    return (id) => m.get(id) || id;
  }, [sessions]);
  const projOf = useMemo(() => new Map(sessions.map((s) => [s.id, s.projectPath || ''])), [sessions]);

  const groups = useMemo(() => {
    if (!sample) return [];
    const g = new Map();
    for (const a of sample.agents) {
      if (!g.has(a.sessionId)) g.set(a.sessionId, []);
      g.get(a.sessionId).push(a);
    }
    return [...g.entries()].sort((a, b) => (a[0] === activeId ? -1 : b[0] === activeId ? 1 : 0));
  }, [sample, activeId]);

  const tokenSessions = sample ? Object.entries(sample.tokens || {}).filter(([, t]) => t.totalTokens > 0) : [];
  const last = history[history.length - 1];

  return (
    <div className="flex-1 flex flex-col min-h-0 p-5 gap-4 overflow-y-auto" dir="auto">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="text-text-dim hover:text-text" aria-label="back"><ArrowLeft size={18} /></button>
        <h2 className="text-lg font-semibold text-text">مصرف منابع <span className="text-text-dim text-[12px] font-normal" dir="ltr">Resource usage</span></h2>
      </div>

      {sample?.queryFailed && (
        <div className="flex items-center gap-2 text-[12px] text-warning bg-warning/10 border border-warning/30 rounded-lg px-3 py-2">
          <AlertTriangle size={14} /> اطلاعات پردازش‌های ایجنت در دسترس نیست (کوئری سیستم شکست خورد).
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <Card icon={<Cpu size={13} />} title="CPU اپ" value={`${(sample?.app.cpu ?? 0).toFixed(1)}%`} sub={`ایجنت‌ها: ${(sample?.agentsCpu ?? 0).toFixed(1)}%`} values={history.map((h) => h.appCpu)} color="#f59e0b" max={100} />
        <Card icon={<MemoryStick size={13} />} title="حافظه اپ" value={fmtMem(sample?.app.mem)} sub={`ایجنت‌ها: ${fmtMem(sample?.agentsMem)}`} values={history.map((h) => h.appMem)} color="#f59e0b" />
      </div>

      <section className="rounded-xl bg-black/20 border border-line p-4">
        <h3 className="text-[13px] font-semibold text-text mb-2">پردازش‌های ایجنت (بر اساس چت)</h3>
        {!sample ? (
          <p className="text-[12px] text-text-dim">در حال جمع‌آوری…</p>
        ) : groups.length === 0 ? (
          <p className="text-[12px] text-text-dim">هیچ ایجنتی در حال اجرا نیست.</p>
        ) : groups.map(([sid, rows]) => (
          <div key={sid} className="mb-3 last:mb-0">
            <div className="text-[12px] text-accent mb-1" dir={dirOf(titleOf(sid))}>
              {titleOf(sid)}{sid === activeId ? ' •' : ''} <span className="text-text-dim" dir="ltr">{projOf.get(sid)}</span>
            </div>
            <table className="w-full text-[12px] text-text" dir="ltr">
              <thead><tr className="text-text-dim text-left"><th className="font-normal py-0.5">Agent</th><th className="font-normal">Task</th><th className="font-normal text-right">PID</th><th className="font-normal text-right">Procs</th><th className="font-normal text-right">CPU</th><th className="font-normal text-right">Mem</th></tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={`${a.pid}`} className="border-t border-line">
                    <td className="py-0.5">{a.agent}{a.runtime === 'codex' ? ' (codex)' : ''}</td>
                    <td className="text-text-dim">{a.extra ? (a.taskId || '').slice(0, 6) : 'main'}</td>
                    <td className="text-right text-text-dim">{a.pid}</td>
                    <td className="text-right">{a.procs}</td>
                    <td className="text-right">{a.cpu.toFixed(1)}%</td>
                    <td className="text-right">{fmtMem(a.mem)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </section>

      <section className="rounded-xl bg-black/20 border border-line p-4">
        <h3 className="text-[13px] font-semibold text-text mb-2 flex items-center gap-1.5"><Coins size={14} /> توکن‌ها</h3>
        {tokenSessions.length === 0 ? (
          <p className="text-[12px] text-text-dim">هنوز مصرف توکنی ثبت نشده.</p>
        ) : tokenSessions.map(([sid, t]) => {
          const per = Object.keys(t.perAgentTokens || {}).length ? Object.entries(t.perAgentTokens).map(([k, v]) => [k, sumTok(v)]) : Object.entries(t.perAgent || {});
          return (
            <div key={sid} className="mb-3 last:mb-0">
              <div className="flex items-center justify-between text-[12px] mb-1">
                <span className="text-accent" dir={dirOf(titleOf(sid))}>{titleOf(sid)}</span>
                <span className="text-text-dim" dir="ltr">{fmtTok(t.contextTokens ?? t.totalTokens)} / {fmtTok(t.budgetLimit)} ({t.percentOfBudget}%) · used {fmtTok(t.totalTokens)}{t.hasRealUsage && t.totalCostUsd > 0 ? ` · $${t.totalCostUsd.toFixed(2)}` : ''}</span>
              </div>
              <div className="h-1.5 rounded-full bg-white/10 overflow-hidden mb-1.5"><div className="h-full bg-accent" style={{ width: `${Math.min(100, t.percentOfBudget || 0)}%` }} /></div>
              <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-text-dim" dir="ltr">
                {per.sort((a, b) => b[1] - a[1]).map(([k, v]) => <span key={k}>{k}: {fmtTok(v)}</span>)}
              </div>
            </div>
          );
        })}
      </section>
      {last && <p className="text-[11px] text-text-dim">هر ۲ ثانیه به‌روز می‌شود؛ با بستن پنل نمونه‌برداری متوقف می‌شود.</p>}
    </div>
  );
}
