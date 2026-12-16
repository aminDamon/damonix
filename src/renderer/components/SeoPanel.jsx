import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft, Search, Settings, FileText, Zap, Smartphone, BookOpen, Code, ChevronDown,
  Play, Loader2, CheckCircle2, AlertTriangle, XCircle, Clock, Hand, X, Save,
  ShieldCheck, Link, MapPin, Globe, MessageSquare, Sparkles, BarChart3,
} from 'lucide-react';

const EMERALD = '#10b981';
const CATEGORY_ICONS = {
  settings: Settings, 'file-text': FileText, zap: Zap, smartphone: Smartphone, 'book-open': BookOpen, code: Code,
  'shield-check': ShieldCheck, link: Link, 'map-pin': MapPin, globe: Globe,
  'message-square': MessageSquare, sparkles: Sparkles, 'bar-chart': BarChart3,
};

const STATUS = {
  done: { Icon: CheckCircle2, color: '#10b981', label: 'Done' },
  warning: { Icon: AlertTriangle, color: '#f59e0b', label: 'Warning' },
  error: { Icon: XCircle, color: '#ef4444', label: 'Error' },
  manual: { Icon: Hand, color: '#3b82f6', label: 'Manual step' },
  pending: { Icon: Clock, color: '#8c8c8a', label: 'Pending' },
};
const PRIORITY = { high: '#ef4444', medium: '#f59e0b', low: '#8c8c8a' };

const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

function ProgressRing({ done, total, size = 44 }) {
  const stroke = 4;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const ratio = total ? done / total : 0;
  const color = ratio >= 0.75 ? '#10b981' : ratio >= 0.4 ? '#f59e0b' : '#ef4444';
  return (
    <svg width={size} height={size} className="shrink-0 -rotate-90">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={stroke} />
      <motion.circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={c} initial={false} animate={{ strokeDashoffset: c * (1 - ratio) }} transition={{ duration: 0.5 }}
      />
    </svg>
  );
}

