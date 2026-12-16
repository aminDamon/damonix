// Browser/PWA implementation of the subset of window.damon that the mobile gateway exposes
// (src/main/mobile-gateway.js INVOKE map + EVENTS map). Used only when there is no Electron preload.
// Invokes: POST /api/invoke/<channel> with Authorization: Bearer <token>. Events: WebSocket /ws ({type:'auth', token}).
// Anything the gateway does not allow stays as in the demo stub that App.jsx passes in as `base`.

export const TOKEN_KEY = 'damon_mobile_token';
export const ERROR_KEY = 'damon_mobile_error';

export const getMobileToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
export const setMobileToken = (t) => { try { localStorage.setItem(TOKEN_KEY, String(t).trim()); } catch { /* storage blocked */ } };
export const takeMobileError = () => { try { const m = sessionStorage.getItem(ERROR_KEY); sessionStorage.removeItem(ERROR_KEY); return m || ''; } catch { return ''; } };

/**
 * A pairing link may carry the token in the URL fragment (`http://ip:4290/#t=<token>`). The fragment is never sent to
 * the server; it is stored and removed from the address bar before anything renders.
 */
export function adoptTokenFromHash() {
  try {
    const m = /[#&]t=([A-Za-z0-9_-]{16,256})/.exec(location.hash || '');
    if (!m) return false;
    setMobileToken(m[1]);
    history.replaceState(null, '', location.pathname + location.search);
    return true;
  } catch { return false; }
}

/** Check a token against the gateway before keeping it: 'ok' | 'unauthorized' | 'rate_limited' | 'unreachable'. */
export async function verifyMobileToken(token) {
  let res;
  try {
    res = await fetch(`${location.origin}/api/invoke/${encodeURIComponent('sessions:list')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${String(token).trim()}` },
      body: '{"args":[]}',
    });
  } catch { return 'unreachable'; }
  if (res.status === 401) return 'unauthorized';
  if (res.status === 429) return 'rate_limited';
  return res.ok ? 'ok' : 'unreachable';
}

/** Wrong/expired token: forget it and go back to the pairing screen (main.jsx shows it when no token is stored). */
function backToPairing(message) {
  try { localStorage.removeItem(TOKEN_KEY); sessionStorage.setItem(ERROR_KEY, message); } catch { /* storage blocked */ }
  if (typeof location !== 'undefined') location.reload();
}

