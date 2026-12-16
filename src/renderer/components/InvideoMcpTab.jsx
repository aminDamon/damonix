import React, { useCallback, useEffect, useState } from 'react';
import { Plug, ExternalLink, TerminalSquare, RefreshCw, Loader2, Check, AlertTriangle } from 'lucide-react';

// Registration and OAuth are handled by the active provider in the main process.

const STATE_TEXT = {
  connected: ['Connected', 'text-success'],
  'needs-auth': ['Registered, login needed', 'text-warning'],
  failed: ['Registered, but the server did not connect', 'text-error'],
  unknown: ['Registered', 'text-text-dim'],
};

// Pure helper, exported for tests: which label/colour to show for a status object.
export function mcpLabel(st, checking = false) {
  if (checking) return [st?.registered ? 'Registered, checking login…' : 'Checking…', 'text-text-dim'];
  // A failed read or check is not the same as "not connected".
  if (st?.error && !st.unsupported) return ['Could not check the connection', 'text-warning'];
  if (!st || !st.registered) return ['Not connected', 'text-text-mute'];
  return STATE_TEXT[st.state] || STATE_TEXT.unknown;
}

const btn = 'flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-[12.5px] text-text-dim hover:bg-white/5 disabled:opacity-40';

export function VideoMcpConnection({ service: svc, name, label: serviceLabel }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState('check');
  const [msg, setMsg] = useState(null); // { kind: 'ok'|'err'|'info', text }

  const load = useCallback(async (health) => {
    if (!svc) return;
    if (health) setBusy('check');
    try {
      const r = await svc.status();
      if (r?.ok) setSt(r);
      if (r?.error) setMsg({ kind: 'err', text: r.error });
      else if (health) setMsg((current) => current?.kind === 'err' ? null : current);
      if (health && r?.urlOk && r.provider !== 'codex') {
        const c = await svc.check();
        if (c?.ok) setSt(c);
        if (c?.error) setMsg({ kind: 'err', text: c.error });
      }
    } catch { setMsg({ kind: 'err', text: 'Could not read the connection state.' }); }
    setBusy('');
  }, [svc]);

  useEffect(() => { load(true); }, [load]);

  const run = async (name, fn, after) => {
    setBusy(name); setMsg(null);
    try { const r = await fn(); await after(r); } catch (e) { setMsg({ kind: 'err', text: e.message || 'Failed.' }); }
    setBusy('');
  };

  const register = () => run('register', () => svc.register(), async (r) => {
    if (!r?.ok) {
      setMsg({ kind: 'err', text: r?.error || 'Registration failed.' });
      return;
    }
    if (r.status) setSt(r.status);
    else await load(false);
    setMsg({ kind: 'ok', text: r.status?.state === 'connected'
      ? `${serviceLabel} is connected. Start a new video chat to use its tools.`
      : `${serviceLabel} is registered. Log in, then start a new video chat to use its tools.` });
  });
  const authorize = () => run('authorize', () => svc.authorize(), async (r) => {
    if (r?.ok && r.provider === 'codex') {
      setMsg({ kind: 'ok', text: `${serviceLabel} login completed in Codex. Start a new video chat to use its tools.` });
      await load(true);
    } else if (r?.ok) setMsg({ kind: 'info', text: `In the Claude Code terminal, choose "${name}" and "Authenticate". After signing in, press Refresh and start a new video chat.` });
    else setMsg({ kind: r?.manual ? 'info' : 'err', text: r?.error || 'Could not open the terminal.' });
  });
  const openSite = () => run('site', () => svc.openSite(), (r) => { if (!r?.ok) setMsg({ kind: 'err', text: r?.error || 'Could not open the browser.' }); });

  if (!svc) return <section className="text-[12.5px] text-text-mute">{serviceLabel} is unavailable in this preview.</section>;

  const [label, cls] = mcpLabel(st, busy === 'check');
  const registered = !!st?.registered;
  const msgCls = msg?.kind === 'ok' ? 'border-success/40 bg-success/10 text-success' : msg?.kind === 'err' ? 'border-error/40 bg-error/10 text-error' : 'border-line bg-white/[0.02] text-text-dim';

  return (
    <section className="space-y-4 text-[12.5px]" data-testid={`${name}-mcp-tab`}>
      <div className="flex items-center gap-3 rounded-xl border border-line bg-white/[0.02] p-3">
        <Plug size={18} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-text">{serviceLabel} MCP</div>
          <div className={`text-[12px] ${cls}`} data-testid={`${name}-mcp-state`}>{label}</div>
        </div>
        <button type="button" className={btn} onClick={() => load(true)} disabled={!!busy} title={`Refresh ${serviceLabel}`}><RefreshCw size={13} className={busy === 'check' ? 'animate-spin' : ''} /></button>
      </div>

      {st && !st.unsupported && (
        <p className="text-text-dim">
          Register {serviceLabel} with {st.provider === 'codex' ? 'Codex' : 'Claude Code'} and log in to give the video agent access.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {!registered && !st?.unsupported && (
          <button type="button" onClick={register} disabled={!!busy || !st || !!st.error} className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-black disabled:opacity-40" style={{ background: '#10b981' }} data-testid={`${name}-mcp-register`}>
            {busy === 'register' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}Connect {serviceLabel}
          </button>
        )}
        {st?.urlOk && st.state !== 'connected' && (
          <button type="button" onClick={authorize} disabled={!!busy} className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-black disabled:opacity-40" style={{ background: '#10b981' }} data-testid={`${name}-mcp-authorize`}>
            {busy === 'authorize' ? <Loader2 size={14} className="animate-spin" /> : <TerminalSquare size={14} />}Log in to {serviceLabel}
          </button>
        )}
        <button type="button" onClick={openSite} disabled={!!busy} className={btn}><ExternalLink size={13} />Open {serviceLabel} in browser</button>
      </div>

      {registered && !st.urlOk && (
        <div className="flex items-start gap-1.5 text-warning"><AlertTriangle size={14} className="mt-px shrink-0" />The provider has a different server registered as {name}. Remove it in the provider before connecting.</div>
      )}
      {msg && <div className={`rounded-lg border p-2 ${msgCls}`}>{msg.text}</div>}
    </section>
  );
}
