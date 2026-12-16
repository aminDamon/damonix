import { useCallback, useEffect, useState } from 'react';

// Models of one chat: aminDamon's model + every agent's chosen/effective model for the active provider.
// Refreshes when an agent's model is chosen (`models:changed`) and when the active provider changes.
export default function useModels(api, sessionId, activeProvider) {
  const [info, setInfo] = useState(null);
  const refresh = useCallback(async () => {
    if (!api?.models || !sessionId) { setInfo(null); return; }
    try {
      const r = await api.models.get(sessionId);
      setInfo(r?.ok ? r : null);
    } catch { setInfo(null); }
  }, [api, sessionId]);
  useEffect(() => {
    refresh();
    return api?.models?.onChanged?.((e) => { if (!e?.sessionId || e.sessionId === sessionId) refresh(); });
  }, [api, sessionId, activeProvider, refresh]);
  return info;
}
