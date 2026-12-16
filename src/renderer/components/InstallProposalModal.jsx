import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { PackagePlus, Server, Sparkles, Check, X, AlertTriangle, ShieldCheck } from 'lucide-react';

/* aminDamon wants to install a skill / MCP server. Nothing is fetched or written until the user approves here. */

const KINDS = {
  mcp: { Icon: Server, label: 'MCP server', color: '#f59e0b' },
  skill: { Icon: Sparkles, label: 'Skill', color: '#f59e0b' },
};

function Row({ label, children }) {
  return (
    <div className="flex gap-2 text-[12.5px]">
      <span className="w-[68px] shrink-0 text-text-mute">{label}</span>
      <div className="min-w-0 flex-1 text-text-dim">{children}</div>
    </div>
  );
}

const sourceLabel = (choice) => `${choice.source} · ${choice.version}${choice.subdir ? ` · ${choice.subdir}` : ''}`;
const scopeLabel = (scope) => scope === 'agent-account' ? 'This employee in all projects (account)' : 'This employee in the active project';

export default function InstallProposalModal({ request, onAnswer, inline = false }) {
  const [ok, setOk] = useState({});
  const [allow, setAllow] = useState({});
  const [selections, setSelections] = useState({});
  const [keys, setKeys] = useState({}); // { recordId: { KEY: value } } typed for an MCP server; sent only with the approval
  useEffect(() => { setOk({}); setAllow({}); setSelections({}); setKeys({}); }, [request]);
  if (!request) return null;
  const { agent, proposals } = request;
  const set = (id, v) => setOk((o) => ({ ...o, [id]: v }));
  const optionsFor = (p) => {
    if (!p.choices) return { selected: p };
    const employees = [...new Set(p.choices.map((choice) => choice.agents[0]))];
    const employee = selections[p.id]?.employee ?? (employees.length === 1 ? employees[0] : '');
    const scope = selections[p.id]?.scope || 'agent-project';
    const group = p.choices.filter((choice) => choice.agents[0] === employee);
    const sources = group.filter((choice) => choice.scope === scope);
    const selected = sources.length === 1 ? sources[0] : sources.find((choice) => choice.id === selections[p.id]?.source);
    return { employees, employee, scope, group, sources, selected };
  };
  const update = (id, key, value) => {
    setSelections((prev) => ({ ...prev, [id]: {
      ...prev[id], ...(key === 'employee' ? { scope: 'agent-project' } : {}),
      ...(key !== 'source' ? { source: '' } : {}), [key]: value,
    } }));
    set(id, false);
    setAllow((prev) => ({ ...prev, [id]: false }));
  };
  const chosen = proposals.flatMap((p) => {
    const { selected } = optionsFor(p);
    return ok[p.id] && selected && (selected.allowlisted || allow[p.id]) ? [{ p, selected }] : [];
  });
  const selectStyle = 'w-full rounded-md border border-line bg-surface px-2 py-1 text-text';

  const card = (
      <div className={`flex max-w-full flex-col rounded-2xl border border-line bg-surface ${inline ? 'mt-2' : 'max-h-[88vh] w-[620px] shadow-2xl'}`}>
        <div className="flex items-start gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15"><PackagePlus size={21} className="text-accent" /></div>
          <div>
            <h3 className="text-[15px] font-semibold text-text">{inline ? 'Skills suggested for this task' : <><span className="text-accent">{agent}</span> proposed {proposals.length > 1 ? `${proposals.length} installations` : 'an installation'}</>}</h3>
            <p className="mt-0.5 text-[12px] text-text-mute">Downloads start after approval. Package scripts are disabled.</p>
          </div>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {proposals.map((p) => {
            const K = KINDS[p.kind] || KINDS.mcp;
            const on = !!ok[p.id];
            const { employees, employee, scope, group, sources, selected } = optionsFor(p);
            const plan = selected?.plan || {};
            return (
              <div key={p.id} className="rounded-xl border p-3 transition-colors" style={{ borderColor: on ? `${K.color}77` : 'rgba(255,255,255,0.08)', background: on ? `${K.color}0d` : 'rgba(255,255,255,0.02)' }}>
                <div className="mb-2 flex items-center gap-2">
                  <K.Icon size={15} style={{ color: K.color }} />
                  <span className="text-[12px] font-semibold uppercase tracking-wider" style={{ color: K.color }}>Install {K.label}</span>
                  <span dir="auto" className="min-w-0 truncate text-[13px] text-text">{p.name}</span>
                  <div className="flex-1" />
                  <button onClick={() => set(p.id, false)} className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] ${!on ? 'border-error/50 bg-error/10 text-error' : 'border-line text-text-dim hover:text-text'}`}><X size={12} />Reject</button>
                  <button onClick={() => set(p.id, true)} disabled={!selected} className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] disabled:opacity-40 ${on ? 'border-success/60 bg-success/15 text-success' : 'border-line text-text-dim hover:text-text'}`}><Check size={12} />Approve</button>
                </div>
                <div className="space-y-1.5">
                  {p.choices && <>
                    <Row label="Employee">{employees.length === 1 ? employee : <select aria-label="Employee" className={selectStyle} value={employee} onChange={(e) => update(p.id, 'employee', e.target.value)}>
                      <option value="">Choose an employee</option>
                      {employees.map((id) => <option value={id} key={id}>{id}</option>)}
                    </select>}</Row>
                    <Row label="Project"><span dir="auto" className="break-all">{p.projectPath}</span></Row>
                    <Row label="Scope"><select aria-label="Install scope" className={selectStyle} value={scope} disabled={!employee} onChange={(e) => update(p.id, 'scope', e.target.value)}>
                      <option value="agent-project" disabled={!!employee && !group.some((c) => c.scope === 'agent-project')}>{scopeLabel('agent-project')}</option>
                      {group.some((c) => c.scope === 'agent-account') && <option value="agent-account">{scopeLabel('agent-account')}</option>}
                    </select></Row>
                  </>}
                  <Row label="Source">{p.choices && sources.length > 1
                    ? <select aria-label="Skill source and version" className={selectStyle} value={selected?.id || ''} onChange={(e) => update(p.id, 'source', e.target.value)}>
                        <option value="">Choose a source and version</option>
                        {sources.map((choice) => <option value={choice.id} key={choice.id}>{sourceLabel(choice)}</option>)}
                      </select>
                    : <span className="break-all font-mono text-[12px]">{selected?.source || '—'}</span>}</Row>
                  <Row label="Version">{p.remote ? <span className="text-text-mute">hosted by the vendor</span> : selected?.version ? <span className="break-all font-mono text-[12px]">{selected.version}</span> : selected ? <span className="text-warning">not pinned (latest available)</span> : '—'}</Row>
                  {p.reason && <Row label="Why"><span dir="auto">{p.reason}</span></Row>}
                  {p.manualWork && <Row label="Done manually"><span dir="auto">{p.manualWork}</span></Row>}
                  {!p.choices && <Row label="Agents">{p.agents?.join(', ') || '—'}</Row>}
                  {p.args?.length > 0 && <Row label="Args"><span className="font-mono text-[12px]">{p.args.join(' ')}</span></Row>}
                  {plan.files?.length > 0 && (
                    <Row label="Files">
                      <ul className="space-y-0.5 font-mono text-[11.5px] text-text-dim">{plan.files.map((f) => <li key={f} className="break-all">{f}</li>)}</ul>
                    </Row>
                  )}
                  {plan.command && <Row label="Command"><span className="break-all font-mono text-[11.5px] text-text-dim">{plan.command}</span></Row>}
                  {p.kind === 'mcp' && p.remote && (
                    <Row label="Login"><span>Remote server. After approval it is registered in Claude Code and a terminal opens for a one-time login (type <span className="font-mono">/mcp</span>, pick <span className="font-mono">{p.name}</span>, sign in in the browser). Then press <b>Check</b> in Settings → Installs.</span></Row>
                  )}
                  {p.kind === 'mcp' && p.envKeys?.length > 0 && (
                    <Row label="Keys">
                      <div className="space-y-1.5">
                        {p.envKeys.map((k) => (
                          <label key={k} className="block">
                            <span className="font-mono text-[11.5px] text-text-mute">{k}</span>
                            <input type="password" autoComplete="off" spellCheck={false} aria-label={k} value={keys[p.id]?.[k] || ''}
                              onChange={(e) => setKeys((s) => ({ ...s, [p.id]: { ...s[p.id], [k]: e.target.value } }))}
                              placeholder="paste the value (stored encrypted on this computer)" className={`${selectStyle} font-mono text-[12px]`} />
                          </label>
                        ))}
                        <div className="text-[11px] text-text-mute">Optional now: you can also add them later in Settings → Installs → Keys. Agents never see the values.</div>
                      </div>
                    </Row>
                  )}
                </div>
                {p.alreadyInstalled && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 p-2 text-[12px] text-warning"><AlertTriangle size={13} />{p.kind === 'mcp' ? `A server named “${p.name}” is already installed${p.alreadyInstalled.version ? ` (${p.alreadyInstalled.version})` : ''}; approving replaces it.` : `A skill named “${p.name}” is already installed; approving will fail (never overwritten).`}</div>
                )}
                {selected?.allowlisted ? (
                  <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-success"><ShieldCheck size={13} />Approved source.</div>
                ) : selected && (
                  <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg border border-error/30 bg-error/10 p-2 text-[12px] text-error">
                    <input type="checkbox" className="mt-0.5" checked={!!allow[p.id]} onChange={(e) => setAllow((a) => ({ ...a, [p.id]: e.target.checked }))} />
                    <span><AlertTriangle size={12} className="mr-1 inline" />Add <span className="font-mono">{selected.source}</span> to your allowlist to approve this install.</span>
                  </label>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex items-center gap-2 border-t border-white/[0.07] px-5 py-3">
          <button onClick={() => onAnswer([], [])} className="rounded-lg border border-line px-3 py-2 text-[13px] text-text-dim hover:bg-white/5">Reject all</button>
          <div className="flex-1" />
          <button onClick={() => onAnswer(chosen.map(({ p }) => p.id), chosen.filter(({ selected }) => !selected.allowlisted).map(({ p }) => p.id), Object.fromEntries(chosen.filter(({ p }) => p.choices).map(({ p, selected }) => [p.id, selected.id])), Object.fromEntries(chosen.filter(({ p }) => p.envKeys?.length && keys[p.id]).map(({ p }) => [p.id, keys[p.id]])))} disabled={!chosen.length} className="rounded-lg px-4 py-2 text-[13px] font-medium text-black disabled:cursor-not-allowed disabled:opacity-40" style={{ background: '#10b981' }}>
            Install {chosen.length ? `${chosen.length} approved` : 'approved'}
          </button>
        </div>
      </div>
  );
  if (inline) return card;
  return (
    <motion.div className="modal-overlay fixed inset-0 z-[60] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      {card}
    </motion.div>
  );
}
