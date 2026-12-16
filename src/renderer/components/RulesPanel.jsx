import React, { useEffect, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import { ArrowLeft, Globe, FolderOpen, Plus, Trash2, Save, Eye, Pencil, ScrollText, AlertTriangle, Loader2 } from 'lucide-react';

/**
 * Rules manager: company-wide rules (shared by every project) and rules of the current project, each a markdown file.
 * The user edits directly here; aminDamon can only propose changes (approved in RulesProposalModal);
 * other agents never write. Props: { api, session, rules: { global, project }, onRules(rules), onBack }
 */
const SCOPES = {
  global: { label: 'Company rules', hint: 'apply to every project', Icon: Globe, color: '#f59e0b' },
  project: { label: 'Project rules', hint: 'only this project', Icon: FolderOpen, color: '#f59e0b' },
};
const keyOf = (r) => `${r.scope}:${r.id}`;

export default function RulesPanel({ api, session, rules, onRules, onBack }) {
  const projectPath = session.projectPath;
  const all = useMemo(() => [...rules.global, ...rules.project], [rules]);
  const [sel, setSel] = useState(null); // { scope, id } of an existing rule, or { scope, id: null } for a new one
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const current = sel && sel.id ? all.find((r) => r.scope === sel.scope && r.id === sel.id) || null : null;
  const dirty = sel ? (current ? name !== current.name || body !== current.body : !!(name.trim() || body.trim())) : false;

  // The selected rule vanished (deleted elsewhere, or aminDamon's change was approved): leave the editor.
  useEffect(() => { if (sel && sel.id && !current) { setSel(null); setName(''); setBody(''); } }, [sel, current]);
  // An approved change from aminDamon updates the open rule when nothing is being edited.
  useEffect(() => {
    if (current && !dirty) { setName(current.name); setBody(current.body); }
  }, [current && current.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const leave = () => !dirty || window.confirm('Discard unsaved changes to this rule?');
  const open = (r) => { if (!leave()) return; setSel({ scope: r.scope, id: r.id }); setName(r.name); setBody(r.body); setPreview(false); setError(''); };
  const create = (scope) => { if (!leave()) return; setSel({ scope, id: null }); setName(''); setBody(''); setPreview(false); setError(''); };

  const mutate = async (payload) => {
    setBusy(true); setError('');
    try {
      const r = await api.rules.mutate({ projectPath, ...payload });
      if (r?.rules) onRules(r.rules);
      if (!r?.ok) setError(r?.error || 'The change was not saved.');
      return r;
    } catch (e) {
      setError(e?.message || 'The change was not saved.');
      return null;
    } finally { setBusy(false); }
  };

  const save = async () => {
    if (!sel || !name.trim()) { setError('Give the rule a name.'); return; }
    const r = sel.id
      ? await mutate({ action: 'update', scope: sel.scope, id: sel.id, data: { name, body } })
      : await mutate({ action: 'create', scope: sel.scope, data: { name, body } });
    if (r?.ok && r.result) { setSel({ scope: sel.scope, id: r.result.id }); setName(r.result.name); setBody(r.result.body); }
  };
  const remove = async () => {
    if (!current || !window.confirm(`Delete the rule “${current.name}”? This cannot be undone.`)) return;
    const r = await mutate({ action: 'delete', scope: current.scope, id: current.id });
    if (r?.ok) { setSel(null); setName(''); setBody(''); }
  };

  const back = () => { if (leave()) onBack(); };
  const meta = sel ? SCOPES[sel.scope] : null;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-bg">
      <div className="flex items-center gap-3 px-5 pt-10 max-md:px-3 max-md:pt-3 pb-3 border-b border-white/[0.06]">
        <button onClick={back} className="w-8 h-8 max-md:w-11 max-md:h-11 rounded-lg flex items-center justify-center text-text-dim hover:text-text hover:bg-white/[0.07]" title="Back to the studio"><ArrowLeft size={16} /></button>
        <ScrollText size={18} className="text-accent" />
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-text">Rules</div>
          <div className="text-[11px] text-text-dim">Markdown files the team follows. Attach them to a task from the chat box. Only you and (with your approval) aminDamon can change them; all other agents just read them.</div>
        </div>
      </div>

      <div className="flex flex-1 min-h-0">
        {/* file list */}
        <div className={`${sel ? 'max-md:hidden' : ''} w-[260px] max-md:w-full shrink-0 border-r border-white/[0.06] overflow-y-auto p-3 space-y-4`}>
          {Object.entries(SCOPES).map(([scope, S]) => (
            <div key={scope}>
              <div className="flex items-center gap-1.5 mb-1.5">
                <S.Icon size={13} style={{ color: S.color }} />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: S.color }}>{S.label}</div>
                  <div className="text-[10px] text-text-dim">{S.hint}</div>
                </div>
                <button onClick={() => create(scope)} title={`New ${S.label.toLowerCase()} file`} className="w-6 h-6 rounded-md flex items-center justify-center text-text-dim hover:text-text hover:bg-white/[0.08]"><Plus size={14} /></button>
              </div>
              {rules[scope].length === 0 && <div className="px-2 py-1.5 text-[11.5px] text-text-mute">No rules yet.</div>}
              {rules[scope].map((r) => {
                const on = sel && sel.id === r.id && sel.scope === r.scope;
                return (
                  <button key={keyOf(r)} onClick={() => open(r)} dir="auto" className={`w-full text-left px-2 py-1.5 rounded-md text-[12.5px] truncate transition-colors ${on ? 'bg-white/[0.09] text-text' : 'text-text-dim hover:bg-white/[0.05]'}`} title={r.name}>
                    {r.name}
                  </button>
                );
              })}
              {sel && !sel.id && sel.scope === scope && <div className="px-2 py-1.5 rounded-md text-[12.5px] bg-white/[0.09] text-text-dim italic">New file…</div>}
            </div>
          ))}
        </div>

        {/* editor */}
        <div className={`${sel ? '' : 'max-md:hidden'} flex-1 min-w-0 flex flex-col`}>
          {!sel ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-text-dim text-center px-8">
              <ScrollText size={30} className="text-accent/60" />
              <div className="text-[14px] text-text-dim">Pick a rule or create a new one</div>
              <div className="text-[12px] max-w-md">Company rules are shared by all projects; project rules belong to “{projectPath.split(/[\\/]/).filter(Boolean).pop()}”. Use the paperclip next to the chat box to attach rules to a task.</div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 px-5 max-md:px-3 py-3 border-b border-white/[0.06]">
                <button onClick={() => { if (leave()) setSel(null); }} className="md:hidden w-11 h-11 rounded-lg flex items-center justify-center text-text-dim hover:text-text hover:bg-white/[0.07]" aria-label="Back to the rules list"><ArrowLeft size={16} /></button>
                <span className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border" style={{ color: meta.color, borderColor: `${meta.color}55` }}><meta.Icon size={11} />{sel.scope === 'global' ? 'Company' : 'Project'}</span>
                <input
                  value={name} onChange={(e) => setName(e.target.value)} dir="auto" maxLength={80} placeholder="File name, e.g. coding-style.md"
                  className="flex-1 min-w-[10rem] bg-bg border border-border focus:border-accent outline-none rounded-lg px-3 py-1.5 text-[13px] text-text"
                />
                <button onClick={() => setPreview((v) => !v)} className="h-8 max-md:h-11 px-2.5 rounded-lg flex items-center gap-1.5 text-[12px] text-text-dim hover:text-text hover:bg-white/[0.07]">{preview ? <><Pencil size={13} />Edit</> : <><Eye size={13} />Preview</>}</button>
                {current && <button onClick={remove} disabled={busy} title="Delete this rule" className="w-8 h-8 max-md:w-11 max-md:h-11 rounded-lg flex items-center justify-center text-error hover:bg-error/10 disabled:opacity-40"><Trash2 size={15} /></button>}
                <button onClick={save} disabled={busy || !dirty} className="h-8 max-md:h-11 px-3 rounded-lg flex items-center gap-1.5 text-[12.5px] font-medium text-black disabled:opacity-40" style={{ background: '#10b981' }}>
                  {busy ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}Save
                </button>
              </div>
              {error && <div className="mx-5 mt-3 flex items-center gap-2 rounded-lg border border-error/30 bg-error/[0.07] px-3 py-2 text-[12px] text-error"><AlertTriangle size={13} />{error}</div>}
              <div className="flex-1 min-h-0 p-5">
                {preview ? (
                  <div dir="auto" className="md h-full overflow-y-auto rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-3 text-[14px] text-text select-text"><Markdown>{body || '*Empty*'}</Markdown></div>
                ) : (
                  <textarea
                    value={body} onChange={(e) => setBody(e.target.value)} dir="auto" maxLength={20000} spellCheck={false}
                    placeholder="Write the rule in Markdown…"
                    className="w-full h-full resize-none rounded-xl border border-border focus:border-accent outline-none bg-bg px-4 py-3 font-mono text-[13px] leading-relaxed text-text"
                  />
                )}
              </div>
              <div className="px-5 pb-3 text-[11px] text-text-mute">{body.length.toLocaleString()} / 20,000 characters{current ? ` · by ${current.createdBy}` : ''}</div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
