import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { UserPlus, Users, Loader2, X } from 'lucide-react';

// Sidebar -> invite icon next to a project's "+". The only thing asked is a username: the first invite turns this folder
// into a shared project on the server (see server-link.js invite). The invitee gets a notification in their own app and
// picks their own folder when accepting. The list below is read-only context (who is in, who is pending).

const inputCls = 'w-full rounded-lg bg-bg border border-border px-3 py-2 text-[12px] text-text outline-none focus:border-accent select-text';
const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

export default function InviteModal({ api, open, projectPath, onClose }) {
  const srv = api?.server;
  const [username, setUsername] = useState('');
  const [data, setData] = useState({ binding: null, members: [], invites: [] });
  const [me, setMe] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    if (!srv || !projectPath) return;
    const [st, r] = await Promise.all([srv.status(projectPath), srv.members({ projectPath })]);
    setMe(st?.accounts?.[0] || null);
    if (r?.ok) setData({ binding: r.binding, members: r.members || [], invites: r.invites || [] });
    else setErr(r?.error || 'Failed to load.');
  }, [srv, projectPath]);

  useEffect(() => {
    if (!open) return undefined;
    setErr(''); setNote(''); setUsername('');
    load().catch(() => setErr('Failed to load.'));
    return srv?.onMembersChanged?.((d) => { if (!d?.projectPath || d.projectPath === projectPath) load().catch(() => {}); });
  }, [open, projectPath, srv, load]);

  if (!open) return null;

  const isOwner = !data.binding || data.binding.role === 'owner';

  const send = async () => {
    const u = username.trim();
    if (!u || busy) return;
    setBusy(true); setErr(''); setNote('');
    try {
      const r = await srv.invite({ projectPath, username: u });
      if (r?.ok === false) setErr(r.error || 'Failed.');
      else {
        setUsername('');
        setNote(`Invitation sent to ${u}.${r.skipped ? ` ${r.skipped} item(s) were too large to share and stay on this computer only.` : ''}`);
        await load();
      }
    } catch { setErr('Failed.'); }
    setBusy(false);
  };

  const act = async (fn) => {
    setBusy(true); setErr(''); setNote('');
    try { const r = await fn(); if (r?.ok === false) setErr(r.error || 'Failed.'); else await load(); } catch { setErr('Failed.'); }
    setBusy(false);
  };

  return createPortal(
    <div className="modal-overlay pointer-events-auto fixed inset-0 z-[70] grid place-items-center bg-black/60" onMouseDown={onClose}>
      <div className="max-h-[88vh] w-[420px] max-w-[94vw] overflow-y-auto rounded-xl border border-border bg-surface p-4 text-text shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-center gap-2 text-[13px] font-semibold">
          <UserPlus size={15} /> Invite to “{folderName(projectPath)}”
          <button onClick={onClose} className="ml-auto text-text-dim hover:text-text" title="Close"><X size={15} /></button>
        </div>
        <div className="mb-3 text-[11px] text-text-dim">
          They get a notification in their app. After accepting they choose a folder on their own computer; the cabinet and tests are shared live.
        </div>

        {!srv ? (
          <div className="text-[12px] text-text-mute">Not available in this preview.</div>
        ) : !isOwner ? (
          <div className="text-[11px] text-text-mute">Only the project owner can invite people.</div>
        ) : (
          <div className="flex gap-2">
            <input
              dir="ltr" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} placeholder="username"
              onKeyDown={(e) => { if (e.key === 'Enter') send(); }} className={`${inputCls} flex-1`}
            />
            <button disabled={busy || !username.trim()} onClick={send} className="btn-glow h-9 px-4 rounded-lg text-[12px] text-black disabled:opacity-50">Invite</button>
          </div>
        )}

        {(data.members.length > 0 || data.invites.length > 0) && (
          <div className="mt-4 rounded-lg border border-line bg-white/[0.03] p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-text"><Users size={13} /> People</div>
            <div className="space-y-1">
              {data.members.map((m) => (
                <div key={m.userId} className="flex items-center gap-2 text-[12px]">
                  <span>{m.displayName || m.username}</span><span className="font-mono text-[11px] text-text-mute">@{m.username}</span>
                  <span className="rounded border border-line px-1.5 text-[10px] text-text-dim">{m.role}</span>
                  {m.role !== 'owner' && (data.binding?.role === 'owner' || m.userId === me?.userId) && (
                    <button
                      disabled={busy}
                      onClick={() => { const self = m.userId === me?.userId; if (!self || window.confirm('Leave this shared project? Its folder here goes back to local data.')) act(() => srv.removeMember({ projectPath, userId: m.userId })); }}
                      className="ml-auto text-[11px] text-error hover:text-error"
                    >{m.userId === me?.userId ? 'Leave' : 'Remove'}</button>
                  )}
                </div>
              ))}
              {data.invites.map((i) => (
                <div key={i.id} className="flex items-center gap-2 text-[12px] text-text-dim">
                  <span>Pending invite</span><span className="text-[11px] text-text-mute">expires {new Date(i.expiresAt).toLocaleDateString()}</span>
                  <button disabled={busy} onClick={() => act(() => srv.revokeInvite({ projectPath, inviteId: i.id }))} className="ml-auto text-[11px] text-error hover:text-error">Revoke</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {busy && <div className="mt-2 flex items-center gap-1 text-[11px] text-text-dim"><Loader2 size={12} className="animate-spin" /> Working…</div>}
        {note && <div className="mt-2 text-[12px] text-success">{note}</div>}
        {err && <div className="mt-2 text-[12px] text-error">{err}</div>}
      </div>
    </div>,
    document.body,
  );
}
