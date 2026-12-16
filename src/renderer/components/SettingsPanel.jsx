import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Trash2, Save, Moon, SlidersHorizontal, Plug, Rss, BarChart3, ShieldAlert, PackagePlus, Smartphone, Wifi, Loader2, Copy, Check, Eye, EyeOff } from 'lucide-react';


// Shared visual primitives so every tab reads as one system.
const card = 'rounded-xl border border-white/[0.08] bg-white/[0.02] p-4';
const sectionLabel = 'text-[11px] font-semibold uppercase tracking-[0.14em] text-text-dim';
const rowBtn = 'w-full flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.02] px-4 py-3 text-[13px] text-text hover:bg-white/[0.05] hover:border-white/[0.14] transition-colors';

import ProviderPanel from './ProviderPanel.jsx';
import BlogConfigPanel from './BlogConfigPanel.jsx';
import InstallsPanel from './InstallsPanel.jsx';
import UsagePanel from './UsagePanel.jsx';

const TABS = [
  { id: 'general', label: 'General', Icon: SlidersHorizontal },
  { id: 'provider', label: 'Provider', Icon: Plug },
  { id: 'blog', label: 'Blog', Icon: Rss },
  { id: 'usage', label: 'Usage', Icon: BarChart3 },
  { id: 'installs', label: 'Installs', Icon: PackagePlus },
  { id: 'mobile', label: 'Mobile', Icon: Smartphone },
  { id: 'danger', label: 'Danger zone', Icon: ShieldAlert },
];

const copyBtn = 'shrink-0 inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] rounded-lg border border-white/[0.14] px-3 text-[12px] text-text hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

function CopyField({ label, value, secret = false }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const hidden = secret && !shown;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable: the value stays selectable */ }
  };
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] text-text-dim">{label}</div>
      <div className="flex items-stretch gap-2">
        <div
          dir="ltr"
          className="flex-1 min-w-0 min-h-[44px] flex items-center rounded-lg bg-bg border border-border px-3 font-mono text-[13px] text-text select-text break-all"
        >
          {hidden ? '•'.repeat(24) : value}
        </div>
        {secret && (
          <button type="button" onClick={() => setShown((s) => !s)} className={copyBtn} aria-label={shown ? `Hide ${label}` : `Show ${label}`} aria-pressed={shown}>
            {shown ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        )}
        <button type="button" onClick={copy} className={copyBtn} aria-label={`Copy ${label}`}>
          {copied ? <Check size={15} className="text-success" /> : <Copy size={15} />}
          <span className="max-md:hidden" aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
    </div>
  );
}

