import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Film, Download, X, Check, AlertTriangle, Loader2, ShieldCheck, RotateCw } from 'lucide-react';

// Install the invideo CLI (pinned version) into the app's own folder. State comes from the main-process
// invideo-installer through window.damon.invideo (state / install / cancel / onChanged). Nothing is downloaded
// until the user explicitly confirms in the confirmation step below.

const STEPS = [
  ['prerequisites', 'Checking Node.js and npm'],
  ['preparing', 'Preparing the install folder'],
  ['installing', 'Downloading and installing the package'],
  ['verifying', 'Verifying with --version'],
];

// Error code -> short, human message (the raw message from the service is shown below it as detail).
const ERROR_TEXT = {
  'node-missing': 'Node.js was not found on this computer. Install Node.js 16 or newer and try again.',
  'node-too-old': 'The installed Node.js is too old. Install Node.js 16 or newer and try again.',
  'npm-missing': 'npm was not found. Reinstall Node.js (it includes npm) and try again.',
  'npm-failed': 'npm could not install the package. Check your internet connection and try again.',
  timeout: 'The install took too long and was stopped. Check your connection and try again.',
  cancelled: 'The install was cancelled. Nothing was kept.',
  'verify-failed': 'The package was installed but could not be verified.',
  'verify-not-runnable': 'The installed CLI did not run (exit error or no response to --version).',
  'verify-bad-output': 'The installed CLI answered, but no version number could be read from its output.',
  'verify-version-mismatch': 'The installed CLI reports a different version than the one the app expects.',
  'spawn-failed': 'The install process could not be started.',
  'bad-install-dir': 'The app install folder is invalid.',
};

const EMPTY = { status: 'not-installed', step: '', version: null, binPath: null, installDir: '', error: null, log: '', logDropped: 0 };

// Pure gate helpers, exported for unit testing without rendering the component.
export function canStartInstall(status) { return status === 'not-installed' || status === 'failed'; }
export function errorText(code) { return ERROR_TEXT[code] || 'Something went wrong during the install.'; }
export { ERROR_TEXT };

