import { useCallback, useEffect, useRef, useState } from 'react';

// Founder mode state of one project (main: founder-store.js via window.damon.founder). Reloads on 'founder:changed'.
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export function useFounder(api, projectPath) {
  const founderApi = api?.founder;
  const [state, setState] = useState(null);
  const [limits, setLimits] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  const current = useRef(projectPath);
  current.current = projectPath;

  const reload = useCallback(async () => {
    const id = ++request.current;
    if (!projectPath || !founderApi) { setState(null); return; }
    const r = await founderApi.get(projectPath).catch((err) => ({ ok: false, error: err.message }));
    if (id !== request.current || current.current !== projectPath) return;
    if (r?.ok) { setState(r.state || null); setLimits(r.limits || null); setError(''); } else setError(r?.error || 'Could not load founder mode.');
  }, [founderApi, projectPath]);

  useEffect(() => { setState(null); reload(); }, [reload]);
  useEffect(() => {
    if (!founderApi?.onChanged) return undefined;
    let timer = null;
    // Saves come in bursts (stats, lessons, log): coalesce them into one reload.
    const off = founderApi.onChanged((d) => {
      if (d?.projectPath && norm(d.projectPath) !== norm(current.current)) return;
      clearTimeout(timer);
      timer = setTimeout(reload, 150);
    });
    return () => { clearTimeout(timer); off?.(); };
  }, [founderApi, reload]);

  const setMode = useCallback(async (enabled) => {
    if (!founderApi || !projectPath) return { ok: false, error: 'Founder mode is only available in the desktop app.' };
    const r = await founderApi.setMode(projectPath, enabled).catch((err) => ({ ok: false, error: err.message }));
    if (r?.ok) setState(r.state || null);
    return r;
  }, [founderApi, projectPath]);

  return { state, limits, error, reload, setMode, enabled: !!state?.enabled };
}
