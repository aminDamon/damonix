import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Lock, User, LogIn, KeyRound, UserPlus, Mail, LogOut, Eye, EyeOff, Loader2, AlertCircle, ShieldCheck } from 'lucide-react';

const MIN_PASSWORD = 8; // keep in sync with LIMITS.MIN_PASSWORD in src/main/auth.js (main re-validates)

const fmtWait = (ms) => {
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`;
};

/**
 * App login gate. Shown before the app when window.damon.auth exists (not in the browser-only preview).
 * Users are people ("aminDamon", "emad"), unrelated to the agent of the same name. A user without a password
 * goes through a forced "set your password" step on first login.
 */
export default function AuthGate({ children }) {
  const api = typeof window !== 'undefined' ? window.damon?.auth : null;
  const [state, setState] = useState(null);
  const [username, setUsername] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [showPw, setShowPw] = useState(false); // UI only

  const refresh = useCallback(async () => {
    try { setState(await api.state()); } catch { setState({ users: [], unlocked: false }); }
  }, [api]);
  useEffect(() => { if (api) refresh(); }, [api, refresh]);
  useEffect(() => {
    if (!lockedUntil) return undefined;
    const t = setInterval(() => { setNow(Date.now()); if (Date.now() >= lockedUntil) { setLockedUntil(0); setMsg(''); } }, 1000);
    return () => clearInterval(t);
  }, [lockedUntil]);

  if (!api) return children; // browser demo: no auth backend
  if (!state) return <div className="h-screen w-screen bg-bg" />;
  if (state.unlocked) {
    const signOut = async () => { const r = await api.logout(); if (r?.ok) setState(r); else window.alert(r?.error || 'Sign-out failed.'); };
    return (
      <>
        {children}
        <button type="button" onClick={signOut} title={`Sign out (${state.username})`}
          className="fixed bottom-2 left-2 z-50 flex items-center gap-1 h-6 px-2 rounded-full border border-line bg-black/60 text-[11px] text-text-dim hover:text-text hover:bg-black/80">
          <LogOut size={11} /> {state.username}
        </button>
      </>
    );
  }

  const register = mode === 'register';
  const user = register ? null : state.users.find((u) => u.username.toLowerCase() === username.trim().toLowerCase());
  const setup = !!user?.needsSetup;
  const locked = lockedUntil > now;

  const pick = (name) => { setUsername(name); setPw(''); setPw2(''); setMsg(''); };
  const switchMode = (m) => { setMode(m); setPw(''); setPw2(''); setMsg(''); setLockedUntil(0); };
  const submit = async (e) => {
    e.preventDefault();
    if (busy || locked) return;
    if (register) {
      if (pw.length < MIN_PASSWORD) return setMsg(`Password must be at least ${MIN_PASSWORD} characters.`);
      if (pw !== pw2) return setMsg('Passwords do not match.');
      setBusy(true);
      try {
        const r = await api.register(username.trim(), email.trim(), pw);
        if (r?.ok) { setPw(''); setPw2(''); setState(r); return; }
        setMsg(r?.error || 'Registration failed.');
      } catch (err) { setMsg(err.message || 'Registration failed.'); } finally { setBusy(false); }
      return;
    }
    if (!username.trim() || busy || locked) return;
    if (setup) {
      if (pw.length < MIN_PASSWORD) return setMsg(`Password must be at least ${MIN_PASSWORD} characters.`);
      if (pw !== pw2) return setMsg('Passwords do not match.');
    }
    setBusy(true);
    try {
      const r = setup ? await api.setup(user.username, pw) : await api.login(username.trim(), pw);
      if (r?.ok) { setPw(''); setPw2(''); setState(r); return; }
      if (r?.code === 'LOCKED') setLockedUntil(Date.now() + (r.retryAfterMs || 0));
      if (r?.code === 'SETUP_REQUIRED') await refresh();
      setMsg(r?.code === 'LOCKED' ? `Too many failed attempts. Try again in ${fmtWait(r.retryAfterMs || 0)}.`
        : r?.code === 'BAD_CREDENTIALS' && r.attemptsLeft != null ? `${r.error} (${r.attemptsLeft} attempts left)` : (r?.error || 'Sign-in failed.'));
      setPw('');
    } catch (err) { setMsg(err.message || 'Sign-in failed.'); } finally { setBusy(false); }
  };


  const inputCls = 'w-full h-10 rounded-xl bg-bg border border-border pl-9 pr-3 text-[13px] text-text placeholder:text-text-mute outline-none transition-all focus:border-accent focus:bg-bg focus:ring-1 focus:ring-accent/30';
  const iconCls = 'absolute left-3 top-3 text-text-mute pointer-events-none';
  const pwType = showPw ? 'text' : 'password';
  const eye = (
    <button type="button" tabIndex={-1} onClick={() => setShowPw((v) => !v)} title={showPw ? 'Hide password' : 'Show password'}
      className="absolute right-2 top-2 h-6 w-6 flex items-center justify-center rounded-md text-text-mute hover:text-text hover:bg-white/10 transition-colors">
      {showPw ? <EyeOff size={14} /> : <Eye size={14} />}
    </button>
  );
  const fieldAnim = { initial: { opacity: 0, y: -6, height: 0 }, animate: { opacity: 1, y: 0, height: 'auto' }, exit: { opacity: 0, y: -6, height: 0 }, transition: { duration: 0.18 } };
  const errText = msg ? (locked ? `Too many failed attempts. Try again in ${fmtWait(lockedUntil - now)}.` : msg) : '';

  return (
    <div className="relative h-screen w-screen flex items-center justify-center bg-bg text-text overflow-hidden">
      <motion.div aria-hidden className="pointer-events-none absolute -top-40 -left-32 h-96 w-96 rounded-full bg-accent/15 blur-3xl"
        animate={{ x: [0, 40, 0], y: [0, 30, 0] }} transition={{ duration: 14, repeat: Infinity, ease: 'easeInOut' }} />
      <motion.div aria-hidden className="pointer-events-none absolute -bottom-40 -right-32 h-96 w-96 rounded-full bg-accent/15 blur-3xl"
        animate={{ x: [0, -40, 0], y: [0, -30, 0] }} transition={{ duration: 16, repeat: Infinity, ease: 'easeInOut' }} />
      <motion.form onSubmit={submit} autoComplete="off"
        initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.35, ease: 'easeOut' }}
        className="relative w-[380px] max-w-[calc(100vw-2rem)] rounded-3xl border border-line bg-white/[0.04] backdrop-blur-xl p-7 max-md:p-5 space-y-4 shadow-2xl shadow-black/50">
        <div className="flex flex-col items-center gap-2 pb-1">
          <motion.div initial={{ scale: 0.6, rotate: -12 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 16 }}
            className="h-12 w-12 rounded-2xl bg-accent/15 border border-accent/40 flex items-center justify-center shadow-lg shadow-accent/20">
            {register ? <UserPlus size={22} className="text-accent" /> : <Lock size={22} className="text-accent" />}
          </motion.div>
          <div className="text-xl font-semibold tracking-tight">Damonix</div>
          <div className="text-[12px] text-text-dim">{register ? 'Create your account to get started' : 'Welcome back, sign in to continue'}</div>
        </div>
        <div className="relative grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/30 border border-line">
          {[['login', 'Sign in', LogIn], ['register', 'Register', UserPlus]].map(([m, label, Icon]) => (
            <button type="button" key={m} onClick={() => switchMode(m)}
              className={`relative z-10 flex items-center justify-center gap-1.5 h-8 rounded-lg text-[13px] transition-colors ${mode === m ? 'text-text' : 'text-text-dim hover:text-text'}`}>
              {mode === m && <motion.span layoutId="auth-tab" className="absolute inset-0 -z-10 rounded-lg border border-accent/50 bg-accent/20" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
              <Icon size={13} /> {label}
            </button>
          ))}
        </div>
        <AnimatePresence initial={false}>
          {!register && state.users.length > 0 && (
            <motion.div key="users" {...fieldAnim} className="overflow-hidden">
              <div className="flex flex-wrap gap-1.5">
                {state.users.map((u) => (
                  <motion.button type="button" key={u.id} onClick={() => pick(u.username)} whileHover={{ y: -1 }} whileTap={{ scale: 0.96 }}
                    className={`flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[12px] transition-colors ${username === u.username ? 'border-accent/60 bg-accent/15 text-text' : 'border-line text-text-dim hover:bg-white/5 hover:text-text'}`}>
                    <User size={11} /> {u.username}
                  </motion.button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="relative"><User size={14} className={iconCls} />
          <input type="text" value={username} onChange={(e) => { setUsername(e.target.value); setMsg(''); }} maxLength={254} autoFocus
            placeholder={register ? 'Username' : 'Username or email'} className={inputCls} /></div>
        <AnimatePresence initial={false}>
          {register && (
            <motion.div key="email" {...fieldAnim} className="overflow-hidden">
              <div className="relative"><Mail size={14} className={iconCls} />
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} placeholder="Email" className={inputCls} /></div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {(register || user || username.trim()) && (
            <motion.div key="pw" {...fieldAnim} className="overflow-hidden space-y-3">
              {setup && <div className="text-[12px] text-warning flex items-center gap-1.5 rounded-lg border border-warning/20 bg-warning/10 px-2.5 py-1.5"><KeyRound size={13} /> First login: choose your password.</div>}
              <div className="relative"><KeyRound size={14} className={iconCls} />
                <input type={pwType} value={pw} onChange={(e) => setPw(e.target.value)} placeholder={setup || register ? 'New password' : 'Password'}
                  maxLength={256} className={`${inputCls} !pr-9`} />{eye}</div>
              {(setup || register) && <div className="relative"><ShieldCheck size={14} className={iconCls} />
                <input type={pwType} value={pw2} onChange={(e) => setPw2(e.target.value)} placeholder="Repeat password"
                  maxLength={256} className={`${inputCls} ${pw2 && pw2 === pw ? '!border-success/50' : ''}`} /></div>}
              <motion.button type="submit" whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.98 }}
                disabled={busy || locked || !pw || !username.trim() || (register && !email.trim())}
                className="btn-glow w-full h-10 rounded-xl text-[13px] font-medium text-black flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed">
                {busy ? <Loader2 size={14} className="animate-spin" /> : register ? <UserPlus size={14} /> : <LogIn size={14} />}
                {register ? 'Create account' : setup ? 'Set password & sign in' : 'Sign in'}
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {errText && (
            <motion.div key={errText} role="alert" initial={{ opacity: 0, x: 0 }} animate={{ opacity: 1, x: [0, -6, 6, -4, 4, 0] }} exit={{ opacity: 0 }} transition={{ duration: 0.35 }}
              className="text-[12px] text-error flex items-start gap-1.5 rounded-lg border border-error/25 bg-error/10 px-2.5 py-2">
              <AlertCircle size={13} className="mt-0.5 shrink-0" /> <span>{errText}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.form>
    </div>
  );
}