export function createMobileBridge(base = {}) {
  const origin = location.origin;
  const wsUrl = origin.replace(/^http/, 'ws') + '/ws';
  const listeners = new Map(); // channel -> Set<cb>
  const pending = new Map(); // WS invoke id -> resolve
  let ws = null; let ready = false; let seq = 0; let attempt = 0; let timer = null; let stopped = false;
  let status = 'connecting'; // 'connecting' | 'online' | 'offline' (WebSocket state; drives the banner and the re-sync)
  const statusListeners = new Set();
  const setStatus = (next) => { if (next === status) return; status = next; for (const cb of statusListeners) { try { cb(next); } catch (err) { console.error('[mobile] status listener failed', err); } } };

  const emit = (channel, payload) => { for (const cb of listeners.get(channel) || []) { try { cb(payload); } catch (err) { console.error('[mobile] listener failed', err); } } };
  const failPending = () => { for (const r of pending.values()) r({ ok: false, error: 'Connection to the computer was lost.' }); pending.clear(); };

  function connect() {
    if (stopped || ws) return;
    const token = getMobileToken();
    if (!token) return;
    setStatus('connecting');
    let sock;
    try { sock = new WebSocket(wsUrl); } catch { ws = null; setStatus('offline'); timer = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 10000)); return; }
    ws = sock;
    sock.onopen = () => sock.send(JSON.stringify({ type: 'auth', token }));
    sock.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'ready') { ready = true; attempt = 0; setStatus('online'); }
      else if (m.type === 'event') emit(m.channel, m.payload);
      else if (m.type === 'result') { const r = pending.get(m.id); if (r) { pending.delete(m.id); r(m.result); } }
      else if (m.type === 'error' && m.code === 'UNAUTHORIZED') { stopped = true; backToPairing('The token was not accepted. Copy it again from Settings > Mobile on the computer.'); }
      else if (m.type === 'error' && m.code === 'RATE_LIMITED') { stopped = true; backToPairing('Too many wrong attempts. Wait a minute and try again.'); }
    };
    sock.onclose = () => {
      ready = false; ws = null; failPending();
      if (stopped) return;
      setStatus('offline');
      timer = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 10000)); // short backoff, capped
    };
    sock.onerror = () => { try { sock.close(); } catch { /* closed */ } };
  }
  connect();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden && !ws && !stopped) { clearTimeout(timer); attempt = 0; connect(); } });

  /** One invoke over HTTP (short calls). */
  async function invoke(channel, ...args) {
    let res;
    try {
      res = await fetch(`${origin}/api/invoke/${encodeURIComponent(channel)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getMobileToken()}` },
        body: JSON.stringify({ args }),
      });
    } catch { return { ok: false, error: 'Cannot reach the computer.' }; }
    if (res.status === 401) { backToPairing('The token was not accepted. Copy it again from Settings > Mobile on the computer.'); return { ok: false, code: 'UNAUTHORIZED' }; }
    if (res.status === 429) return { ok: false, code: 'RATE_LIMITED', error: 'Too many attempts. Wait a minute.' };
    try { return await res.json(); } catch { return { ok: false, error: 'Bad answer from the computer.' }; }
  }
  /** Long calls (a prompt can run for many minutes) go over the WebSocket so the HTTP request timeout cannot cut them; HTTP is the fallback. */
  function invokeLong(channel, ...args) {
    if (!ready || !ws) return invoke(channel, ...args);
    return new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      try { ws.send(JSON.stringify({ type: 'invoke', id, channel, args })); } catch { pending.delete(id); resolve({ ok: false, error: 'Connection to the computer was lost.' }); }
    });
  }
  const on = (channel) => (cb) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(cb);
    return () => listeners.get(channel)?.delete(cb);
  };

  /** Reconnect now (the banner's Retry button): skips the backoff wait. */
  function retry() {
    if (stopped) return;
    clearTimeout(timer);
    attempt = 0;
    if (ws) { const old = ws; ws = null; ready = false; try { old.onclose = null; old.close(); } catch { /* closed */ } failPending(); }
    connect();
  }

  // What the phone cannot do (file pickers, installs, editing the company): an honest error, never the demo stub's fake success.
  const desktopOnly = async () => ({ ok: false, code: 'DESKTOP_ONLY', error: 'Do this on the computer.' });
  const noEvents = () => () => {};
  // The demo stub's version of a group (files, rules, installs...) is invented data. On the phone every call answers
  // "do this on the computer" and every subscription is silent, so nothing fake is ever shown as if it were real.
  const unavailable = (group) => Object.fromEntries(Object.entries(group || {}).map(([k, v]) => [k, typeof v !== 'function' ? v : /^on[A-Z]/.test(k) ? noEvents : desktopOnly]));

  return {
    ...base,
    mobile: true,
    connection: {
      status: () => status,
      retry,
      /** Calls cb(status) now and on every change; returns an unsubscribe function. */
      onChange: (cb) => { statusListeners.add(cb); try { cb(status); } catch { /* listener error */ } return () => statusListeners.delete(cb); },
    },
    // A failed call comes back as { ok:false, error } on the phone; the UI expects the desktop shape, so never hand it an error object as data.
    listSessions: async () => {
      const r = await invoke('sessions:list');
      return r && Array.isArray(r.sessions) ? r : { sessions: [], activeSessionId: null, ok: false, error: (r && r.error) || 'Cannot reach the computer.' };
    },
    // A new chat in a project the computer has open, or in a new project (a folder picked with browseFolders). Deleting a chat is done on the computer.
    createSession: (projectPath, opts) => invoke('sessions:create', projectPath, { newChat: true, title: opts && opts.title }),
    browseFolders: (path) => invoke('mobile:browse', { path: path || '' }),
    // Chat history lives on the computer: the phone reads it on open and saves back (the computer merges, it never drops messages).
    chatLog: {
      load: async (sessionId) => { const r = await invoke('chatlog:load', sessionId); return r && r.ok ? r : { ok: false, messages: [], error: (r && r.error) || 'Cannot reach the computer.' }; },
      save: (sessionId, messages) => {
        // One call must stay under the gateway's 1 MB body limit (a bigger one is refused, and a socket message that big is dropped).
        let list = (Array.isArray(messages) ? messages : []).slice(-300).map((m) => ({ ...m, text: String(m.text || '').slice(0, 20000) }));
        while (list.length > 1 && JSON.stringify(list).length > 900000) list = list.slice(Math.ceil(list.length / 4));
        return invoke('chatlog:save', sessionId, list);
      },
    },
    renameSession: (id, title) => invoke('sessions:rename', id, title),
    pinSession: (id, pinned) => invoke('sessions:pin', id, !!pinned),
    setSessionPower: (id, power) => invoke('sessions:setPower', id, power),
    deleteSession: desktopOnly,
    pickFolder: async () => null, // the demo stub invents a folder; a phone cannot pick one on the computer
    selectSession: async () => {},
    sendPrompt: (prompt, sessionId, taskId, maxCostUsd) => invokeLong('agent:sendPrompt', prompt, sessionId, taskId, maxCostUsd),
    confirmationResponse: (allow, sessionId, taskId) => invoke('agent:confirmationResponse', allow, sessionId, taskId),
    onProgress: on('agent:progress'),
    onConfirmationRequired: on('agent:confirmationRequired'),
    onDialogResolved: on('dialog:resolved'),
    task: { ...base.task, onFinished: on('task:finished') },
    cabinet: {
      ...base.cabinet,
      list: async (projectPath) => { const r = await invoke('cabinet:list', projectPath); if (Array.isArray(r)) return r; throw new Error((r && r.error) || 'Cabinet unavailable.'); },
      mutate: (data) => invoke('cabinet:mutate', data),
      answer: (approvedIds, sessionId, taskId) => invoke('cabinet:answer', approvedIds, sessionId, taskId),
      onProposals: on('cabinet:proposals'),
      onChanged: on('cabinet:changed'),
    },
    fs: unavailable(base.fs),
    claudeMd: unavailable(base.claudeMd),
    seo: { ...unavailable(base.seo), getChecklist: async () => [], getStats: async () => null, getServerConfig: async () => null }, // the panel reads these as a list / object, not as { ok }
    resource: unavailable(base.resource),
    install: unavailable(base.install),
    agentCard: unavailable(base.agentCard),
    rules: { ...unavailable(base.rules), list: async () => ({ global: [], project: [] }) },
    // Company (Founder) and Autopilot mission: the real state of the computer, not the demo company the stub carries.
    founder: {
      get: (projectPath) => invoke('founder:get', { projectPath }),
      setMode: (projectPath, enabled, mode) => invoke('founder:set-mode', { projectPath, mode: mode || (enabled ? 'founder' : 'classic') }),
      onChanged: on('founder:changed'),
      onAutoTaskChat: noEvents,
      explain: desktopOnly, reflect: desktopOnly, action: desktopOnly, autoTask: desktopOnly, fire: desktopOnly, forget: desktopOnly, card: desktopOnly,
    },
    autopilot: {
      get: (projectPath) => invoke('autopilot:get', { projectPath }),
      control: (projectPath, action, opts) => invoke('autopilot:control', { ...(opts || {}), projectPath, action }),
      refreshAccount: (projectPath) => invoke('autopilot:account-refresh', { projectPath }),
      onChanged: on('autopilot:changed'),
      // Missions are started, edited and exported on the computer (file pickers); the advisor chat works from the phone.
      start: desktopOnly, update: desktopOnly, exportReport: desktopOnly,
      advisor: {
        get: (projectPath) => invoke('autopilot:advisor-get', { projectPath }),
        send: (projectPath, msg) => invokeLong('autopilot:advisor-send', { ...(msg || {}), projectPath }), // an answer can take minutes
        setModel: (projectPath, model) => invoke('autopilot:advisor-model', { projectPath, model }),
        reset: (projectPath) => invoke('autopilot:advisor-reset', { projectPath }),
        compact: (projectPath) => invokeLong('autopilot:advisor-compact', { projectPath }),
        apply: (projectPath, messageId, target) => invoke('autopilot:advisor-apply', { projectPath, messageId, target }),
        save: desktopOnly, // opens a save dialog on the computer
        onChanged: on('autopilot:advisor-changed'),
      },
    },
    goal: {
      ...base.goal,
      get: (sessionId) => invoke('goal:get', sessionId),
      start: (data) => invoke('goal:start', data),
      pause: (sessionId, goalId) => invoke('goal:pause', { sessionId, goalId }),
      resume: (sessionId, goalId) => invoke('goal:resume', { sessionId, goalId }),
      cancel: (sessionId, goalId) => invoke('goal:cancel', { sessionId, goalId }),
      raiseBudget: (sessionId, goalId, budgetUsd) => invoke('goal:raise-budget', { sessionId, goalId, budgetUsd }),
      answer: (sessionId, goalId, answer) => invoke('goal:answer', { sessionId, goalId, answer }),
      onUpdate: on('goal:update'),
      onBudgetReached: on('goal:budget-reached'),
    },
  };
}

// A pairing link (#t=<token>) signs the phone in. Runs when the module loads: App.jsx picks its api at load time and is
// evaluated after this module, so the token is already stored by then (main.jsx's own body would be too late).
if (typeof window !== 'undefined' && !window.damon) adoptTokenFromHash();
