import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2, Server, Sparkles, RefreshCw, LogIn, KeyRound } from 'lucide-react';

/* Settings -> Installs: the allowlist of sources the installer may fetch from, installed items, and the history of
   every install request (pending / approved / rejected / failed / expired). Installs themselves are always approved
   in InstallProposalModal; nothing here installs anything. */

const STATUS = {
  pending: 'text-warning border-warning/40',
  approved: 'text-warning border-warning/40',
  installing: 'text-accent border-accent/40',
  installed: 'text-success border-success/40',
  failed: 'text-error border-error/40',
  rejected: 'text-text-dim border-border',
  expired: 'text-text-dim border-border',
};
const fmtDate = (t) => (t ? new Date(t).toLocaleString() : '');

/* Health of an installed MCP server: does it start and list tools (npm), is it logged in (remote)? */
function healthOf(r) {
  const h = r.result?.health;
  if (r.result?.remote) {
    const auth = r.result.auth || h?.auth;
    if (auth === 'connected') return { cls: 'text-success border-success/40', text: 'logged in' };
    if (auth === 'needs-auth') return { cls: 'text-warning border-warning/40', text: 'needs login' };
    return { cls: 'text-text-dim border-border', text: 'not checked' };
  }
  if (!h) return { cls: 'text-text-dim border-border', text: 'not checked' };
  return h.ok ? { cls: 'text-success border-success/40', text: `working · ${h.tools?.length || 0} tools` } : { cls: 'text-error border-error/40', text: 'not starting' };
}

/* Check / Log in / Keys for one installed MCP server. Key values are write-only: never shown or sent back. */
function McpActions({ r, api, keysAvailable }) {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(false);
  const [vals, setVals] = useState({});
  const call = async (what, fn) => {
    setBusy(what); setMsg('');
    try {
      const res = await fn();
      setMsg(res?.ok ? (res.message || (what === 'login' ? 'Login opened in a terminal: type /mcp, pick the server, sign in, then press Check.' : 'Done.')) : (res?.error || 'Failed.'));
      if (res?.ok && what === 'keys') { setEditing(false); setVals({}); }
    } catch (err) { setMsg(err.message); }
    setBusy('');
  };
  const h = healthOf(r);
  const btn = 'flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[11.5px] text-text-dim hover:text-text disabled:opacity-40';
  return (
    <div className="mt-1.5 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`rounded-full border px-1.5 text-[10px] ${h.cls}`}>{h.text}</span>
        <button className={btn} disabled={!!busy} onClick={() => call('check', () => api.install.check(r.id))}><RefreshCw size={11} className={busy === 'check' ? 'animate-spin' : ''} />Check</button>
        {r.result?.remote && <button className={btn} disabled={!!busy} onClick={() => call('login', () => api.install.login(r.id))}><LogIn size={11} />Log in</button>}
        {r.envKeys?.length > 0 && <button className={btn} disabled={!!busy} onClick={() => setEditing((v) => !v)}><KeyRound size={11} />Keys {r.keysSet ? `(${r.keysSet.length}/${r.envKeys.length} set)` : ''}</button>}
      </div>
      {r.result?.health?.error && !r.result.health.ok && <div className="break-words text-[11.5px] text-error/90">{r.result.health.error}</div>}
      {editing && (
        <form className="space-y-1.5 rounded-lg border border-white/[0.08] p-2" onSubmit={(e) => { e.preventDefault(); call('keys', () => api.install.keys(r.id, vals)); }}>
          {!keysAvailable && <div className="text-[11.5px] text-error">Secure storage is not available on this system, so keys cannot be saved.</div>}
          {r.envKeys.map((k) => (
            <label key={k} className="block">
              <span className="font-mono text-[11px] text-text-mute">{k}{r.keysSet?.includes(k) ? ' · set (type to replace)' : ''}</span>
              <input type="password" autoComplete="off" spellCheck={false} aria-label={k} value={vals[k] || ''} onChange={(e) => setVals((v) => ({ ...v, [k]: e.target.value }))}
                className="w-full rounded-md border border-border bg-bg px-2 py-1 font-mono text-[12px] text-text outline-none focus:border-accent" />
            </label>
          ))}
          <div className="flex gap-2">
            <button type="submit" disabled={!!busy || !Object.values(vals).some(Boolean)} className={btn}>Save and check</button>
            {r.keysSet?.length > 0 && <button type="button" disabled={!!busy} className={btn} onClick={() => call('keys', () => api.install.keys(r.id, Object.fromEntries(r.envKeys.map((k) => [k, '']))))}>Clear all</button>}
          </div>
        </form>
      )}
      {msg && <div dir="auto" className="break-words text-[11.5px] text-text-dim">{msg}</div>}
    </div>
  );
}