function MobilePanel({ api, active }) {
  const [info, setInfo] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | error
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    setState('loading');
    setInfo(null);
    Promise.resolve(api.getMobileInfo?.())
      .then((r) => { if (!alive) return; if (r) { setInfo(r); setState('ready'); } else setState('error'); })
      .catch(() => alive && setState('error'));
    return () => { alive = false; setInfo(null); }; // drop the token from memory when the tab closes
  }, [active, api]);

  const [lanBusy, setLanBusy] = useState(false);
  const [lanErr, setLanErr] = useState('');
  const toggleLan = async () => {
    if (lanBusy || !info) return;
    const next = !info.lanEnabled;
    setLanBusy(true);
    setLanErr('');
    try {
      const r = await api.setMobileLan?.(next);
      if (r?.ok) {
        const fresh = await api.getMobileInfo?.();
        if (fresh) setInfo(fresh);
      } else setLanErr(next ? 'روشن کردن ناموفق بود، دوباره تلاش کن. (Could not turn it on, try again.)' : 'خاموش کردن ناموفق بود، دوباره تلاش کن. (Could not turn it off, try again.)');
    } catch {
      setLanErr('روشن/خاموش کردن ناموفق بود، دوباره تلاش کن. (Could not change it, try again.)');
    } finally {
      setLanBusy(false);
    }
  };

  return (
    <section className="space-y-2.5">
      <div className={sectionLabel}>Mobile gateway</div>
      {state === 'loading' && <div className={`${card} text-[13px] text-text-mute`}>Loading…</div>}
      {state === 'error' && <div className={`${card} text-[13px] text-error`}>Could not read the mobile gateway info.</div>}
      {state === 'ready' && info && !info.enabled && (
        <div className={`${card} flex items-start gap-3 text-[13px] text-text-dim`}>
          <Smartphone size={16} className="mt-0.5 shrink-0 text-text-mute" />
          <span>The mobile gateway is off.</span>
        </div>
      )}
      {state === 'ready' && info?.enabled && (
        <div className={`${card} space-y-4`}>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-3 min-h-[44px]">
              <span id="lan-switch-label" className="flex items-center gap-2 text-[13px] text-text">
                <Wifi size={15} className="shrink-0 text-text-mute" /> Allow access from phone (LAN)
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={!!info.lanEnabled}
                aria-labelledby="lan-switch-label"
                aria-busy={lanBusy}
                disabled={lanBusy}
                onClick={toggleLan}
                className="shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {lanBusy ? <Loader2 size={18} className="animate-spin text-text-dim" /> : (
                  <span className={`relative block h-6 w-11 rounded-full border transition-colors ${info.lanEnabled ? 'bg-accent/80 border-accent' : 'bg-white/[0.06] border-white/[0.14]'}`}>
                    <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${info.lanEnabled ? 'translate-x-5' : ''}`} />
                  </span>
                )}
              </button>
            </div>
            {!info.lanEnabled && <p className="text-[12px] text-text-mute">Off: the address works only from this computer.</p>}
            {lanErr && <p role="alert" className="text-[12px] text-error">{lanErr}</p>}
          </div>
          <p className="text-[13px] text-text-dim">Open this address in your phone's browser (same Wi-Fi network).</p>
          <p dir="rtl" className="text-[13px] text-text-dim">این آدرس را در مرورگر گوشی باز کن (همان شبکهٔ Wi-Fi).</p>
          <CopyField label="URL" value={info.url || ''} />
          <CopyField label="Token" value={info.token || ''} secret />
          {info.url && info.token && (
            <>
              <p className="text-[12px] text-text-mute">Or send this link to the phone: it opens the app already signed in (the token stays in the part of the link after #, which is never sent over the network).</p>
              <CopyField label="Sign-in link" value={`${info.url}/#t=${info.token}`} secret />
            </>
          )}
        </div>
      )}
    </section>
  );
}

function updateLabel(st) {
  if (!st) return 'Not checked yet';
  switch (st.state) {
    case 'checking': return 'Checking…';
    case 'downloading': return `Downloading ${st.version || 'update'}… ${st.percent || 0}%`;
    case 'downloaded': return `${st.version || 'Update'} ready: use the banner to restart and install`;
    case 'not-available': return 'You are up to date';
    case 'error': return `Check failed: ${st.error || 'unknown error'}`;
    case 'disabled': return `Updates unavailable: ${st.reason || 'disabled'}`;
    default: return 'Not checked yet';
  }
}

