const { contextBridge, ipcRenderer, webUtils } = require('electron');
const { IPC, MAX_CONCURRENT_TASKS, MAX_TOTAL_TASKS } = require('../shared/constants');

const subscribe = (channel, cb) => {
  const h = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('damon', {
  limits: { maxConcurrentTasks: MAX_CONCURRENT_TASKS, maxTotalTasks: MAX_TOTAL_TASKS },
  chatLog: {
    load: (id) => ipcRenderer.invoke('chatlog:load', id),
    save: (id, messages) => ipcRenderer.invoke('chatlog:save', id, messages),
  },
  listSessions: () => ipcRenderer.invoke(IPC.SESSIONS_LIST),
  // opts: { newChat: true, title? } adds another independent chat on an already-known project folder.
  createSession: (projectPath, opts) => ipcRenderer.invoke(IPC.SESSION_CREATE, projectPath, opts),
  saveImage: (sessionId, mime, base64) => ipcRenderer.invoke(IPC.ATTACH_SAVE_IMAGE, { sessionId, mime, base64 }),
  renameSession: (id, title) => ipcRenderer.invoke(IPC.SESSION_RENAME, id, title),
  pinSession: (id, pinned) => ipcRenderer.invoke(IPC.SESSION_PIN, id, pinned),
  setSessionPower: (id, power) => ipcRenderer.invoke(IPC.SESSION_SET_POWER, id, power),
  onSessionUpdated: (cb) => subscribe(IPC.SESSION_UPDATED, cb),
  selectSession: (id) => ipcRenderer.invoke(IPC.SESSION_SELECT, id),
  deleteSession: (id, opts) => ipcRenderer.invoke(IPC.SESSION_DELETE, id, opts),
  getSettings: () => ipcRenderer.invoke(IPC.SETTINGS_GET),
  setSettings: (patch) => ipcRenderer.invoke(IPC.SETTINGS_SET, patch),
  // Which external tools (claude/codex CLI, python, node/npm/npx, git) are missing: [{ id, label, hint, affects }].
  checkTools: () => ipcRenderer.invoke(IPC.TOOLS_CHECK),
  pickFolder: () => ipcRenderer.invoke(IPC.PICK_FOLDER),
  sendPrompt: (prompt, sessionId, taskId, maxCostUsd) => ipcRenderer.invoke(IPC.SEND_PROMPT, prompt, sessionId, taskId, maxCostUsd),
  confirmationResponse: (allow, sessionId, taskId) => ipcRenderer.invoke(IPC.CONFIRMATION_RESPONSE, allow, sessionId, taskId),
  clearContext: (sessionId) => ipcRenderer.invoke(IPC.CLEAR_CONTEXT, sessionId),
  setAgentDisabled: (agentId, disabled) => ipcRenderer.invoke(IPC.AGENT_SET_DISABLED, agentId, disabled),
  email: {
    status: () => ipcRenderer.invoke(IPC.EMAIL_STATUS),
    connect: (p) => ipcRenderer.invoke(IPC.EMAIL_CONNECT, p),
    disconnect: () => ipcRenderer.invoke(IPC.EMAIL_DISCONNECT),
    setRead: (on) => ipcRenderer.invoke(IPC.EMAIL_SET_READ, on),
  },
  mediaKeys: {
    status: () => ipcRenderer.invoke(IPC.MEDIA_KEYS_STATUS),
    save: (p) => ipcRenderer.invoke(IPC.MEDIA_KEYS_SAVE, p),
    remove: (provider) => ipcRenderer.invoke(IPC.MEDIA_KEYS_REMOVE, { provider }),
    openSite: (provider) => ipcRenderer.invoke(IPC.MEDIA_KEYS_OPEN_SITE, { provider }),
  },
  umami: {
    status: () => ipcRenderer.invoke(IPC.UMAMI_STATUS),
    connect: (p) => ipcRenderer.invoke(IPC.UMAMI_CONNECT, p),
    disconnect: () => ipcRenderer.invoke(IPC.UMAMI_DISCONNECT),
  },
  // Read-only license/credit status; no plan-setting or decision logic is exposed to the renderer.
  license: {
    status: () => ipcRenderer.invoke(IPC.LICENSE_STATUS),
  },
  server: {
    status: (projectPath) => ipcRenderer.invoke(IPC.SERVER_STATUS, projectPath),
    signIn: (p) => ipcRenderer.invoke(IPC.SERVER_SIGN_IN, p),
    signOut: (p) => ipcRenderer.invoke(IPC.SERVER_SIGN_OUT, p),
    members: (p) => ipcRenderer.invoke(IPC.SERVER_MEMBERS, p),
    invite: (p) => ipcRenderer.invoke(IPC.SERVER_INVITE, p),
    revokeInvite: (p) => ipcRenderer.invoke(IPC.SERVER_REVOKE_INVITE, p),
    removeMember: (p) => ipcRenderer.invoke(IPC.SERVER_REMOVE_MEMBER, p),
    inbox: (p) => ipcRenderer.invoke(IPC.SERVER_INBOX, p),
    acceptInvite: (p) => ipcRenderer.invoke(IPC.SERVER_ACCEPT_INVITE, p),
    declineInvite: (p) => ipcRenderer.invoke(IPC.SERVER_DECLINE_INVITE, p),
    onInvitesChanged: (cb) => subscribe(IPC.SERVER_INVITES_CHANGED, cb),
    onMembersChanged: (cb) => subscribe(IPC.SERVER_MEMBERS_CHANGED, cb),
    onAccessLost: (cb) => subscribe(IPC.SERVER_ACCESS_LOST, cb),
  },
  blog: {
    getConfig: (projectPath) => ipcRenderer.invoke(IPC.BLOG_GET_CONFIG, projectPath),
    setConfig: (projectPath, config) => ipcRenderer.invoke(IPC.BLOG_SET_CONFIG, projectPath, config),
    getFormat: (projectPath) => ipcRenderer.invoke(IPC.BLOG_GET_FORMAT, projectPath),
    setFormat: (projectPath, format) => ipcRenderer.invoke(IPC.BLOG_SET_FORMAT, projectPath, format),
  },
  models: {
    get: (sessionId) => ipcRenderer.invoke(IPC.MODELS_GET, sessionId),
    setChoice: (sessionId, agent, modelId) => ipcRenderer.invoke(IPC.MODELS_SET_CHOICE, sessionId, agent, modelId),
    onChanged: (cb) => subscribe(IPC.MODELS_CHANGED, cb),
  },
  compressContext: (sessionId) => ipcRenderer.invoke(IPC.COMPRESS_CONTEXT, sessionId),
  onProgress: (cb) => subscribe(IPC.PROGRESS, cb),
  onAgentStatus: (cb) => subscribe('agent:status', cb),
  onFileChange: (cb) => subscribe(IPC.FILE_CHANGE, cb),
  onCommandRun: (cb) => subscribe(IPC.COMMAND_RUN, cb),
  cancelCommand: (sessionId, taskId, id) => ipcRenderer.invoke(IPC.COMMAND_CANCEL, sessionId, taskId, id),
  onConfirmationRequired: (cb) => subscribe(IPC.CONFIRMATION_REQUIRED, cb),
  onDialogResolved: (cb) => subscribe('dialog:resolved', cb), // the phone answered first: close the same dialog here
  getVersion: () => ipcRenderer.invoke('app:version'),
  setMobileLan: (on) => ipcRenderer.invoke('mobile:setLan', !!on), // persistent LAN switch; restarts the gateway, returns { ok, lanEnabled }
  getMobileInfo:() => ipcRenderer.invoke('mobile:getInfo'), // { url, token, enabled } for phone pairing; explicit user request only
  clearAllSessions: () => ipcRenderer.invoke('sessions:clearAll'),
  onWhyQuestion: (cb) => subscribe('why:question', cb),
  sendWhyAnswer: (answers, sessionId, taskId) => ipcRenderer.invoke('why:answer', answers, sessionId, taskId),
  why: {
    onQuestion: (cb) => subscribe('why:question', cb),
    sendAnswer: (answers, sessionId, taskId) => ipcRenderer.invoke('why:answer', answers, sessionId, taskId),
  },
  task: {
    pause: (sessionId, taskId) => ipcRenderer.invoke('task:pause', sessionId, taskId),
    resume: (sessionId, taskId) => ipcRenderer.invoke('task:resume', sessionId, taskId),
    cancel: (sessionId, taskId) => ipcRenderer.invoke('task:cancel', sessionId, taskId),
    inject: (sessionId, text, taskId) => ipcRenderer.invoke('task:inject', sessionId, text, taskId),
    pauseAgent: (sessionId, agent, taskId) => ipcRenderer.invoke('agent:pause', sessionId, agent, taskId),
    resumeAgent: (sessionId, agent, taskId) => ipcRenderer.invoke('agent:resume', sessionId, agent, taskId),
    cancelAgent: (sessionId, agent, taskId) => ipcRenderer.invoke('agent:cancel', sessionId, agent, taskId),
    onStarted: (cb) => subscribe(IPC.TASK_STARTED, cb),
    onFinished: (cb) => subscribe(IPC.TASK_FINISHED, cb),
    onDialogsClosed: (cb) => subscribe('task:dialogs-closed', cb),
    onAgentPaused: (cb) => subscribe('agent:paused', cb),
    onAgentResumed: (cb) => subscribe('agent:resumed', cb),
    onPaused: (cb) => subscribe('task:paused', cb),
    onResumed: (cb) => subscribe('task:resumed', cb),
    onCancelled: (cb) => subscribe('task:cancelled', cb),
    onBudgetExceeded: (cb) => subscribe('budget:exceeded', cb),
  },
  idea: {
    onProposals: (cb) => subscribe('idea:proposals', cb), // returns an unsubscribe fn
    select: (selectedIds, sessionId, taskId) => ipcRenderer.invoke('idea:selected', selectedIds, sessionId, taskId),
  },
  cabinet: {
    list: (projectPath) => ipcRenderer.invoke('cabinet:list', projectPath),
    source: (projectPath) => ipcRenderer.invoke('cabinet:source', projectPath),
    mutate: (data) => ipcRenderer.invoke('cabinet:mutate', data),
    answer: (approvedIds, sessionId, taskId) => ipcRenderer.invoke('cabinet:answer', approvedIds, sessionId, taskId),
    onProposals: (cb) => subscribe('cabinet:proposals', cb),
    onChanged: (cb) => subscribe('cabinet:changed', cb),
  },
  rules: {
    list: (projectPath) => ipcRenderer.invoke('rules:list', projectPath),
    mutate: (data) => ipcRenderer.invoke('rules:mutate', data),
    answer: (approvedIds, sessionId, taskId) => ipcRenderer.invoke('rules:answer', approvedIds, sessionId, taskId),
    onProposals: (cb) => subscribe('rules:proposals', cb),
    onChanged: (cb) => subscribe('rules:changed', cb),
  },
  install: {
    list: () => ipcRenderer.invoke('install:list'),
    answer: (approvedIds, sessionId, taskId, allowAddIds, selections, secrets) => ipcRenderer.invoke('install:answer', approvedIds, sessionId, taskId, allowAddIds, selections, secrets),
    allowlist: (payload) => ipcRenderer.invoke('install:allowlist', payload),
    check: (id) => ipcRenderer.invoke('install:check', { id }), // installed MCP server: health check again
    login: (id) => ipcRenderer.invoke('install:login', { id }), // remote MCP server: open the provider login
    keys: (id, values) => ipcRenderer.invoke('install:keys', { id, values }), // npm MCP server: store / clear its keys
    onProposals: (cb) => subscribe('install:proposals', cb),
    onChanged: (cb) => subscribe('install:changed', cb),
  },
  invideo: {
    state: () => ipcRenderer.invoke('invideo:state'),
    install: () => ipcRenderer.invoke('invideo:install'),
    cancel: () => ipcRenderer.invoke('invideo:cancel'),
    onChanged: (cb) => subscribe('invideo:changed', cb),
  },
  invideoMcp: {
    status: () => ipcRenderer.invoke(IPC.INVIDEO_MCP_STATUS),
    check: () => ipcRenderer.invoke(IPC.INVIDEO_MCP_CHECK),
    register: () => ipcRenderer.invoke(IPC.INVIDEO_MCP_REGISTER),
    authorize: () => ipcRenderer.invoke(IPC.INVIDEO_MCP_AUTHORIZE),
    openSite: () => ipcRenderer.invoke(IPC.INVIDEO_MCP_OPEN_SITE),
  },
  elevenLabsMcp: {
    status: () => ipcRenderer.invoke(IPC.ELEVENLABS_MCP_STATUS),
    check: () => ipcRenderer.invoke(IPC.ELEVENLABS_MCP_CHECK),
    register: () => ipcRenderer.invoke(IPC.ELEVENLABS_MCP_REGISTER),
    authorize: () => ipcRenderer.invoke(IPC.ELEVENLABS_MCP_AUTHORIZE),
    openSite: () => ipcRenderer.invoke(IPC.ELEVENLABS_MCP_OPEN_SITE),
  },
  auth: {
    state: () => ipcRenderer.invoke(IPC.AUTH_STATE),
    login: (username, password) => ipcRenderer.invoke(IPC.AUTH_LOGIN, username, password),
    register: (username, email, password) => ipcRenderer.invoke(IPC.AUTH_REGISTER, username, email, password),
    setup: (username, password) => ipcRenderer.invoke(IPC.AUTH_SETUP, username, password),
    change: (oldPassword, newPassword) => ipcRenderer.invoke(IPC.AUTH_CHANGE, oldPassword, newPassword),
    logout: () => ipcRenderer.invoke(IPC.AUTH_LOGOUT),
  },
  provider: {
    detect: () => ipcRenderer.invoke(IPC.PROVIDER_DETECT),
    limits: (id) => ipcRenderer.invoke(IPC.PROVIDER_LIMITS, id),
    set: (choice) => ipcRenderer.invoke(IPC.PROVIDER_SET, choice),
    login: (id) => ipcRenderer.invoke(IPC.PROVIDER_LOGIN, id),
    onChanged: (cb) => subscribe(IPC.PROVIDER_CHANGED, cb),
  },
  anthropicKey: {
    status: () => ipcRenderer.invoke(IPC.ANTHROPIC_KEY_STATUS),
    set: (key) => ipcRenderer.invoke(IPC.ANTHROPIC_KEY_SET, key),
    clear: () => ipcRenderer.invoke(IPC.ANTHROPIC_KEY_CLEAR),
  },
  apiKey: {
    status: (providerId) => ipcRenderer.invoke(IPC.API_KEY_STATUS, providerId),
    set: (providerId, key, extra) => ipcRenderer.invoke(IPC.API_KEY_SET, providerId, key, extra),
    clear: (providerId) => ipcRenderer.invoke(IPC.API_KEY_CLEAR, providerId),
    presets: () => ipcRenderer.invoke(IPC.API_KEY_PRESETS),
  },
  modelCatalog: {
    get: (providerId, opts) => ipcRenderer.invoke(IPC.MODEL_CATALOG_GET, providerId, opts),
    setEnabled: (providerId, modelId, enabled) => ipcRenderer.invoke(IPC.MODEL_CATALOG_SET_ENABLED, providerId, modelId, enabled),
  },
  skills: {
    list: (data) => ipcRenderer.invoke(IPC.SKILLS_LIST, data),
    setEnabled: (data) => ipcRenderer.invoke(IPC.SKILLS_SET_ENABLED, data),
    sync: (data) => ipcRenderer.invoke(IPC.SKILLS_SYNC, data),
    create: (data) => ipcRenderer.invoke(IPC.SKILLS_CREATE, data),
  },
  agentCard: {
    get: (agentId, projectPath) => ipcRenderer.invoke(IPC.AGENT_CARD_GET, { agentId, projectPath }),
    installSkill: (agentId, skillId) => ipcRenderer.invoke(IPC.AGENT_CARD_INSTALL_SKILL, { agentId, skillId }),
    removeSkill: (agentId, name, { scope, projectPath } = {}) => ipcRenderer.invoke(IPC.AGENT_CARD_REMOVE_SKILL, { agentId, name, scope, projectPath }),
  },
  update: {
    status: () => ipcRenderer.invoke(IPC.UPDATE_STATUS),
    check: () => ipcRenderer.invoke(IPC.UPDATE_CHECK),
    install: () => ipcRenderer.invoke(IPC.UPDATE_INSTALL),
    onStatus: (cb) => subscribe(IPC.UPDATE_STATUS, cb),
  },
  resource: {
    subscribe: () => ipcRenderer.invoke(IPC.RESOURCE_SUBSCRIBE),
    unsubscribe: () => ipcRenderer.invoke(IPC.RESOURCE_UNSUBSCRIBE),
    history: () => ipcRenderer.invoke(IPC.RESOURCE_HISTORY),
    onSample: (cb) => subscribe(IPC.RESOURCE_SAMPLE, cb),
  },
  schedule: {
    list: (sessionId) => ipcRenderer.invoke('schedule:list', sessionId),
    create: (data) => ipcRenderer.invoke('schedule:create', data),
    update: (id, patch) => ipcRenderer.invoke('schedule:update', id, patch),
    remove: (id) => ipcRenderer.invoke('schedule:delete', id),
    onChanged: (cb) => subscribe('schedule:changed', cb),
    onFire: (cb) => subscribe('schedule:fire', cb),
    ack: (taskId) => ipcRenderer.invoke('schedule:ack', taskId),
    result: (taskId, r) => ipcRenderer.invoke('schedule:result', taskId, r),
  },
  goal: {
    get: (sessionId) => ipcRenderer.invoke(IPC.GOAL_GET, sessionId),
    start: (data) => ipcRenderer.invoke(IPC.GOAL_START, data),
    pause: (sessionId, goalId) => ipcRenderer.invoke(IPC.GOAL_PAUSE, { sessionId, goalId }),
    resume: (sessionId, goalId) => ipcRenderer.invoke(IPC.GOAL_RESUME, { sessionId, goalId }),
    cancel: (sessionId, goalId) => ipcRenderer.invoke(IPC.GOAL_CANCEL, { sessionId, goalId }),
    raiseBudget: (sessionId, goalId, budgetUsd) => ipcRenderer.invoke(IPC.GOAL_RAISE_BUDGET, { sessionId, goalId, budgetUsd }),
    answer: (sessionId, goalId, answer) => ipcRenderer.invoke(IPC.GOAL_ANSWER, { sessionId, goalId, answer }),
    onUpdate: (cb) => subscribe(IPC.GOAL_UPDATE, cb),
    onBudgetReached: (cb) => subscribe(IPC.GOAL_BUDGET_REACHED, cb),
  },
  founder: {
    get: (projectPath) => ipcRenderer.invoke(IPC.FOUNDER_GET, { projectPath }),
    // mode (optional): 'classic' | 'founder' | 'autopilot'; without it `enabled` picks founder/classic.
    setMode: (projectPath, enabled, mode) => ipcRenderer.invoke(IPC.FOUNDER_SET_MODE, { projectPath, enabled, mode }),
    explain: (projectPath, agentId, lang, force) => ipcRenderer.invoke(IPC.FOUNDER_EXPLAIN, { projectPath, agentId, lang, force }),
    reflect: (projectPath) => ipcRenderer.invoke(IPC.FOUNDER_REFLECT, { projectPath }),
    action: (projectPath, id, status, note) => ipcRenderer.invoke(IPC.FOUNDER_ACTION, { projectPath, id, status, note }),
    autoTask: (projectPath, id, decision) => ipcRenderer.invoke(IPC.FOUNDER_AUTO_TASK, { projectPath, id, decision }),
    onAutoTaskChat: (cb) => subscribe('autotask:chat', cb),
    fire: (projectPath, employeeId) => ipcRenderer.invoke(IPC.FOUNDER_FIRE, { projectPath, employeeId }),
    forget: (projectPath, employeeId, memoryId) => ipcRenderer.invoke(IPC.FOUNDER_FORGET, { projectPath, employeeId, memoryId }),
    card: (projectPath, employeeId) => ipcRenderer.invoke(IPC.FOUNDER_CARD, { projectPath, employeeId }),
    onChanged: (cb) => subscribe(IPC.FOUNDER_CHANGED, cb),
  },
  // Autopilot mode (autopilot-store.js): one mission per project that aminDamon runs without approvals.
  autopilot: {
    get: (projectPath) => ipcRenderer.invoke(IPC.AUTOPILOT_GET, { projectPath }),
    start: (projectPath, mission) => ipcRenderer.invoke(IPC.AUTOPILOT_START, { ...(mission || {}), projectPath }),
    update: (projectPath, patch) => ipcRenderer.invoke(IPC.AUTOPILOT_UPDATE, { ...(patch || {}), projectPath }),
    control: (projectPath, action, opts) => ipcRenderer.invoke(IPC.AUTOPILOT_CONTROL, { ...(opts || {}), projectPath, action }),
    exportReport: (projectPath, missionId) => ipcRenderer.invoke(IPC.AUTOPILOT_EXPORT, { projectPath, missionId }),
    onChanged: (cb) => subscribe(IPC.AUTOPILOT_CHANGED, cb),
    refreshAccount: (projectPath) => ipcRenderer.invoke(IPC.AUTOPILOT_ACCOUNT, { projectPath }),
    advisor: {
      get: (projectPath) => ipcRenderer.invoke(IPC.AUTOPILOT_ADVISOR_GET, { projectPath }),
      send: (projectPath, msg) => ipcRenderer.invoke(IPC.AUTOPILOT_ADVISOR_SEND, { ...(msg || {}), projectPath }),
      setModel: (projectPath, model) => ipcRenderer.invoke(IPC.AUTOPILOT_ADVISOR_MODEL, { projectPath, model }),
      reset: (projectPath) => ipcRenderer.invoke(IPC.AUTOPILOT_ADVISOR_RESET, { projectPath }),
      compact: (projectPath) => ipcRenderer.invoke(IPC.AUTOPILOT_ADVISOR_COMPACT, { projectPath }),
      apply: (projectPath, messageId, target) => ipcRenderer.invoke(IPC.AUTOPILOT_ADVISOR_APPLY, { projectPath, messageId, target }),
      save: (projectPath, messageId) => ipcRenderer.invoke(IPC.AUTOPILOT_ADVISOR_SAVE, { projectPath, messageId }),
      onChanged: (cb) => subscribe(IPC.AUTOPILOT_ADVISOR_CHANGED, cb),
    },
  },
  seo: {
    getChecklist: (path) => ipcRenderer.invoke('seo:getChecklist', path),
    updateItem: (data) => ipcRenderer.invoke('seo:updateItem', data),
    getServerConfig: (path) => ipcRenderer.invoke('seo:getServerConfig', path),
    saveServerConfig: (data) => ipcRenderer.invoke('seo:saveServerConfig', data),
    getStats: (path) => ipcRenderer.invoke('seo:getStats', path),
    runItem: (data) => ipcRenderer.invoke('seo:runItem', data),
    onItemUpdated: (cb) => subscribe('seo:itemUpdated', cb), // returns an unsubscribe fn
  },
  fs: {
    files: (projectPath) => ipcRenderer.invoke(IPC.FS_FILES, { projectPath }),
    list: (projectPath, rel) => ipcRenderer.invoke(IPC.FS_LIST, { projectPath, rel }),
    read: (projectPath, rel) => ipcRenderer.invoke(IPC.FS_READ, { projectPath, rel }),
    readBinary: (projectPath, rel) => ipcRenderer.invoke(IPC.FS_READ_BINARY, { projectPath, rel }),
    mutate: (projectPath, action, rel, extra) => ipcRenderer.invoke(IPC.FS_MUTATE, { projectPath, action, rel, ...(extra || {}) }),
    // Absolute path of a File from a drag-and-drop (Electron removed File.path). '' when unavailable.
    pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
    // paths omitted -> opens a native multi-file picker in the main process first.
    import: (projectPath, rel, paths) => ipcRenderer.invoke(IPC.FS_IMPORT, { projectPath, rel, paths }),
  },
  claudeMd: {
    read: (projectPath) => ipcRenderer.invoke('claudemd:read', projectPath),
    write: (data) => ipcRenderer.invoke('claudemd:write', data),
  },
  trust: {
    get: () => ipcRenderer.invoke('trust:get'),
    vote: (agents, vote) => ipcRenderer.invoke('trust:vote', agents, vote),
    reset: () => ipcRenderer.invoke('trust:reset'),
  },
  token: {
    getStats: (sessionId) => ipcRenderer.invoke('token:getStats', sessionId),
    setBudget: (sessionId, limit) => ipcRenderer.invoke('token:setBudget', sessionId, limit),
    getHistory: (sessionId, limit) => ipcRenderer.invoke('token:getHistory', sessionId, limit),
    reset: (sessionId) => ipcRenderer.invoke('token:reset', sessionId),
    onWarning: (cb) => subscribe('token:warning', cb),
  },
  usage: {
    // opts: { scope: 'chat'|'project'|'app', range: '7d'|'30d'|'90d'|'all', sessionId?, projectPath? } -> { ok, report }
    report: (opts) => ipcRenderer.invoke('usage:report', opts),
  },
});