function Item({ r, api, keysAvailable }) {
  const Icon = r.kind === 'skill' ? Sparkles : Server;
  return (
    <div className="rounded-lg border border-white/[0.08] bg-white/[0.02] p-2.5">
      <div className="flex items-center gap-2">
        <Icon size={13} className="shrink-0 text-text-dim" />
        <span className="min-w-0 truncate text-[13px] text-text">{r.name}</span>
        {(r.result?.version || r.version) && <span className="font-mono text-[11px] text-text-mute">{r.result?.version || r.version}</span>}
        <div className="flex-1" />
        <span className={`rounded-full border px-1.5 text-[10px] ${STATUS[r.status] || STATUS.rejected}`}>{r.status}</span>
      </div>
      <div className="mt-1 break-all font-mono text-[11px] text-text-mute">{r.source}</div>
      {r.reason && <div dir="auto" className="mt-1 text-[12px] text-text-dim">{r.reason}</div>}
      <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-text-mute">
        {r.agents?.length > 0 && <span>agents: {r.agents.join(', ')}</span>}
        {r.kind === 'skill' && <span>scope: {r.scope}</span>}
        <span>{fmtDate(r.updatedAt)}</span>
      </div>
      {r.error && <div className="mt-1 text-[11.5px] text-error/90">{r.error}</div>}
      {api && r.kind === 'mcp' && r.status === 'installed' && <McpActions r={r} api={api} keysAvailable={keysAvailable} />}
    </div>
  );
}

export default function InstallsPanel({ api, open, labelCls = '' }) {
  const [data, setData] = useState({ pending: [], installed: [], history: [], allowlist: [] });
  const [entry, setEntry] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    api.install?.list?.().then((r) => { if (r?.ok) setData(r); }).catch(() => {});
  }, [api]);
  useEffect(() => {
    if (!open) return undefined;
    load();
    const off = api.install?.onChanged?.(load);
    return () => { if (typeof off === 'function') off(); };
  }, [open, api, load]);

  const allow = async (action, value) => {
    setErr('');
    const r = await api.install?.allowlist?.({ action, value });
    if (r?.ok) { setData((d) => ({ ...d, allowlist: r.allowlist })); if (action === 'add') setEntry(''); } else setErr(r?.error || 'Failed.');
  };

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <div className={labelCls}>Allowlist</div>
        <p className="text-[12px] text-text-mute">Only sources matching an entry can be installed, even after you approve. Use <span className="font-mono">npm:package</span>, <span className="font-mono">npm:@scope/*</span>, <span className="font-mono">git:github.com/owner/repo</span>, <span className="font-mono">git:github.com/owner/*</span> or, for a remote MCP server, <span className="font-mono">url:mcp.example.com</span>.</p>
        <div className="space-y-1">
          {data.allowlist.length === 0 && <div className="text-[12px] text-text-mute">Empty: nothing can be installed.</div>}
          {data.allowlist.map((e) => (
            <div key={e} className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.02] px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-text-dim">{e}</span>
              <button onClick={() => allow('remove', e)} title="Remove" className="text-text-mute hover:text-error"><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
        <form className="flex gap-2" onSubmit={(ev) => { ev.preventDefault(); if (entry.trim()) allow('add', entry); }}>
          <input value={entry} onChange={(e) => setEntry(e.target.value)} placeholder="npm:@scope/* or git:github.com/owner/repo" className="min-w-0 flex-1 rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-[12px] text-text outline-none focus:border-accent" />
          <button type="submit" disabled={!entry.trim()} className="flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-[12px] text-text hover:bg-white/5 disabled:opacity-40"><Plus size={13} />Add</button>
        </form>
        {err && <div className="text-[12px] text-error">{err}</div>}
      </section>

      {data.pending.length > 0 && (
        <section className="space-y-2">
          <div className={labelCls}>Waiting / in progress</div>
          {data.pending.map((r) => <Item key={r.id} r={r} />)}
        </section>
      )}

      <section className="space-y-2">
        <div className={labelCls}>Installed</div>
        {data.installed.length === 0 && <div className="text-[12px] text-text-mute">Nothing installed through approvals yet.</div>}
        {data.installed.map((r) => <Item key={r.id} r={r} api={api.install?.check ? api : null} keysAvailable={data.keysAvailable !== false} />)}
      </section>

      <section className="space-y-2">
        <div className={labelCls}>History</div>
        {data.history.length === 0 && <div className="text-[12px] text-text-mute">No other requests yet.</div>}
        {data.history.map((r) => <Item key={r.id} r={r} />)}
      </section>
    </div>
  );
}
