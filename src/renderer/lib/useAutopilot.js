import { useCallback, useEffect, useRef, useState } from 'react';

// Autopilot mission state of one project (main: autopilot-store.js via window.damon.autopilot), plus the Claude account's
// limits (account). Reloads on 'autopilot:changed' and once a minute (the pace moves with the clock).
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export function useAutopilot(api, projectPath) {
  const ap = api?.autopilot;
  const [state, setState] = useState(null);
  const [limits, setLimits] = useState(null);
  const [account, setAccount] = useState(null); // the Claude 5-hour/weekly limits + calibration (usage-calibration.js)
  const [error, setError] = useState('');
  const request = useRef(0);
  const current = useRef(projectPath);
  current.current = projectPath;

  const reload = useCallback(async () => {
    const id = ++request.current;
    if (!projectPath || !ap) { setState(null); return null; }
    const r = await ap.get(projectPath).catch((err) => ({ ok: false, error: err.message }));
    if (id !== request.current || current.current !== projectPath) return r;
    if (r?.ok) { setState(r.state || null); setLimits(r.limits || null); if (r.account !== undefined) setAccount(r.account); setError(''); } else setError(r?.error || 'Could not load Autopilot.');
    return r; // the mode switch checks it (an app whose main process predates Autopilot answers without it)
  }, [ap, projectPath]);

  useEffect(() => { setState(null); reload(); }, [reload]);
  useEffect(() => {
    if (!ap?.onChanged) return undefined;
    let timer = null;
    const off = ap.onChanged((d) => {
      if (d?.projectPath && norm(d.projectPath) !== norm(current.current)) return;
      clearTimeout(timer);
      timer = setTimeout(reload, 150); // usage events come in bursts
    });
    const tick = setInterval(reload, 60000);
    return () => { clearTimeout(timer); clearInterval(tick); off?.(); };
  }, [ap, reload]);

  const call = useCallback(async (fn) => {
    if (!ap || !projectPath) return { ok: false, error: 'Autopilot is only available in the desktop app.' };
    const r = await fn().catch((err) => ({ ok: false, error: err.message }));
    if (r?.ok && r.state !== undefined) setState(r.state || null);
    return r;
  }, [ap, projectPath]);

  const start = useCallback((mission) => call(() => ap.start(projectPath, mission)), [ap, projectPath, call]);
  const update = useCallback((patch) => call(() => ap.update(projectPath, patch)), [ap, projectPath, call]);
  const control = useCallback((action, opts) => call(() => ap.control(projectPath, action, opts)), [ap, projectPath, call]);
  const exportReport = useCallback((missionId) => call(() => ap.exportReport(projectPath, missionId)), [ap, projectPath, call]);
  const refreshAccount = useCallback(async () => {
    if (!ap?.refreshAccount || !projectPath) return null;
    const r = await ap.refreshAccount(projectPath).catch((err) => ({ ok: false, error: err.message }));
    if (r?.ok) { setAccount(r.account || null); reload(); }
    return r;
  }, [ap, projectPath, reload]);

  return { state, limits, account, error, reload, start, update, control, exportReport, refreshAccount, api: ap, projectPath, on: !!state?.on, mission: state?.mission || null };
}
