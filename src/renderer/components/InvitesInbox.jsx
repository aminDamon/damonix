import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Inbox, Check, X, FolderOpen, Loader2 } from 'lucide-react';

// Invitation notifications. Accepting asks for a folder on THIS computer; that folder becomes the local home of the
// shared project (the cabinet and tests come from the server, so the two people may use different paths).

export default function InvitesInbox({ open, invites, onAccept, onDecline, onClose }) {
  const [busyId, setBusyId] = useState('');
  const [err, setErr] = useState('');
  if (!open) return null;

  const run = async (id, fn) => {
    setBusyId(id); setErr('');
    try { const r = await fn(); if (r && r.ok === false && r.error) setErr(r.error); } catch { setErr('Failed.'); }
    setBusyId('');
  };

  return createPortal(
    <div className="pointer-events-auto fixed inset-0 z-[70] grid place-items-center bg-black/60" onMouseDown={onClose}>
      <div className="max-h-[88vh] w-[440px] max-w-[94vw] overflow-y-auto rounded-xl border border-border bg-surface p-4 text-text shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center gap-2 text-[13px] font-semibold">
          <Inbox size={15} /> Invitations
          <button onClick={onClose} className="ml-auto text-text-dim hover:text-text" title="Close"><X size={15} /></button>
        </div>
        {invites.length === 0 ? (
          <div className="text-[12px] text-text-mute">No pending invitations.</div>
        ) : (
          <div className="space-y-2">
            {invites.map((i) => (
              <div key={i.id} className="rounded-lg border border-line p-3">
                <div className="text-[12.5px]">
                  <span className="font-semibold">{i.inviter?.displayName || i.inviter?.username}</span>
                  <span className="text-text-dim"> invited you to </span>
                  <span className="font-semibold text-accent">{i.project?.name}</span>
                </div>
                <div className="mt-2 flex gap-2">
                  <button
                    disabled={!!busyId} onClick={() => run(i.id, () => onAccept(i))}
                    className="btn-glow h-8 px-3 rounded-lg text-[12px] text-black disabled:opacity-50 flex items-center gap-1.5"
                    title="Pick a folder on this computer for the project"
                  >{busyId === i.id ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Accept <FolderOpen size={12} /></button>
                  <button disabled={!!busyId} onClick={() => run(i.id, () => onDecline(i))} className="h-8 px-3 rounded-lg border border-border text-[12px] text-error hover:bg-white/5 disabled:opacity-50">Decline</button>
                </div>
              </div>
            ))}
          </div>
        )}
        {err && <div className="mt-2 text-[12px] text-error">{err}</div>}
      </div>
    </div>,
    document.body,
  );
}
