import React, { useState, useEffect, useCallback } from 'react';
import { Wand2, ChevronDown, ChevronRight, Plus, RefreshCw, ArrowLeftRight, Loader2, AlertTriangle } from 'lucide-react';

const field = 'w-full rounded-md bg-bg border border-border px-2 py-1 text-[12px] text-text outline-none focus:border-accent';
const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', agent: 'Agent' };

function Toggle({ on, disabled, onClick, title }) {
  return (
    <button onClick={onClick} disabled={disabled} title={title} role="switch" aria-checked={on}
      className={`relative w-7 h-4 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? 'bg-accent' : 'bg-white/20'}`}>
      <span className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${on ? 'left-3.5' : 'left-0.5'}`} />
    </button>
  );
}

function CreateForm({ projectPath, api, onDone }) {
  const [target, setTarget] = useState('claude');
  const [scope, setScope] = useState('user');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setErr(''); setSaving(true);
    const r = await api.create({ target, scope, projectPath, name: name.trim(), description, body });
    setSaving(false);
    if (r?.ok) onDone(); else setErr(r?.error || 'Failed');
  };
  return (
    <div className="mt-2 space-y-1.5 rounded-lg border border-white/[0.08] p-2">
      <div className="flex gap-1.5">
        <select value={target} onChange={(e) => setTarget(e.target.value)} className={field}><option value="claude">Claude Code</option><option value="codex">Codex</option></select>
        <select value={scope} onChange={(e) => setScope(e.target.value)} className={field}><option value="user">Global</option><option value="project" disabled={!projectPath}>Project</option></select>
      </div>
      <input dir="ltr" value={name} onChange={(e) => setName(e.target.value)} placeholder="skill-name" className={field} maxLength={64} />
      <input dir="auto" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="When should it be used?" className={field} maxLength={300} />
      <textarea dir="auto" value={body} onChange={(e) => setBody(e.target.value)} placeholder="Instructions…" rows={4} className={field + ' resize-y'} />
      {err && <div className="text-[11px] text-error">{err}</div>}
      <div className="flex justify-end gap-1.5">
        <button onClick={onDone} className="px-2 py-1 text-[11px] text-text-dim hover:text-text">Cancel</button>
        <button onClick={submit} disabled={saving || !name.trim() || !body.trim()} className="px-2.5 py-1 rounded-md text-[11px] bg-accent/20 text-accent disabled:opacity-40">{saving ? 'Saving…' : 'Create'}</button>
      </div>
    </div>
  );
}

export default function SkillsPanel({ session }) {
  const api = window.damon?.skills;
  const projectPath = session?.projectPath;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [busyKey, setBusyKey] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    const r = await api.list({ projectPath }).catch(() => null);
    setLoading(false);
    if (r?.ok) { setItems(r.result); setErr(''); } else setErr(r?.error || 'Could not load skills');
  }, [api, projectPath]);
  useEffect(() => { if (open) load(); }, [open, load]);

  if (!api) return null;
  const key = (i) => `${i.scope}:${i.provider}:${i.name}`;
  const run = async (i, fn) => {
    setBusyKey(key(i)); setErr('');
    const r = await fn().catch((e) => ({ ok: false, error: e.message }));
    setBusyKey('');
    if (!r?.ok) setErr(r?.error || 'Failed');
    await load();
  };
  const toggle = (i) => run(i, () => api.setEnabled({ provider: i.provider, scope: i.scope, projectPath, name: i.name, enabled: !i.enabled }));
  const sync = (i) => run(i, () => api.sync({ from: i.provider, to: i.provider === 'claude' ? 'codex' : 'claude', scope: i.scope, projectPath, name: i.name }));
  const hasOther = (i) => items.some((o) => o.scope === i.scope && o.name === i.name && o.provider !== i.provider);

  const groups = [['user', 'Global skills'], ['project', 'Project skills'], ['agent', 'Agent private skills']];
  return (
    <div className="px-3 py-1.5 border-t border-white/[0.06]">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-1.5 text-[12px] text-text-dim hover:text-accent">
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Wand2 size={13} /><span>Skills</span>
        {open && items.length > 0 && <span className="ml-1 text-[10px] opacity-70">{items.length}</span>}
        {open && <span className="flex-1" />}
        {open && (
          <>
            <span role="button" title="Refresh" onClick={(e) => { e.stopPropagation(); load(); }} className="p-0.5 hover:text-text">{loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}</span>
            <span role="button" title="New skill" onClick={(e) => { e.stopPropagation(); setAdding((v) => !v); }} className="p-0.5 hover:text-text"><Plus size={13} /></span>
          </>
        )}
      </button>
      {open && (
        <div className="mt-1.5 max-h-64 overflow-y-auto">
          {err && <div className="flex items-start gap-1 mb-1 text-[11px] text-error"><AlertTriangle size={12} className="mt-px shrink-0" />{err}</div>}
          {adding && <CreateForm projectPath={projectPath} api={api} onDone={() => { setAdding(false); load(); }} />}
          {!loading && items.length === 0 && !err && <div className="text-[11px] text-text-mute py-1">No skills found.</div>}
          {groups.map(([scope, label]) => {
            const list = items.filter((i) => i.scope === scope);
            if (!list.length) return null;
            return (
              <div key={scope} className="mb-1.5">
                <div className="py-1 text-[10px] uppercase tracking-wider text-text-dim">{label}</div>
                {list.map((i) => (
                  <div key={key(i) + (i.owner || '')} className={`flex items-center gap-2 py-1 ${i.enabled ? '' : 'opacity-60'}`} title={i.description || i.dir}>
                    <span dir="auto" className="flex-1 min-w-0 truncate text-[12px] text-text">{i.name}</span>
                    <span className="text-[9px] px-1.5 py-px rounded-full border border-border text-text-dim">
                      {i.provider === 'agent' ? i.owner : PROVIDER_LABEL[i.provider]}{i.legacy ? ' · legacy' : ''}
                    </span>
                    {i.provider !== 'agent' && (
                      <>
                        <button onClick={() => sync(i)} disabled={busyKey === key(i) || hasOther(i)} title={hasOther(i) ? 'Already exists in the other tool' : `Copy to ${i.provider === 'claude' ? 'Codex' : 'Claude Code'}`} className="text-text-dim hover:text-accent disabled:opacity-30"><ArrowLeftRight size={12} /></button>
                        {i.provider === 'claude'
                          ? <Toggle on={i.enabled} disabled={busyKey === key(i)} onClick={() => toggle(i)} title={i.enabled ? 'Turn off (moves to skills.disabled)' : 'Turn on'} />
                          : <span className="w-7 shrink-0" title="Codex skills cannot be turned off from here" />}
                      </>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
