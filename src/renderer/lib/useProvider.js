import { useCallback, useEffect, useState } from 'react';

// Shared provider connection state (main process owns it; `provider:changed` pushes updates).
export default function useProvider(api) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const recheck = useCallback(async () => {
    if (!api?.provider) return null;
    setBusy(true);
    try {
      const r = await api.provider.detect();
      if (r?.state) setState(r.state);
      return r?.state || null;
    } catch { return null; } finally { setBusy(false); }
  }, [api]);
  useEffect(() => {
    if (!api?.provider) return undefined;
    recheck();
    return api.provider.onChanged?.((s) => setState(s));
  }, [api, recheck]);
  const setChoice = useCallback(async (choice) => {
    const r = await api?.provider?.set?.(choice);
    if (r?.state) setState(r.state);
    return r;
  }, [api]);
  // Opens the login terminal, then re-checks every 4 s (up to 3 min) until that provider reports logged in.
  const login = useCallback(async (id) => {
    const r = await api?.provider?.login?.(id);
    if (r && r.ok === false) return r;
    const until = Date.now() + 180000;
    const poll = async () => {
      const s = await recheck();
      if (s?.providers?.[id]?.loggedIn || Date.now() > until) return;
      setTimeout(poll, 4000);
    };
    setTimeout(poll, 4000);
    return r;
  }, [api, recheck]);
  return { state, busy, recheck, setChoice, login };
}