export default function InvideoInstallModal({ api, open, onClose }) {
  const svc = api?.invideo;
  const [st, setSt] = useState(EMPTY);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState('');
  const [showLog, setShowLog] = useState(false);
  const logRef = useRef(null);

  // Load the current state on open, then follow live updates while the modal is open.
  useEffect(() => {
    if (!open || !svc) return undefined;
    setConfirming(false); setErr(''); setShowLog(false);
    let alive = true;
    svc.state().then((s) => { if (alive && s) setSt(s); }).catch(() => alive && setErr('Could not read the install state.'));
    const off = svc.onChanged?.((s) => { if (alive && s) setSt(s); });
    return () => { alive = false; if (typeof off === 'function') off(); };
  }, [open, svc]);

  useEffect(() => { if (showLog && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [st.log, showLog]);

  const installing = st.status === 'installing';
  const canStart = canStartInstall(st.status);

  // Esc closes the modal unless a confirmation is pending; an install keeps running in the background.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { if (confirming) setConfirming(false); else onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, confirming, onClose]);

  const start = async () => {
    setConfirming(false); setErr('');
    try {
      const r = await svc.install();
      if (r?.state) setSt(r.state);
      if (r && r.ok === false) setErr(r.error || 'The install could not be started.');
    } catch { setErr('The install could not be started.'); }
  };

  const cancel = async () => {
    setErr('');
    try { const r = await svc.cancel(); if (r?.state) setSt(r.state); } catch { setErr('Cancel failed.'); }
  };

  const stepIdx = STEPS.findIndex(([id]) => id === st.step);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-overlay fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          onMouseDown={() => { if (!confirming) onClose(); }}
        >
          <motion.div
            className="flex max-h-[88vh] w-[560px] max-w-full flex-col rounded-2xl border border-line bg-surface shadow-2xl"
            initial={{ scale: 0.95, y: 14 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, y: 14 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3 border-b border-white/[0.07] px-5 py-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15"><Film size={21} className="text-accent" /></div>
              <div className="min-w-0 flex-1">
                <h3 className="text-[15px] font-semibold text-text">invideo CLI</h3>
                <p className="mt-0.5 text-[12px] text-text-mute">Installed only inside the app's own folder, never globally. Package scripts are not run.</p>
              </div>
              <button onClick={onClose} aria-label="Close" className="rounded-md p-1 text-text-mute hover:bg-white/5 hover:text-text"><X size={16} /></button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
              {!svc && <div className="text-text-mute">Not available in this preview.</div>}

              {svc && st.status === 'not-installed' && !confirming && (
                <div className="rounded-xl border border-line bg-white/[0.02] p-3 text-text-dim">
                  The invideo CLI is not installed yet. Installing needs Node.js 16+ and an internet connection.
                </div>
              )}

              {svc && canStart && confirming && (
                <div className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-text-dim">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-warning"><AlertTriangle size={14} />Confirm the install</div>
                  <p>This will download and install <span className="font-mono text-text">invideo@{st.pinnedVersion || 'pinned version'}</span> from the npm registry using your Node.js and npm.</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-[12px]">
                    <li>Installed into: <span className="break-all font-mono">{st.installDir || 'the app data folder (invideo-cli)'}</span></li>
                    <li>Not installed globally; nothing outside that folder is changed.</li>
                    <li>Package install scripts are disabled.</li>
                    <li>You can cancel at any time; a cancelled install is cleaned up.</li>
                  </ul>
                </div>
              )}

              {svc && installing && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-text"><Loader2 size={15} className="animate-spin text-accent" />Installing…</div>
                  <ol className="space-y-1.5">
                    {STEPS.map(([id, label], i) => {
                      const done = stepIdx > i;
                      const cur = stepIdx === i;
                      return (
                        <li key={id} className={`flex items-center gap-2 ${cur ? 'text-text' : done ? 'text-success' : 'text-text-mute'}`}>
                          {done ? <Check size={13} /> : cur ? <Loader2 size={13} className="animate-spin text-accent" /> : <span className="inline-block h-[13px] w-[13px] rounded-full border border-line" />}
                          <span>{label}</span>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}

              {svc && st.status === 'installed' && (
                <div className="space-y-1.5 rounded-xl border border-success/40 bg-success/10 p-3">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-success"><ShieldCheck size={15} />Installed and verified</div>
                  <div className="text-text-dim">Version <span className="font-mono text-text">{st.version || '—'}</span></div>
                  {st.binPath && <div className="break-all font-mono text-[11.5px] text-text-mute">{st.binPath}</div>}
                </div>
              )}

              {svc && st.status === 'failed' && !confirming && (
                <div className="space-y-1.5 rounded-xl border border-error/40 bg-error/10 p-3 text-error">
                  <div className="flex items-center gap-2 text-[13px] font-medium"><AlertTriangle size={15} />Install failed</div>
                  <div className="text-text-dim">{errorText(st.error?.code)}</div>
                  {st.error?.message && <div className="break-words font-mono text-[11.5px] text-text-mute" dir="auto">{st.error.message}</div>}
                  {st.error?.code && <div className="text-[11px] text-text-mute">Code: {st.error.code}</div>}
                </div>
              )}

              {err && <div className="rounded-lg border border-error/40 bg-error/10 p-2 text-error">{err}</div>}

              {svc && (st.log || installing) && (
                <div>
                  <button onClick={() => setShowLog((v) => !v)} className="text-[11.5px] text-text-mute hover:text-text">{showLog ? 'Hide' : 'Show'} install log</button>
                  {showLog && (
                    <pre ref={logRef} dir="ltr" className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-bg p-2 font-mono text-[11px] text-text-dim select-text">
                      {st.logDropped > 0 ? `[… ${st.logDropped} earlier bytes omitted]\n` : ''}{st.log || '(no output yet)'}
                    </pre>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 border-t border-white/[0.07] px-5 py-3">
              {installing ? (
                <button onClick={cancel} className="rounded-lg border border-error/50 px-3 py-2 text-[13px] text-error hover:bg-error/10">Cancel install</button>
              ) : confirming ? (
                <button onClick={() => setConfirming(false)} className="rounded-lg border border-line px-3 py-2 text-[13px] text-text-dim hover:bg-white/5">Back</button>
              ) : null}
              <div className="flex-1" />
              {!installing && !confirming && (
                <button onClick={onClose} className="rounded-lg border border-line px-3 py-2 text-[13px] text-text-dim hover:bg-white/5">Close</button>
              )}
              {svc && st.status === 'not-installed' && !confirming && (
                <button onClick={() => setConfirming(true)} className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-black" style={{ background: '#10b981' }}><Download size={14} />Install</button>
              )}
              {svc && canStart && confirming && (
                <button onClick={start} className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-black" style={{ background: '#10b981' }}><Check size={14} />Yes, install</button>
              )}
              {svc && st.status === 'failed' && !confirming && (
                <button onClick={() => setConfirming(true)} className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-black" style={{ background: '#10b981' }}><RotateCw size={14} />Try again</button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