export default function SettingsPanel({ open, onClose, api, sessionId, projectPath = null, onCleared, onOpenUmami = () => {}, onOpenInvideo = () => {}, provider = { state: null, busy: false, recheck() {}, setChoice() {}, login() {} } }) {
  const [tab, setTab] = useState('general');
  const [budget, setBudget] = useState(100000);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [version, setVersion] = useState('1.0.0');
  const [umamiStatus, setUmamiStatus] = useState(null);
  const [invideoStatus, setInvideoStatus] = useState(null);
  const [updateStatus, setUpdateStatus] = useState(null);

  useEffect(() => {
    if (!open) return;
    setTab('general');
    setSaved(false);
    setErr('');
    setConfirming(false);
    api.getVersion?.().then((v) => v && setVersion(v)).catch(() => {});
    if (sessionId) api.token?.getStats?.(sessionId).then((s) => s?.budgetLimit && setBudget(s.budgetLimit)).catch(() => {});
    api.umami?.status?.().then((r) => setUmamiStatus(r)).catch(() => {});
    api.invideo?.state?.().then((r) => r && setInvideoStatus(r)).catch(() => {});
    api.update?.status?.().then((r) => r && setUpdateStatus(r)).catch(() => {});
    const offUpdate = api.update?.onStatus?.((r) => setUpdateStatus(r));
    const off = api.invideo?.onChanged?.((s) => s && setInvideoStatus(s));
    return () => { if (typeof off === 'function') off(); if (typeof offUpdate === 'function') offUpdate(); };
  }, [open, sessionId, api]);

  const checkUpdates = async () => {
    setUpdateStatus({ state: 'checking' });
    try { const r = await api.update.check(); if (r) setUpdateStatus(r); } catch { setUpdateStatus({ state: 'error', error: 'Check failed' }); }
  };

  const save = async () => {
    setErr('');
    const r = await api.token.setBudget(sessionId, Number(budget));
    if (r?.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } else setErr(r?.error || 'Failed to save.');
  };

  const clearAll = async () => {
    const r = await api.clearAllSessions();
    if (r?.ok) {
      setConfirming(false);
      onCleared();
      onClose();
    } else setErr(r?.error || 'Failed.');
  };

  const dangerDirty = useMemo(() => confirming, [confirming]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="fixed inset-0 z-40 bg-black/50" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.aside
            className="fixed left-0 top-0 bottom-0 z-50 w-[50vw] min-w-[460px] max-md:min-w-0 max-md:w-full max-w-[100vw] md:max-w-[92vw] bg-surface border-r border-line flex flex-col shadow-2xl"
            initial={{ x: -640 }}
            animate={{ x: 0 }}
            exit={{ x: -640 }}
            transition={{ type: 'spring', stiffness: 260, damping: 28 }}
          >
            {/* header */}
            <div className="flex items-center justify-between px-6 pt-6 pb-4 shrink-0">
              <h2 className="text-[19px] font-semibold text-text">Settings</h2>
              <button onClick={onClose} className="w-8 h-8 rounded-lg flex items-center justify-center text-text-mute hover:text-text hover:bg-white/5" aria-label="close">
                <X size={18} />
              </button>
            </div>

            {/* tab bar */}
            <div className="px-4 shrink-0">
              <div className="flex gap-1 overflow-x-auto pb-3 [scrollbar-width:none]">
                {TABS.map((t) => {
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => setTab(t.id)}
                      className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-[12.5px] font-medium transition-colors shrink-0 ${
                        active ? 'bg-accent/15 text-accent' : 'text-text-dim hover:text-text hover:bg-white/5'
                      } ${t.id === 'danger' && !active ? 'hover:text-error' : ''}`}
                    >
                      <t.Icon size={14} /> {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="h-px bg-white/[0.08] shrink-0" />

            {/* content */}
            <div className="flex-1 overflow-y-auto px-6 py-6">
              <AnimatePresence mode="wait">
                <motion.div
                  key={tab}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.15 }}
                  className="space-y-6"
                >
                  {tab === 'general' && (
                    <>
                      <section className="space-y-2.5">
                        <div className={sectionLabel}>Token budget</div>
                        <div className={`${card} space-y-3`}>
                          <div dir="rtl" className="text-[13px] text-text-dim">Token budget for this session</div>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              min="1"
                              value={budget}
                              disabled={!sessionId}
                              onChange={(e) => setBudget(e.target.value)}
                              className="flex-1 min-w-0 h-10 rounded-lg bg-bg border border-border px-3 text-[14px] text-text outline-none focus:border-accent disabled:opacity-40 select-text"
                            />
                            <button onClick={save} disabled={!sessionId} className="btn-glow h-10 px-4 rounded-lg text-[13px] text-black flex items-center gap-1.5 shrink-0">
                              <Save size={14} /> {saved ? 'Saved' : 'Save'}
                            </button>
                          </div>
                          {!sessionId && <div className="text-[11px] text-text-mute">Open a session first.</div>}
                        </div>
                      </section>

                      <section className="space-y-2.5">
                        <div className={sectionLabel}>Integrations</div>
                        <button type="button" onClick={onOpenUmami} className={rowBtn}>
                          <span>Umami Analytics</span>
                          <span className={`text-[11px] ${umamiStatus?.connected ? 'text-success' : 'text-text-mute'}`}>
                            {umamiStatus?.connected ? `Connected (${umamiStatus.url})` : 'Not connected'}
                          </span>
                        </button>
                        <button type="button" onClick={onOpenInvideo} className={rowBtn}>
                          <span>invideo CLI</span>
                          <span className={`text-[11px] ${invideoStatus?.status === 'installed' ? 'text-success' : invideoStatus?.status === 'failed' ? 'text-error' : 'text-text-mute'}`}>
                            {invideoStatus?.status === 'installed' ? `Installed (${invideoStatus.version || '?'})` : invideoStatus?.status === 'installing' ? 'Installing…' : invideoStatus?.status === 'failed' ? 'Install failed' : 'Not installed'}
                          </span>
                        </button>
                      </section>

                      <section className="space-y-2.5">
                        <div className={sectionLabel}>Updates</div>
                        <div className={`flex items-center justify-between gap-3 ${card} text-[13px]`}>
                          <span data-testid="update-status" className={`min-w-0 truncate text-[12px] ${updateStatus?.state === 'error' ? 'text-error' : 'text-text-dim'}`}>{updateLabel(updateStatus)}</span>
                          <button
                            type="button"
                            data-testid="update-check"
                            onClick={checkUpdates}
                            disabled={!api.update || updateStatus?.state === 'disabled' || ['checking', 'downloading', 'downloaded'].includes(updateStatus?.state)}
                            className="shrink-0 rounded-lg border border-white/[0.14] px-3 py-1.5 text-[12px] text-text hover:bg-white/[0.06] disabled:opacity-40"
                          >Check for updates</button>
                        </div>
                      </section>

                      <section className="space-y-2.5">
                        <div className={sectionLabel}>Theme</div>
                        <div className={`flex items-center justify-between ${card} text-[13px] text-text-dim opacity-60`}>
                          <span className="flex items-center gap-2"><Moon size={14} /> Dark</span>
                          <span className="text-[11px]">Coming soon</span>
                        </div>
                      </section>
                    </>
                  )}

                  {tab === 'provider' && <ProviderPanel provider={provider} api={api} labelCls={sectionLabel} embedded />}

                  {tab === 'blog' && <BlogConfigPanel api={api} projectPath={projectPath} open={open} labelCls={sectionLabel} embedded />}

                  {tab === 'usage' && <UsagePanel api={api} sessionId={sessionId} projectPath={projectPath} open={open} />}

                  {tab === 'installs' && <InstallsPanel api={api} open={open} labelCls={sectionLabel} />}

                  {tab === 'mobile' && <MobilePanel api={api} active={open && tab === 'mobile'} />}

                  {tab === 'danger' && (
                    <section className="space-y-2.5">
                      <div className={sectionLabel}>Danger zone</div>
                      {!dangerDirty ? (
                        <button
                          onClick={() => setConfirming(true)}
                          className="w-full flex items-center justify-center gap-2 rounded-xl border border-error/40 text-error text-[13px] py-3 hover:bg-error/10"
                        >
                          <Trash2 size={14} /> Clear all sessions history
                        </button>
                      ) : (
                        <div className="rounded-xl border border-error/50 bg-error/10 p-4 space-y-3">
                          <div className="text-[12.5px] text-error leading-relaxed">This removes every session and its usage data. This cannot be undone.</div>
                          <div className="flex gap-2">
                            <button onClick={clearAll} className="flex-1 rounded-lg bg-error text-text text-[13px] py-2 hover:bg-error">Yes, delete all</button>
                            <button onClick={() => setConfirming(false)} className="flex-1 rounded-lg border border-border text-text-dim text-[13px] py-2 hover:bg-white/5">Cancel</button>
                          </div>
                        </div>
                      )}
                      {err && <div className="text-[12px] text-error">{err}</div>}
                    </section>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            <div className="px-6 py-3 border-t border-white/[0.08] text-[11px] text-text-dim shrink-0">Damonix v{version}</div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