function ServerConfigModal({ open, initial, onSave, onClose }) {
  const [form, setForm] = useState({ siteUrl: '', sshHost: '', sshUser: '', sshKeyPath: '' });
  useEffect(() => { if (open) setForm({ siteUrl: '', sshHost: '', sshUser: '', sshKeyPath: '', ...(initial || {}) }); }, [open, initial]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const field = 'w-full rounded-lg bg-bg border border-border px-3 py-2 text-[13px] text-text placeholder:text-text-mute focus:outline-none focus:border-accent';
  const lab = 'block text-[11px] uppercase tracking-[0.15em] text-text-dim mb-1';
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div
            className="w-[420px] max-w-[92vw] rounded-2xl bg-surface border border-line p-5 shadow-2xl"
            initial={{ scale: 0.95, y: 10 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, y: 10 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[15px] font-semibold text-text">Server connection</h3>
              <button onClick={onClose} className="text-text-mute hover:text-text" aria-label="close"><X size={18} /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className={lab}>Site URL (optional)</label>
                <input dir="ltr" className={field} placeholder="https://mysite.com" value={form.siteUrl} onChange={set('siteUrl')} />
              </div>
              <div>
                <label className={lab}>SSH server address (optional)</label>
                <input dir="ltr" className={field} placeholder="203.0.113.10" value={form.sshHost} onChange={set('sshHost')} />
              </div>
              <div>
                <label className={lab}>SSH User</label>
                <input dir="ltr" className={field} placeholder="root" value={form.sshUser} onChange={set('sshUser')} />
              </div>
              <div>
                <label className={lab}>SSH Key Path</label>
                <input dir="ltr" className={field} placeholder="C:\Users\me\.ssh\id_ed25519" value={form.sshKeyPath} onChange={set('sshKeyPath')} />
              </div>
            </div>
            <p className="mt-3 text-[11px] text-text-mute">Only the key's file path is stored, never its contents.</p>
            <button
              onClick={() => onSave(form)}
              className="mt-4 w-full flex items-center justify-center gap-2 rounded-lg py-2 text-[13px] font-medium text-black"
              style={{ background: EMERALD }}
            >
              <Save size={15} /> Save
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function ItemRow({ item, running, canRun, onRun, selected, onToggle }) {
  const [open, setOpen] = useState(false);
  const st = STATUS[item.status] || STATUS.pending;
  const hasDetail = !!(item.finding || item.action);
  return (
    <div className={`rounded-lg border ${selected ? 'bg-success/[0.06] border-success/30' : 'bg-white/[0.02] border-white/[0.05]'}`}>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <input
          type="checkbox"
          checked={!!selected}
          onChange={onToggle}
          disabled={running}
          className="shrink-0 w-4 h-4 cursor-pointer"
          style={{ accentColor: EMERALD }}
          aria-label="select item"
        />
        {running ? <Loader2 size={17} className="animate-spin shrink-0" style={{ color: EMERALD }} /> : <st.Icon size={17} className="shrink-0" style={{ color: st.color }} />}
        <button
          className="flex-1 min-w-0 text-left"
          onClick={() => hasDetail && setOpen((o) => !o)}
          style={{ cursor: hasDetail ? 'pointer' : 'default' }}
        >
          <span dir="auto" className="block text-[13px] text-text truncate">{item.label}</span>
        </button>
        {item.custom && <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-text-dim">custom</span>}
        <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded" style={{ color: PRIORITY[item.priority], background: `${PRIORITY[item.priority]}1f` }}>{item.priority}</span>
        <button
          onClick={onRun}
          disabled={running || !canRun}
          title={canRun ? 'Run with the seo agent' : 'Select a session first'}
          className="flex items-center gap-1 text-[12px] rounded-md px-2 py-1 border disabled:opacity-40 disabled:cursor-not-allowed hover:bg-success/10"
          style={{ color: EMERALD, borderColor: `${EMERALD}55` }}
        >
          <Play size={12} /> {item.status === 'pending' ? 'Run' : 'Re-run'}
        </button>
      </div>
      <AnimatePresence initial={false}>
        {open && hasDetail && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="px-3 pb-3 pl-[44px] space-y-1.5 text-[12px]">
              <div className="flex items-center gap-2">
                <span style={{ color: st.color }}>{st.label}</span>
                {item.updatedAt && <span className="text-text-mute">{new Date(item.updatedAt).toLocaleString()}</span>}
              </div>
              {item.finding && <p dir="auto" className="text-text-dim whitespace-pre-wrap"><span className="text-text-mute">Finding: </span>{item.finding}</p>}
              {item.action && <p dir="auto" className="text-text-dim whitespace-pre-wrap"><span className="text-text-mute">Action: </span>{item.action}</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function SeoPanel({ api, session, onBack }) {
  const projectPath = session?.projectPath;
  const [checklist, setChecklist] = useState([]);
  const [stats, setStats] = useState({ total: 0, done: 0, warning: 0, error: 0, pending: 0, manual: 0 });
  const [openCats, setOpenCats] = useState({ technical: true });
  const [running, setRunning] = useState({});
  const [errorMsg, setErrorMsg] = useState('');
  const [serverOpen, setServerOpen] = useState(false);
  const [server, setServer] = useState(null);

  const reload = useCallback(async () => {
    if (!projectPath) return;
    const [c, s] = await Promise.all([api.seo.getChecklist(projectPath), api.seo.getStats(projectPath)]);
    setChecklist(c || []);
    if (s) setStats(s);
  }, [api, projectPath]);

  useEffect(() => {
    setChecklist([]);
    if (!projectPath) return undefined;
    reload();
    api.seo.getServerConfig(projectPath).then(setServer).catch(() => {});
    const off = api.seo.onItemUpdated?.((d) => { if (d.projectPath === projectPath) reload(); });
    return () => { if (typeof off === 'function') off(); };
  }, [api, projectPath, reload]);

  const run = async (itemId) => {
    setErrorMsg('');
    setRunning((r) => ({ ...r, [itemId]: true }));
    try {
      const r = await api.seo.runItem({ sessionId: session.id, projectPath, itemId });
      if (r && r.ok === false) setErrorMsg(r.error || 'The seo agent failed.');
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setRunning((r) => { const n = { ...r }; delete n[itemId]; return n; });
      reload();
    }
  };

  const [selected, setSelected] = useState({});
  const [batchRunning, setBatchRunning] = useState(false);
  const selectedIds = useMemo(() => Object.keys(selected).filter((k) => selected[k]), [selected]);

  useEffect(() => { setSelected({}); }, [projectPath]);

  const toggleItem = (id) => setSelected((s) => ({ ...s, [id]: !s[id] }));
  const toggleCat = (cat) => {
    const ids = cat.items.map((i) => i.id);
    const allOn = ids.every((id) => selected[id]);
    setSelected((s) => {
      const n = { ...s };
      ids.forEach((id) => { n[id] = !allOn; });
      return n;
    });
  };
  const selectUnresolved = () => {
    const n = {};
    checklist.forEach((c) => c.items.forEach((i) => { if (i.status !== 'done') n[i.id] = true; }));
    setSelected(n);
  };

  const runSelected = async () => {
    const ids = [...selectedIds];
    if (!ids.length || batchRunning) return;
    setBatchRunning(true);
    for (const id of ids) {
      await run(id);
      setSelected((s) => ({ ...s, [id]: false }));
    }
    setBatchRunning(false);
  };

  const saveServer = async (config) => {
    const saved = await api.seo.saveServerConfig({ projectPath, config });
    setServer(saved);
    setServerOpen(false);
  };

  const catStats = useMemo(
    () => Object.fromEntries(checklist.map((c) => [c.id, { done: c.items.filter((i) => i.status === 'done').length, total: c.items.length }])),
    [checklist]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 pt-9 max-md:pt-2">
      <header className="flex items-center gap-4 px-6 py-4 border-b border-white/[0.06]">
        <button onClick={onBack} className="flex items-center gap-1.5 text-[13px] text-text-dim hover:text-text transition-colors">
          <ArrowLeft size={16} /> Back
        </button>
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: `${EMERALD}22`, boxShadow: `0 0 18px ${EMERALD}33` }}>
            <Search size={19} style={{ color: EMERALD }} />
          </div>
          <div className="min-w-0 leading-tight">
            <h1 className="text-[17px] font-semibold text-text">SEO Specialist</h1>
            <div className="text-[12px] text-text-dim truncate" title={projectPath}>{projectPath ? folderName(projectPath) : 'No project selected'}</div>
          </div>
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-3">
          <div className="relative">
            <ProgressRing done={stats.done} total={stats.total} />
            <span className="absolute inset-0 flex items-center justify-center text-[10px] font-semibold text-text">
              {stats.total ? Math.round((stats.done / stats.total) * 100) : 0}%
            </span>
          </div>
          <div className="text-[12px] leading-tight">
            <div className="text-text font-medium">{stats.done}/{stats.total} completed</div>
            <div className="text-text-mute">{stats.warning} warn · {stats.error} err · {stats.manual} manual</div>
          </div>
        </div>
        <button
          onClick={() => setServerOpen(true)}
          disabled={!projectPath}
          title="Server config"
          className="relative p-2 rounded-lg text-text-dim hover:text-text hover:bg-white/5 disabled:opacity-40"
        >
          <Settings size={18} />
          {server && <span className="absolute top-1 right-1 w-2 h-2 rounded-full" style={{ background: EMERALD }} />}
        </button>
      </header>

      {errorMsg && (
        <div className="mx-6 mt-3 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-[12px] text-error flex items-center gap-2">
          <XCircle size={14} /> <span className="flex-1">{errorMsg}</span>
          <button onClick={() => setErrorMsg('')} aria-label="dismiss"><X size={14} /></button>
        </div>
      )}

      {projectPath && (
        <div className="flex items-center gap-3 px-6 py-2.5 border-b border-white/[0.06] text-[12px]">
          <button onClick={selectUnresolved} disabled={batchRunning} className="px-2.5 py-1 rounded-md border border-line text-text-dim hover:bg-white/5 disabled:opacity-40">
            Select all unresolved
          </button>
          <button onClick={() => setSelected({})} disabled={batchRunning || !selectedIds.length} className="px-2.5 py-1 rounded-md border border-line text-text-dim hover:bg-white/5 disabled:opacity-40">
            Clear
          </button>
          <span className="text-text-mute">{selectedIds.length} selected</span>
          <div className="flex-1" />
          <button
            onClick={runSelected}
            disabled={!session || batchRunning || !selectedIds.length}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium text-black disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ background: EMERALD }}
          >
            {batchRunning ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            Run selected ({selectedIds.length})
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
        {!projectPath &&<div className="text-text-mute text-[13px]">Open a session to use the SEO checklist.</div>}
        {checklist.map((cat) => {
          const Icon = CATEGORY_ICONS[cat.icon] || Search;
          const cs = catStats[cat.id] || { done: 0, total: 0 };
          const isOpen = !!openCats[cat.id];
          return (
            <section key={cat.id} className="rounded-xl border border-white/[0.07] bg-white/[0.02]">
              <div className="flex items-center">
              <input
                type="checkbox"
                checked={cat.items.length > 0 && cat.items.every((i) => selected[i.id])}
                ref={(el) => { if (el) el.indeterminate = cat.items.some((i) => selected[i.id]) && !cat.items.every((i) => selected[i.id]); }}
                onChange={() => toggleCat(cat)}
                disabled={batchRunning}
                className="ml-4 w-4 h-4 shrink-0 cursor-pointer"
                style={{ accentColor: EMERALD }}
                aria-label="select category"
              />
              <button
                onClick={() => setOpenCats((o) => ({ ...o, [cat.id]: !o[cat.id] }))}
                className="flex-1 min-w-0 flex items-center gap-3 px-4 py-3 text-left"
              >
                <Icon size={18} style={{ color: EMERALD }} />
                <span className="text-[14px] font-medium text-text">{cat.label}</span>
                <span className="text-[12px] text-text-mute">{cs.done}/{cs.total}</span>
                <div className="flex-1 h-1 mx-2 rounded-full bg-white/[0.06] overflow-hidden">
                  <motion.div className="h-full rounded-full" style={{ background: EMERALD }} initial={false} animate={{ width: `${cs.total ? (cs.done / cs.total) * 100 : 0}%` }} />
                </div>
                <ChevronDown size={16} className={`text-text-mute transition-transform ${isOpen ? 'rotate-180' : ''}`} />
              </button>
              </div>
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                    <div className="px-3 pb-3 space-y-1.5">
                      {cat.items.map((it) => (
                        <ItemRow key={it.id} item={it} running={!!running[it.id]} canRun={!!session} onRun={() => run(it.id)} selected={!!selected[it.id]} onToggle={() => toggleItem(it.id)} />
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </section>
          );
        })}
      </div>

      <ServerConfigModal open={serverOpen} initial={server} onSave={saveServer} onClose={() => setServerOpen(false)} />
    </div>
  );
}
