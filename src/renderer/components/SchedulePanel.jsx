import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { CalendarClock, ChevronDown, ChevronRight, Plus, Trash2, Loader2, AlertTriangle, Check, X } from 'lucide-react';

const pad = (n) => String(n).padStart(2, '0');
const localInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmt = (ms) => (ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

function describe(s) {
  if (s.kind === 'once') return 'Once';
  if (s.kind === 'daily') return `Daily at ${s.time}`;
  const m = s.everyMinutes;
  return m % 1440 === 0 ? `Every ${m / 1440} d` : m % 60 === 0 ? `Every ${m / 60} h` : `Every ${m} min`;
}

const field = 'w-full rounded-md bg-bg border border-border px-2 py-1 text-[12px] text-text outline-none focus:border-accent';

function AddForm({ sessionId, api, onDone }) {
  const [kind, setKind] = useState('once');
  const [prompt, setPrompt] = useState('');
  const [title, setTitle] = useState('');
  const [runAt, setRunAt] = useState(localInput(Date.now() + 3600000));
  const [unit, setUnit] = useState('60'); // minutes per unit
  const [amount, setAmount] = useState('1');
  const [time, setTime] = useState('09:00');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setErr('');
    const data = { sessionId, kind, prompt, title };
    if (kind === 'once') data.runAt = new Date(runAt).getTime();
    else if (kind === 'interval') data.everyMinutes = Math.floor(Number(amount) * Number(unit));
    else data.time = time;
    setSaving(true);
    try {
      const r = await api.create(data);
      if (!r?.ok) setErr(r?.error || 'Could not save.');
      else onDone();
    } catch (e) { setErr(e.message); }
    setSaving(false);
  };

  return (
    <div className="p-2.5 space-y-2 border-t border-white/[0.06]">
      <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" maxLength={80} />
      <textarea className={`${field} resize-none`} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Prompt to run…" maxLength={4000} />
      <div className="flex gap-1">
        {[['once', 'Once'], ['interval', 'Repeat'], ['daily', 'Daily']].map(([k, label]) => (
          <button key={k} onClick={() => setKind(k)} className={`flex-1 rounded-md py-1 text-[11px] border ${kind === k ? 'bg-accent/20 border-accent/40 text-accent' : 'border-white/[0.08] text-text-dim hover:text-text'}`}>{label}</button>
        ))}
      </div>
      {kind === 'once' && <input dir="ltr" type="datetime-local" className={field} value={runAt} onChange={(e) => setRunAt(e.target.value)} />}
      {kind === 'interval' && (
        <div dir="ltr" className="flex gap-1.5 items-center text-[12px] text-text-dim">
          Every
          <input type="number" min="1" className={`${field} w-16`} value={amount} onChange={(e) => setAmount(e.target.value)} />
          <select className={`${field} flex-1`} value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="1">minutes</option><option value="60">hours</option><option value="1440">days</option>
          </select>
        </div>
      )}
      {kind === 'daily' && <input dir="ltr" type="time" className={field} value={time} onChange={(e) => setTime(e.target.value)} />}
      {err && <div className="text-[11px] text-error">{err}</div>}
      <div className="flex gap-2 justify-end">
        <button onClick={onDone} className="px-2.5 py-1 rounded-md text-[11px] text-text-dim hover:text-text">Cancel</button>
        <button onClick={submit} disabled={saving || !prompt.trim()} className="px-3 py-1 rounded-md text-[11px] bg-accent/20 text-accent border border-accent/40 disabled:opacity-40">Save</button>
      </div>
    </div>
  );
}

/** Scheduled prompts of the active chat: add (once / repeat / daily), enable-disable, delete. */
export default function SchedulePanel({ sessionId }) {
  const api = typeof window !== 'undefined' ? window.damon?.schedule : null;
  const [items, setItems] = useState([]);
  const [collapsed, setCollapsed] = useState(true);
  const [adding, setAdding] = useState(false);

  const reload = useCallback(async () => {
    if (!api || !sessionId) { setItems([]); return; }
    try { const r = await api.list(sessionId); if (r?.ok) setItems(r.schedules); } catch { /* ignore */ }
  }, [api, sessionId]);

  useEffect(() => { setAdding(false); reload(); }, [reload]);
  useEffect(() => (api?.onChanged ? api.onChanged(() => reload()) : undefined), [api, reload]);

  if (!api || !sessionId) return null;
  const toggle = (s) => api.update(s.id, { enabled: !s.enabled }).then((r) => { if (r && r.ok === false) window.alert?.(r.error); reload(); });
  const remove = (s) => api.remove(s.id).then(reload);

  return (
    <div className="mx-3 mb-2 rounded-lg bg-white/[0.03] border border-white/[0.06] relative z-[2]">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <button onClick={() => setCollapsed((v) => !v)} className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-[12px] text-text">
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          <CalendarClock size={13} className="text-accent" />
          Schedule
          {items.length > 0 && <span className="min-w-[18px] h-[16px] px-1 rounded-full bg-accent/20 text-accent text-[10px] font-semibold flex items-center justify-center">{items.length}</span>}
        </button>
        <button onClick={() => { setCollapsed(false); setAdding(true); }} title="New scheduled prompt" className="text-text-dim hover:text-accent"><Plus size={14} /></button>
      </div>
      {!collapsed && (
        <>
          {adding && <AddForm sessionId={sessionId} api={api} onDone={() => { setAdding(false); reload(); }} />}
          {!adding && items.length === 0 && <div className="px-3 py-2 text-[11px] text-text-dim border-t border-white/[0.06]">No scheduled prompts. Press + to add one.</div>}
          {items.length > 0 && (
            <div className="max-h-64 overflow-y-auto border-t border-white/[0.06]">
              <AnimatePresence initial={false}>
                {items.map((s) => (
                  <motion.div key={s.id} layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="px-2.5 py-1.5 border-b border-white/[0.04] last:border-b-0">
                    <div className="flex items-center gap-2">
                      <button onClick={() => toggle(s)} title={s.enabled ? 'Disable' : 'Enable'} className={`w-7 h-4 rounded-full relative shrink-0 transition-colors ${s.enabled ? 'bg-accent/60' : 'bg-white/10'}`}>
                        <span className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${s.enabled ? 'left-3.5' : 'left-0.5'}`} />
                      </button>
                      <span className="flex-1 min-w-0 truncate text-[12px] text-text" title={s.prompt}>{s.title || s.prompt}</span>
                      {(s.running || s.lastStatus === 'running') && <Loader2 size={12} className="animate-spin text-accent shrink-0" />}
                      {s.lastStatus === 'ok' && <Check size={12} className="text-success shrink-0" title="Last run OK" />}
                      {(s.lastStatus === 'error' || s.lastStatus === 'interrupted') && <AlertTriangle size={12} className="text-error shrink-0" title={s.lastError || s.lastStatus} />}
                      <button onClick={() => remove(s)} title="Delete" className="text-text-mute hover:text-error shrink-0"><Trash2 size={12} /></button>
                    </div>
                    <div dir="ltr" className="mt-0.5 ml-9 text-[10.5px] text-text-dim">
                      {describe(s)} · {s.enabled && s.nextRunAt ? `next ${fmt(s.nextRunAt)}` : 'off'}{s.lastRunAt ? ` · last ${fmt(s.lastRunAt)}` : ''}
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          )}
        </>
      )}
    </div>
  );
}
