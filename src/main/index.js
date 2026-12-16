﻿const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, crashReporter, net } = require('electron');
const { createEmailService } = require('./email-connect');
const { createUmamiService } = require('./umami-connect');
const { createMediaService, PROVIDERS: MEDIA_PROVIDERS } = require('./media-service');
const { hardenWebContents, hardenSession, installCrashHandlers } = require('./hardening');
const { checkTools } = require('./startup-check');
const { setupAutoUpdate } = require('./auto-update');
const path = require('path');
const fs = require('fs');
const Store = require('electron-store');
const { v4: uuid } = require('uuid');
const { AgentManager } = require('./agent-manager');
const { runPrompt, TaskControl, formatAnswers } = require('./orchestrator');
const TokenWatcher = require('./token-watcher');
const { createUsageLedger } = require('./usage-ledger');
const { buildReport } = require('./usage-report');
const { createCreditMeter } = require('./credit-meter');
const { createResourceMonitor } = require('./resource-monitor');
const SeoStore = require('./seo-store');
const CabinetStore = require('./cabinet-store');
const Bindings = require('./storage/bindings');
const { createServerLink, DEFAULT_SERVER_URL } = require('./server-link');
const { createLicenseClient } = require('./license-client');
const { checkLicenseGate, mcToUsd } = require('./license-gate');
const { createLicenseStore } = require('./license-store');
const { licensePublicKeys } = require('./license-keys');
const { licenseEnforced, OWNER_KEY_FILE } = require('./license-enforce');
const { createFeatureGate, FEATURES } = require('./license-features');
const { createServerSync } = require('./server-sync');
const RulesStore = require('./rules-store');
const InstallStore = require('./install-store');
const installer = require('./installer');
const { createInvideoInstaller } = require('./invideo-installer');
const { createInvideoMcp, createElevenLabsMcp, createRemoteMcp } = require('./invideo-mcp');
const { McpSecrets } = require('./mcp-secrets');
const { probeStdio } = require('./mcp-probe');
const founderConnectors = require('./founder-connectors');
const { POWER_LEVELS, normalizePower } = require('./power-level');
const { parseSeoResults } = require('./seo-store');
const TrustStore = require('./trust-store');
const { IPC, AGENT_IDS, MAX_CONCURRENT_TASKS, MAX_TOTAL_TASKS, MODEL_CATALOG, MODEL_DEFAULT_LABEL, EFFORT_LEVELS, EFFORT_DEFAULT_LABEL } = require('../shared/constants');
const chats = require('./chats');
const blogConfig = require('./blog-config');
const fsGuard = require('./fs-guard');
const skillsManager = require('./skills-manager');
const agentSkills = require('./agent-skills');
const agentCatalog = require('./agent-catalog');
const { prepareSkill, choiceManifest, existingSkill } = require('./skill-proposals');
const { getProfile: getAgentProfile } = require('./agent-profiles');
const providers = require('./providers');
const { readAccountLimits } = require('./providers/account-limits');
const { createApiKeyStore } = require('./api-key-secrets');
const { createEnabledModelsStore } = require('./enabled-models-store');
const modelCatalog = require('./providers/model-catalog');
const { createAuth } = require('./auth');
const { createUserStore } = require('./user-store');
const { createCachedStore } = require('./cached-store');
// Keep using the pre-rename (damon-agent) userData folder when it holds the user's data. Must run before any app.getPath('userData') use.
require('./userdata-compat').applyUserDataCompat(app);
// Dev run (`npm run dev`) gets its own userData folder so it can run next to the installed exe: the single-instance lock
// and every store are keyed by userData, so the two copies no longer collide. DAMON_DEV_SHARED_DATA=1 opts out (then
// the exe must be closed first).
if (!app.isPackaged && process.env.NODE_ENV !== 'production' && process.env.DAMON_DEV_SHARED_DATA !== '1') {
  app.setPath('userData', `${app.getPath('userData')}-dev`);
}
// Provider agents run on: the resolved active one (persisted by refreshProvider), Claude Code until detection has run.
const activeProviderId = () => {
  const v = store.get('settings.activeProvider');
  return providers.IDS.includes(v) ? v : 'claude';
};

// Dev server only when running unpackaged and not via `npm run preview`.
const isDev = !app.isPackaged && process.env.NODE_ENV !== 'production';
// License system switch: always on in packaged builds, opt-in (DAMON_LICENSE_ENFORCE=1) in dev. See license-enforce.js.
// Owner local mode: the owner account on a machine that holds <userData>/owner.key runs without the license server.
let ownerKeyCache; // undefined = not read yet, null = no key file on this machine
const readOwnerKey = () => {
  if (ownerKeyCache === undefined) {
    try { ownerKeyCache = require('fs').readFileSync(path.join(app.getPath('userData'), OWNER_KEY_FILE), 'utf8'); } catch { ownerKeyCache = null; }
  }
  return ownerKeyCache;
};
// [FREE-BUILD] License system turned off: no credits, no plan, no license server. To restore, uncomment the body below.
const licenseEnforcedNow = () => false;
// const licenseEnforcedNow = () => {
//   if (!app.isPackaged) return licenseEnforced({ packaged: false });
//   const user = store.currentUser();
//   return licenseEnforced({ packaged: true, user, ownerKey: user ? readOwnerKey() : null });
// };

// Global crash handlers: log to <userData>/crash.log and keep the app alive instead of dying silently.
// Native (Crashpad) crash dumps stay on this machine under <userData>/Crashpad: nothing is uploaded anywhere.
try { crashReporter.start({ uploadToServer: false, compress: true }); } catch (err) { console.warn('[crash] crashReporter unavailable:', err.message); }
installCrashHandlers({ logDir: app.getPath('userData'), showError: (title, body) => dialog.showErrorBox(title, body) });

// Only one copy of the app at a time (two would fight over the stores and the agent processes): a second launch
// just brings the first window to the front.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();
app.on('second-instance', () => {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); }
});

const STORE_DEFAULTS = {
  sessions: [],
  activeSessionId: null,
  chatLogs: {}, // sessionId -> [{ id, role, text, trail?, error? }] shown in the chat sidebar
  settings: { theme: 'dark', claudeBin: 'claude' },
};
// rootStore = config.json: the account registry ('auth') and ALL data of the legacy owner aminDamon (left in place,
// never migrated). `store` is the per-user view the rest of the app uses (see user-store.js).
// Both are cached in memory (cached-store.js): electron-store alone re-reads the whole file on every get.
const cachedStores = [];
const openStore = (options) => {
  const s = createCachedStore(new Store(options));
  cachedStores.push(s);
  return s;
};
const flushStores = () => cachedStores.forEach((s) => s.flush());
process.on('exit', flushStores); // covers app.exit, which skips the quit events
const rootStore = openStore({ defaults: STORE_DEFAULTS });
const store = createUserStore({
  rootStore,
  ownerUsername: 'aminDamon',
  defaults: STORE_DEFAULTS,
  createUserStoreFile: (name) => openStore({ name, cwd: path.join(app.getPath('userData'), 'users'), defaults: STORE_DEFAULTS }),
});

const tokenWatcher = new TokenWatcher(store);
// Permanent usage records (Usage panel: this chat / project / app). Unlike tokenWatcher it survives Clear context and chat deletion.
const usageLedger = createUsageLedger({ store, resolveProject: (sid) => { const s = getSessions().find((x) => x.id === sid); return s ? s.projectPath : null; } });
let licenseClient = null; // created below (it needs serverLink); the meter reaches it lazily
const creditMeter = createCreditMeter({
  store,
  // Only when the license system is on: the license client owns the persistent outbox and the lease (balance - pending).
  sink: (rec) => (licenseEnforcedNow() && licenseClient ? licenseClient.recordUsage(rec) : { ok: false }),
});
const seoStore = new SeoStore(store);
// Both stores share one binding registry (store key 'sharedProjects'): a project path without a binding stays local.
const storageBindings = new Bindings(store);
// Server sign-in + bind/invite/members bridge. Its credentials (token sealed with safeStorage) are what lets the two
// stores reach a bound project; IPC handlers are registered next to the Umami ones below.
// localIdentity: the person already unlocked the app (local login), so the shared server reuses that same
// username, authenticated with a per-user secret generated once and never shown — no separate server
// sign-in step, no password prompt for sharing a project.
const serverSecret = () => {
  const s = store.get('settings') || {};
  if (s.serverSecret) return s.serverSecret;
  const next = require('crypto').randomBytes(32).toString('base64url');
  store.set('settings', { ...s, serverSecret: next });
  return next;
};
let adoptLocalImpl = null; // set once the stores exist (they need serverLink.credentials first)
const serverLink = createServerLink({
  adoptLocal: (projectPath) => (adoptLocalImpl ? adoptLocalImpl(projectPath) : Promise.resolve({ skipped: 0 })),
  getRecords: () => (store.get('settings') || {}).serverAccounts || {},
  setRecords: (map) => { store.set('settings', { ...(store.get('settings') || {}), serverAccounts: map }); },
  safeStorage,
  bindings: storageBindings,
  localIdentity: () => { const u = store.currentUser && store.currentUser(); return u ? { username: u, secret: serverSecret() } : null; },
});
// License client: short-lived signed token + offline usage outbox, state sealed with safeStorage in <userData>/license.bin.
// It rides the same pinned transport / server session as serverLink. DORMANT in dev unless DAMON_LICENSE_ENFORCE=1; always on when packaged (no license UI and no
// task gate are wired yet; embed the server's public keys in license-keys.js first). Gate for new tasks: licenseClient.canStartTask().
licenseClient = createLicenseClient({
  store: createLicenseStore({ file: path.join(app.getPath('userData'), 'license.bin'), safeStorage }),
  keys: licensePublicKeys({ packaged: app.isPackaged }),
  request: (method, p, body) => serverLink.client.request(DEFAULT_SERVER_URL(), method, p, body),
  ensureSession: () => serverLink.ensureAccount(),
  dropSession: () => serverLink.dropSession(),
  label: `Damonix (${process.platform})`,
  log: (m) => console.log(`[license] ${m}`),
});
app.on('before-quit', () => licenseClient.stop());
// Feature flags (goal / gmail / blog) from the signed token's `features`. Main process only; dormant in dev unless DAMON_LICENSE_ENFORCE=1; always on when packaged.
// Guards are repeated at several independent points (IPC handler + launch/service code behind it); error code FEATURE_LOCKED.
const featureGate = createFeatureGate({ getStatus: () => licenseClient.getStatus(), enforced: licenseEnforcedNow });
const cabinetStore = new CabinetStore(store, { bindings: storageBindings, credentials: serverLink.credentials, client: serverLink.client });
adoptLocalImpl = (projectPath) => cabinetStore.adoptLocal(projectPath);
const rulesStore = new RulesStore(store);
const installStore = new InstallStore(path.join(app.getPath('userData'), InstallStore.FILE_NAME)); // skill/MCP install requests, pending queue + history + allowlist
const mcpSecrets = new McpSecrets(path.join(app.getPath('userData'), 'mcp-secrets.json'), safeStorage); // API keys of installed MCP servers (encrypted)
try { installStore.expireStale(); } catch (err) { console.error('[install] could not expire stale requests:', err.message); }
// invideo CLI installer: pinned npm package installed only into <userData>/invideo-cli (see invideo-installer.js); progress goes to the renderer as 'invideo:changed'.
const invideoInstaller = createInvideoInstaller({ baseDir: path.join(app.getPath('userData'), 'invideo-cli') });
invideoInstaller.subscribe((state) => send('invideo:changed', state));
const agentSkillsDir = () => path.join(app.getPath('userData'), 'agent-skills');
const accountSkillKey = () => agentSkills.storageKey((store.currentUser() || '').toLowerCase());
const installCtx = () => ({
  mcpRoot: path.join(app.getPath('userData'), 'mcp-servers'),
  home: require('os').homedir(),
  tmpRoot: require('os').tmpdir(),
  file: installStore.file,
  agentSkillsDir: agentSkillsDir(),
  accountKey: accountSkillKey(),
  accountSkillsRoot: path.join(app.getPath('userData'), 'chat-agent-skills', accountSkillKey()),
  // MCP servers: register a remote one with the provider CLI, read its login state, or start an npm one once (health check).
  registerRemote: async (rec, src) => {
    const svc = remoteMcp(rec.name, src.url);
    const r = await svc.register();
    if (!r.ok) return r;
    const st = await svc.check();
    return { ok: true, auth: st.state || 'unknown' };
  },
  checkRemote: (rec) => remoteMcp(rec.name, rec.result.server.url).check(),
  probe: (rec) => probeStdio(installStore.mcpServersFor(rec.agents[0])[`inst_${rec.name.replace(/[^a-z0-9_]/g, '_')}`] || rec.result.server, {
    vars: installStore.mcpEnvFor(rec.agents[0], (n) => mcpSecrets.get(n)),
    baseEnv: installer.scrubbedEnv(),
  }),
});
// The register / login / status helper of one remote MCP server (same code path as the InVideo / ElevenLabs connectors).
const remoteMcp = (name, url) => createRemoteMcp(name, url, {
  homeDir: require('os').homedir(),
  getClaudeBin: () => rootStore.get('settings.claudeBin'),
  getCodexBin: () => rootStore.get('settings.codexBin'),
  getProvider: activeProviderId,
  openExternal: (u) => shell.openExternal(u),
});
// The key an installed MCP server is granted under for this agent: founder employees per project (founders.grantKey).
const mcpGrantKey = (sessionId, agentId) => {
  const projectPath = sessionId && isFounderEmployee(sessionId, agentId) ? manager.sessions.get(sessionId)?.projectPath : null;
  return { key: projectPath ? founders.grantKey(projectPath, agentId) : agentId, projectPath };
};
// After an install / login / key change: idle processes of the granted agents restart on their next message (context kept).
function refreshAgentsFor(rec) {
  if (!manager || !rec || !Array.isArray(rec.agents)) return;
  for (const { sessionId, agent } of manager.mainAgents()) {
    try { if (rec.agents.includes(mcpGrantKey(sessionId, agent).key)) manager.refreshAgentTools(sessionId, agent); } catch { /* gone */ }
  }
}
// Human label for the agents of a record (a founder grant key "f1a2b3c4-dev" reads as "dev").
const grantLabel = (rec) => (rec.agents || []).map((a) => String(a).replace(/^f[0-9a-f]{8}-/, '')).join(', ');
// Use Chromium's proxy settings for verified catalog downloads.
const skillDownload = net && typeof net.fetch === 'function' ? async (url, timeoutMs) => {
  const res = await net.fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error', cache: 'no-store', credentials: 'omit' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
} : undefined;
const trustStore = new TrustStore(store);
const { Scheduler } = require('./scheduler');
let sendPromptImpl = null; // set in registerIpc; scheduled runs reuse the exact SEND_PROMPT flow
const scheduler = new Scheduler(store, {
  // Only fire when the chat exists and both the per-chat and app-wide task slots are free (otherwise wait for the next tick).
  canRun: (s) => getSessions().some((x) => x.id === s.sessionId)
    && runningIn(s.sessionId).length < MAX_CONCURRENT_TASKS && tasks.size < MAX_TOTAL_TASKS && !!sendPromptImpl && !!manager,
  run: (s) => runScheduled(s),
  onChange: () => send('schedule:changed', {}),
});
// A due schedule is handed to the renderer, which sends it exactly like a typed prompt (user bubble, task row,
// progress, reply). The renderer acks right away and reports the result at the end. If no window acks within
// SCHEDULE_ACK_MS (window closed / still loading), the prompt runs headless as before so it is never lost.
// `scheduledTaskIds` holds main-chosen task ids, so only those runs skip the interactive BUDGET_REQUIRED check.
const SCHEDULE_ACK_MS = 8000;
const scheduledTaskIds = new Set();
const scheduleWaiters = new Map(); // taskId -> { acked, resolve, timer }
function runScheduled(s) {
  const taskId = uuid();
  scheduledTaskIds.add(taskId);
  return new Promise((resolve) => {
    const done = (r) => { const w = scheduleWaiters.get(taskId); if (w) clearTimeout(w.timer); scheduleWaiters.delete(taskId); scheduledTaskIds.delete(taskId); resolve(r); };
    const w = { acked: false, resolve: done, timer: null };
    w.timer = setTimeout(() => {
      if (w.acked) return;
      scheduleWaiters.delete(taskId);
      Promise.resolve(sendPromptImpl(null, s.prompt, s.sessionId, taskId)).then(done, (e) => done({ ok: false, error: e?.message || String(e) }));
    }, SCHEDULE_ACK_MS);
    scheduleWaiters.set(taskId, w);
    send('schedule:fire', { scheduleId: s.id, sessionId: s.sessionId, prompt: s.prompt, title: s.title || '', taskId });
  });
}
// Auto tasks (founder mode, auto-tasks.js): recurring work aminDamon proposed and the user approved. Every run gets a
// NEW chat in the sidebar and is sent like a typed prompt (runScheduled), so the user can watch it. A run only starts
// while the internet is reachable; a slot that comes due offline (or while every task slot is busy) waits and starts at
// the first later tick that can run it.
const { AutoTaskRunner, runPrompt: autoTaskPrompt } = require('./auto-tasks');
let createChatImpl = null; // set in registerIpc (same code path as "New chat")
let onlineCache = { at: 0, ok: false };
async function isOnline() {
  if (Date.now() - onlineCache.at < 60000) return onlineCache.ok;
  let ok = false;
  if (!net || (typeof net.isOnline === 'function' && !net.isOnline())) ok = false;
  else {
    // A real request: "a network adapter is up" is not "the AI provider is reachable". Any HTTP answer counts.
    for (const url of ['https://api.anthropic.com/', 'https://api.openai.com/']) {
      try { await net.fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(6000), cache: 'no-store', credentials: 'omit' }); ok = true; break; } catch { /* try the next one */ }
    }
  }
  onlineCache = { at: Date.now(), ok };
  return ok;
}
const autoTaskRunner = new AutoTaskRunner({
  // Autopilot projects: an auto task is a mission work session and follows the mission (paused, out of budget, ended).
  list: () => (founders ? founders.activeAutoTasks() : []).filter(({ projectPath, task }) => !autopilotMain?.holdAutoTask(projectPath, task.id)),
  isOnline,
  canStart: () => tasks.size < MAX_TOTAL_TASKS && !!sendPromptImpl && !!manager && !!createChatImpl,
  start: async (projectPath, task, slot) => {
    const title = `⏰ ${task.title} · ${slot.manual ? 'manual run' : slot.attempt ? `${slot.time} (retry ${slot.attempt})` : slot.time}`;
    const r = await createChatImpl(projectPath, { newChat: true, title, activate: false, autoTask: { id: task.id, slot: slot.key } });
    if (!r || !r.ok) throw new Error(r && r.error ? r.error : 'Could not create the chat');
    send('autotask:chat', { session: r.session });
    const done = runScheduled({ id: `auto:${task.id}`, sessionId: r.session.id, prompt: autoTaskPrompt(task, slot, Date.now()), title: task.title });
    return { sessionId: r.session.id, done };
  },
  began: (projectPath, id, slot, sessionId) => {
    if (!founders) return;
    founders.autoTaskBegan(projectPath, id, slot, sessionId);
    try { autopilotMain?.autoTaskBegan(projectPath, id, founders.get(projectPath)?.autoTasks?.find((t) => t.id === id)?.title || 'Work session', sessionId); } catch (err) { console.error('[autopilot] run record failed:', err.message); }
  },
  finished: (projectPath, id, slot, r) => {
    if (!founders) return;
    founders.autoTaskFinished(projectPath, id, slot, r);
    try { autopilotMain?.autoTaskFinished(projectPath, id, r); } catch (err) { console.error('[autopilot] run end failed:', err.message); }
  },
  setWaiting: (projectPath, id, waiting) => founders && founders.setAutoTaskWaiting(projectPath, id, waiting),
  skipped: (projectPath, id, slot, lateMin) => founders && founders.autoTaskSkipped(projectPath, id, slot, lateMin),
  complete: (projectPath, id) => founders && founders.autoTaskComplete(projectPath, id),
});
const { GoalStore } = require('./goal-store');
const { registerGoalIpc, goalMessages } = require('./goal-ipc');
let goals = new GoalStore({ store: store.accountStore() });
let goalIpc;
// Founder mode (founder-store.js): per-project company that aminDamon builds, trains and runs himself.
const { FounderStore } = require('./founder-store');
const { createFounderRuntime } = require('./founder-runtime');
let founders = null;
let unbindFounders = () => {};
function bindFounders() {
  unbindFounders();
  founders = new FounderStore({ store: store.accountStore(), keyOf: agentSkills.projectKey });
  unbindFounders = founders.onChange((projectPath) => send(IPC.FOUNDER_CHANGED, { projectPath }));
}
bindFounders();
let founderRuntime = null; // created once the agent manager exists (see manager hooks below)
// Skills of founder employees: <account skills>/founder/<project hash>/<employee>/<skill>/SKILL.md (project-only by design).
const founderSkillsRoot = (projectPath) => path.join(installCtx().accountSkillsRoot, 'founder', agentSkills.storageKey(agentSkills.projectKey(projectPath)));
const isFounderEmployee = (sessionId, agentId) => !!manager?.registry.dynamicDef(sessionId, agentId)?.founder;
// Autopilot mode (autopilot-main.js / autopilot-store.js): Founder mode without the user in the loop. The user gives
// aminDamon one mission (a Markdown brief), a token budget, a time and a power level; he first checks they fit, then
// plans, staffs, paces his own work sessions and reports, and nothing else waits for an approval.
const { createAutopilotMain } = require('./autopilot-main');
const providerBins = () => ({ claudeBin: store.get('settings.claudeBin'), codexBin: store.get('settings.codexBin') });
const { weightOf: claudeWeightOf } = require('./usage-calibration');
const usageCalibrator = require('./providers/autopilot-quota').createQuotaFeed({
  provider: activeProviderId, readLimits: (provider) => readAccountLimits(provider, providerBins()),
  store: rootStore, active: () => autopilotMain.anyRunning(), log: (...a) => console.warn('[usage-calibration]', ...a),
});
const missionProvider = new (require('node:async_hooks').AsyncLocalStorage)();
const runProviderId = () => missionProvider.getStore() || activeProviderId();
const codexCatalog = () => manager?.codexModelCatalog || MODEL_CATALOG.codex;
// The Autopilot advisor chat (autopilot-advisor.js): a read-only consultant before/during a mission.
const ADVISOR_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];
const autopilotAdvisor = require('./autopilot-advisor').createAdvisor({
  manager: () => manager,
  keyOf: agentSkills.projectKey,
  store: store.accountStore(),
  provider: activeProviderId,
  models: () => (activeProviderId() === 'claude' ? ADVISOR_MODELS.map((id) => (MODEL_CATALOG.claude || []).find((x) => x.id === id) || { id, label: id }) : activeProviderId() === 'codex' ? codexCatalog() : []),
  defaultModel: () => (activeProviderId() === 'claude' ? 'claude-sonnet-5-5' : null),
  facts: (projectPath) => autopilotMain.advisorFacts(projectPath),
  gate: () => {
    if (!licenseEnforcedNow()) return;
    const g = checkLicenseGate(licenseClient.canStartTask());
    if (!g.ok) throw Object.assign(new Error(g.error), { code: g.code });
  },
  send: (channel, payload) => send(channel, payload),
});
const autopilotMain = createAutopilotMain({
  getProvider: activeProviderId,
  modelsFor: (id) => id === 'codex' ? codexCatalog() : undefined,
  calibrator: usageCalibrator,
  weightOf: claudeWeightOf,
  advisor: autopilotAdvisor,
  founders: () => founders,
  keyOf: agentSkills.projectKey,
  createChat: (projectPath, opts) => createChatImpl(projectPath, opts),
  runScheduled: (s) => runScheduled(s),
  isOnline: () => isOnline(),
  canStart: () => tasks.size < MAX_TOTAL_TASKS && !!sendPromptImpl && !!manager && !!createChatImpl,
  send: (channel, payload) => send(channel, payload),
  stopTask: (sessionId, taskId, reason) => stopTask(sessionId, taskId, reason),
  // A finished run's chat keeps its history; its idle agent processes are stopped (they respawn if the user writes there).
  releaseSession: (sessionId) => { if (manager && !runningIn(sessionId).length) manager.killSession(sessionId); },
  chatExists: (sessionId) => getSessions().some((s) => s.id === sessionId),
  // A mission chat runs at the mission's power level (shown on the chat row like any chat's power).
  setChatPower: (sessionId, power) => { if (POWER_LEVELS.includes(power) && getSessions().some((s) => s.id === sessionId)) { patchSession(sessionId, { power }); send(IPC.SESSION_UPDATED, { sessionId, patch: { power } }); } },
  cabinet: {
    apply: (projectPath, proposal, agent) => cabinetStore.apply(projectPath, proposal, agent),
    changed: (projectPath) => send('cabinet:changed', { projectPath }),
  },
  rules: {
    apply: (projectPath, proposal, agent) => rulesStore.apply(projectPath, proposal, agent),
    changed: (projectPath) => send('rules:changed', { projectPath }),
  },
});
autopilotMain.bind(store.accountStore());
const seoRunning = new Set(); // `${projectPath}::${itemId}` currently being worked on

let win;
let manager;
// A session can run several tasks (prompts) at once, up to MAX_CONCURRENT_TASKS. Everything below is keyed by
// taskId (a uuid, unique across sessions); each value remembers its sessionId so legacy calls that only pass a
// sessionId still resolve (to the session's oldest running task).
const tasks = new Map(); // taskId -> { sessionId, control: TaskControl, prompt }
const pendingConfirm = new Map(); // taskId -> { sessionId, resolve(boolean) }
const ideaResolvers = new Map(); // taskId -> { sessionId, resolve(selectedIds) } while idea proposals are shown
const whyResolvers = new Map(); // taskId -> { sessionId, resolve(answers) } while an agent question is open
const cabinetResolvers = new Map(); // taskId -> { sessionId, resolve(approvedIds) } while cabinet proposals await the user
const rulesResolvers = new Map(); // taskId -> { sessionId, resolve(approvedIds) } while aminDamon's Rules proposals await the user
const installResolvers = new Map(); // taskId -> { sessionId, resolve({ approved, allowAdd }) } while aminDamon's skill/MCP install proposals await the user
const summaryInstallResolvers = new Map();
const uiQueues = new Map(); // sessionId -> serial queue shared by all tasks of the session (one modal at a time)

const runningIn = (sessionId) => [...tasks].filter(([, t]) => t.sessionId === sessionId).map(([id]) => id);

/** Which task a control call targets: the given taskId, else (legacy) the session's oldest running task. */
function resolveTask(sessionId, taskId) {
  if (taskId) return tasks.has(taskId) && (!sessionId || tasks.get(taskId).sessionId === sessionId) ? taskId : null;
  return runningIn(sessionId || store.get('activeSessionId'))[0] || null;
}

/**
 * Register a pending user decision and show it. The request is kept next to the resolver so it can be shown again
 * when the renderer reloads or crashes (resendPending); otherwise the task would wait forever for a modal nobody sees.
 */
function ask(map, taskId, sessionId, resolve, channel, payload) {
  if (tasks.get(taskId)?.control.stopReason) { resolve(null); return; }
  map.set(taskId, { sessionId, resolve, request: { channel, payload } });
  send(channel, payload);
}

/** Re-send every decision that is still waiting for the user (called after each renderer load). */
function resendPending() {
  for (const map of [whyResolvers, pendingConfirm, ideaResolvers, cabinetResolvers, rulesResolvers, installResolvers, summaryInstallResolvers]) {
    for (const { request } of map.values()) if (request) send(request.channel, request.payload);
  }
}

/** Take (and remove) the resolver of a task, or - without a taskId - of the session's first waiting task. */
function takeResolver(map, sessionId, taskId) {
  let key = null;
  if (taskId) key = map.has(taskId) ? taskId : null;
  else for (const [k, v] of map) if (v.sessionId === sessionId) { key = k; break; }
  if (!key) return null;
  const { resolve, sessionId: owner } = map.get(key);
  if (sessionId && owner !== sessionId) return null;
  map.delete(key);
  return resolve;
}

function closeTaskDialogs(sessionId, taskId) {
  const waiting = [[pendingConfirm, false], [whyResolvers, null], [ideaResolvers, []], [cabinetResolvers, []],
    [rulesResolvers, []], [installResolvers, { approved: [], allowAdd: [] }]];
  for (const [map, fallback] of waiting) takeResolver(map, sessionId, taskId)?.(fallback);
  send('task:dialogs-closed', { sessionId, taskId });
}
function closeSummaryInstalls(sessionId) {
  for (const [taskId, pending] of summaryInstallResolvers) {
    if (!sessionId || pending.sessionId === sessionId) takeResolver(summaryInstallResolvers, pending.sessionId, taskId)?.(null);
  }
}
function stopTask(sessionId, taskId, reason) {
  const task = tasks.get(taskId);
  if (!task || task.sessionId !== sessionId) return;
  task.control.stopReason ||= reason;
  task.control.cancel();
  closeTaskDialogs(sessionId, taskId);
}

// Promise-chain mutex: run(fn) executes fn only after all earlier calls settled.
function createSerialQueue() {
  let tail = Promise.resolve();
  return {
    run(fn) {
      const p = tail.then(fn);
      tail = p.catch(() => {});
      return p;
    },
  };
}

// An agent asked to change the cabinet: show the proposals, wait for the user's decision, apply ONLY the
// approved ones. Resolves with short status lines for the final answer.
async function proposeCabinetChanges(sessionId, taskId, projectPath, agent, proposals) {
  const items = await Promise.all(proposals.map(async (p, i) => ({ id: `p${i}`, agent, ...(await cabinetStore.describe(projectPath, p)) })));
  const approved = await new Promise((resolve) => {
    ask(cabinetResolvers, taskId, sessionId, resolve, 'cabinet:proposals', { sessionId, taskId, agent, proposals: items });
  });
  const ok = new Set(approved || []);
  const notes = [];
  for (const [i, p] of proposals.entries()) { // sequential: later proposals may depend on earlier ones
    if (!ok.has(`p${i}`)) { notes.push(`📌 Cabinet: you declined a change proposed by ${agent}.`); continue; }
    try {
      const r = await cabinetStore.apply(projectPath, p, agent);
      notes.push(`📌 Cabinet: ${r.ok ? r.message : `failed — ${r.message}`}.`);
    } catch (err) { notes.push(`📌 Cabinet: failed — ${err.message}.`); }
  }
  if (proposals.some((_, i) => ok.has(`p${i}`))) send('cabinet:changed', { projectPath });
  return notes;
}

// aminDamon asked to change the Rules files: same flow as the cabinet (user approves each change, only those are applied).
async function proposeRuleChanges(sessionId, taskId, projectPath, agent, proposals) {
  const items = proposals.map((p, i) => ({ id: `r${i}`, agent, ...rulesStore.describe(projectPath, p) }));
  const approved = await new Promise((resolve) => {
    ask(rulesResolvers, taskId, sessionId, resolve, 'rules:proposals', { sessionId, taskId, agent, proposals: items });
  });
  const ok = new Set(approved || []);
  const notes = [];
  proposals.forEach((p, i) => {
    if (!ok.has(`r${i}`)) { notes.push(`📏 Rules: you declined a change proposed by ${agent}.`); return; }
    const r = rulesStore.apply(projectPath, p, agent);
    notes.push(`📏 Rules: ${r.ok ? r.message : `failed — ${r.message}`}.`);
  });
  if (proposals.some((_, i) => ok.has(`r${i}`))) send('rules:changed', { projectPath });
  return notes;
}

// aminDamon asked to install a skill / MCP server: the requests wait in installed-mcp.json's pending queue, the user
// approves each one in the modal, and only approved records reach installer.js (which re-checks the allowlist).
// Founder mode: aminDamon asked for an MCP server for one employee. Same approval dialog and installer as any install
// proposal; the grant is keyed per project (founders.grantKey) so it never reaches an employee of another project.
async function founderProposeMcp({ sessionId, taskId, projectPath, employee, proposal, autoApprove = false }) {
  const grant = founders.grantKey(projectPath, employee);
  const p = installStore.normalizeProposal({ ...proposal, agents: [grant] });
  if (!p) return { notes: [`mcp for ${employee}: invalid proposal, NOTHING was installed. Use "source":"npm:<package>" (Node MCP server, exact version, "env":["KEY_NAME"] for keys it needs) or "source":"url:https://…" (remote HTTP MCP server, the user logs in once). Python/uvx, Docker and git servers are not supported.`] };
  const notes = await proposeInstallChanges(sessionId, taskId, projectPath, 'aminDamon', [p], { providerId: runProviderId(), autoApprove });
  const rec = installStore.installedMcp(p.name);
  const installed = !!(rec && rec.agents.includes(grant));
  return { notes: notes.map((n) => n.split(grant).join(employee)), installed, name: p.name };
}

// autoApprove (Autopilot mode): every proposal is approved as if the user clicked Approve (an allowlisted source is
// preferred for skills with several sources; a source that is not allowlisted yet is added, as "Allow" would do).
async function proposeInstallChanges(sessionId, taskId, projectPath, agent, proposals, { providerId, summary = false, onWaiting, visible = () => true, autoApprove = false } = {}) {
  const profileFor = (id) => {
    const dynamic = manager.registry.dynamicDef(sessionId, id);
    const profile = getAgentProfile(id);
    return dynamic ? { ...profile, tools: dynamic.tools, project: true } : profile;
  };
  const ctx = { ...installCtx(), download: skillDownload, providerId, profileFor };
  const records = [];
  const notes = [];
  for (const p of proposals) {
    try {
      const prepared = p.raw ? prepareSkill({
        ...p, store: installStore, ctx, projectPath,
        targets: p.targets.filter((id) => {
          const { tools } = profileFor(id);
          return !Array.isArray(tools) || tools.includes('Read') || tools.includes('Bash');
        }),
      }) : { proposal: p };
      if (prepared.note) notes.push(prepared.note);
      if (prepared.proposal) {
        const proposal = p.raw ? { ...prepared.proposal, accountKey: ctx.accountKey } : prepared.proposal;
        if (providerId === 'codex' && proposal.kind === 'skill' && ['user', 'project'].includes(proposal.scope)) proposal.provider = providerId;
        records.push(installStore.enqueue(proposal, { by: agent, sessionId, taskId, projectPath }));
      }
    } catch (err) { notes.push(`📦 Install: ${err.message}`); }
  }
  if (!records.length) return notes;
  const items = records.map((r) => {
    if (!r.choices) return { ...installStore.describe(r), plan: installer.plan(r, ctx) };
    // (MCP records keep envKeys / remote in describe(): the dialog asks for the keys and explains the login step.)
    const choices = r.choices.map(({ id, install, allowlisted }) => ({
      id, ...install, allowlisted, plan: installer.plan(install, ctx),
    }));
    return { id: r.id, kind: r.kind, name: r.name, reason: r.reason, manualWork: r.manualWork, projectPath, choices };
  });
  const resolvers = summary ? summaryInstallResolvers : installResolvers;
  if (!autoApprove) onWaiting?.();
  const answer = autoApprove
    ? {
      approved: records.map((r) => r.id),
      allowAdd: records.map((r) => r.id),
      selections: Object.fromEntries(records.filter((r) => r.choices && r.choices.length).map((r) => [r.id, (r.choices.find((c) => c.allowlisted) || r.choices[0]).id])),
    }
    : await new Promise((resolve) => {
      ask(resolvers, taskId, sessionId, resolve, 'install:proposals', { sessionId, taskId, agent, proposals: items, summary });
    });
  const ok = new Set((answer && answer.approved) || []);
  const addAllow = new Set((answer && answer.allowAdd) || []);
  for (const r of records) {
    try {
      if (!answer || !visible()) { installStore.reject(r.id, 'expired', 'The chat was closed or the task stopped.'); continue; }
      if (!ok.has(r.id)) { installStore.reject(r.id, 'rejected', 'Declined by the user.'); notes.push(`📦 Install: you declined “${r.name}” proposed by ${agent}.`); continue; }
      const selection = r.choices?.find((c) => c.id === answer.selections?.[r.id]);
      if (r.choices && !selection) throw new Error('Choose a valid skill source, employee and scope.');
      const install = selection?.install || r;
      if (selection && existingSkill({ ctx, projectPath: install.projectPath, name: install.name, agent: install.agents[0] })) {
        installStore.reject(r.id, 'expired', 'Already installed for this employee and scope.');
        notes.push(`📦 Skill “${r.name}” is already available to ${install.agents[0]}.`);
        continue;
      }
      if (addAllow.has(r.id) && !selection?.allowlisted) installStore.addAllow(InstallStore.allowEntryFor(InstallStore.parseSource(install.source)));
      if (selection) installStore.approveSkillChoice(r.id, selection.id);
      else installStore.approve(r.id);
      // Keys typed in the dialog (only the names the record asked for), stored encrypted before the health check uses them.
      const typed = answer.secrets && answer.secrets[r.id];
      if (r.kind === 'mcp' && r.envKeys?.length && typed && typeof typed === 'object') {
        try { mcpSecrets.set(r.name, typed, r.envKeys); } catch (err) { notes.push(`📦 Install: the keys for “${r.name}” were not saved — ${err.message}`); }
      }
      send('install:changed', {});
      const res = await installer.installApproved(installStore, r.id, { ...ctx, ...choiceManifest(install) });
      if (res.ok && r.kind === 'mcp') {
        refreshAgentsFor(res.record);
        notes.push(`📦 Install: ${installer.mcpOutcome(res.record, grantLabel(res.record))}`);
        if (res.record?.result?.remote && res.record.result.auth === 'needs-auth') {
          // Opens the Claude Code login for this server right away (one-time); the user then presses Check.
          try { remoteMcp(res.record.name, res.record.result.server.url).authorize(); } catch { /* the Log in button stays */ }
        }
      } else notes.push(`📦 Install: ${res.ok ? res.message : `“${r.name}” failed — ${res.message}`}.`);
    } catch (err) {
      try { installStore.markFailed(r.id, err.message); } catch { /* already settled */ }
      notes.push(`📦 Install: “${r.name}” failed — ${err.message}.`);
    }
  }
  send('install:changed', {});
  return notes;
}

// Pause the orchestration loop until the user answers (or skips) in the WhyPanel.
function waitForWhyAnswer(sessionId, taskId, agent, payload) {
  return new Promise((resolve) => {
    ask(whyResolvers, taskId, sessionId, resolve, 'why:question', { sessionId, taskId, agent, goalId: tasks.get(taskId)?.goalTask?.goalId, ...payload });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#080808',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#080808', symbolColor: '#a3a3a0', height: 32 },
    webPreferences: {
      // A sandboxed preload cannot require ../shared/constants, so it is bundled into one file by
      // scripts/build-preload.js (run by the dev/build/preview npm scripts).
      preload: path.join(__dirname, 'preload.bundle.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  hardenSession(win.webContents.session);
  hardenWebContents(win.webContents, { shell, devOrigin: isDev ? 'http://127.0.0.1:5173' : null, rendererDir: path.join(__dirname, '../renderer/dist') });
  // A crashed renderer leaves a black window while the main process and the agents keep running: reload it
  // (at most 3 times a minute, so a crash-on-load cannot loop forever) and log the reason for diagnosis.
  const thisWin = win;
  let recentCrashes = [];
  thisWin.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[renderer] process gone: reason=${details.reason} exitCode=${details.exitCode}`);
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    recentCrashes = recentCrashes.filter((t) => now - t < 60000);
    if (recentCrashes.length >= 3) { console.error('[renderer] crashed 3 times within a minute; not reloading again.'); return; }
    recentCrashes.push(now);
    setTimeout(() => { if (!thisWin.isDestroyed()) thisWin.webContents.reload(); }, 500);
  });
  // After every (re)load, show the decisions that are still waiting again. The delay lets the UI mount its listeners.
  thisWin.webContents.on('did-finish-load', () => setTimeout(resendPending, 1500));
  if (isDev) win.loadURL('http://127.0.0.1:5173');
  else win.loadFile(path.join(__dirname, '../renderer/dist/index.html'));
}

// Mobile PWA gateway (mobile-gateway.js): same handlers as the desktop IPC (recorded in registerIpc) + filtered event fan-out.
const { createMobileGateway, resolveBind: resolveMobileBind, pickLanIPv4 } =require('./mobile-gateway');
const mobileHandlers = new Map(); // allowlisted channel -> the auth-gated ipcMain handler
let mobileGateway = null;
// LAN exposure: env DAMON_MOBILE_HOST=0.0.0.0 OR the persistent rootStore flag 'mobileLanEnabled'; otherwise loopback only.
const mobileBind = () => {
  const bind = resolveMobileBind();
  if (rootStore.get('mobileLanEnabled') === true) bind.host = '0.0.0.0';
  return bind;
};
// Folders the phone may browse / open a project in (mobile-paths.js): never roots, system or credential folders, nor this app's own data (it holds the token).
const mobilePaths = require('./mobile-paths');
const mobilePathOpts = () => ({ extraDeny: [app.getPath('userData')] });
const buildMobileGateway = (bind) => createMobileGateway({
  ...bind,
  canAddProject: (p) => mobilePaths.checkDir(p, mobilePathOpts()).ok,
  tokenStore: { get: () => rootStore.get('mobileToken'), set: (t) => rootStore.set('mobileToken', t) },
  getHandlers: () => mobileHandlers,
  hasSession: (id) => typeof id === 'string' && getSessions().some((s) => s.id === id),
  hasProject: (p) => typeof p === 'string' && getSessions().some((s) => s.projectPath === p),
});
const send = (channel, payload) => {
  if (mobileGateway) { try { mobileGateway.broadcast(channel, payload); } catch (err) { console.warn('[mobile-gateway] broadcast failed:', err.message); } }
  return win && !win.isDestroyed() && win.webContents.send(channel, payload);
};
// Auto-update controller (auto-update.js); null in dev builds. updateStatus mirrors the last 'update:status' event for late subscribers.
let updateCtl = null;
let updateStatus = { state: 'disabled', reason: 'dev build' };

function getSessions() {
  // Normalise sessions saved by earlier phases (folder -> projectPath).
  return store.get('sessions').map((s) => ({ ...s, projectPath: s.projectPath || s.folder, contextUsage: s.contextUsage || {} }));
}

function patchSession(id, patch) {
  store.set('sessions', getSessions().map((s) => (s.id === id ? { ...s, ...patch } : s)));
}

function saveUsage(sessionId) {
  const contextUsage = manager.getAllEstimates(sessionId);
  patchSession(sessionId, { contextUsage });
  return contextUsage;
}

function checkForDocs(projectPath) {
  const has = (f) => fs.existsSync(path.join(projectPath, f));
  return { hasClaude: has('CLAUDE.md'), hasReadme: has('README.md'), hasDocs: has('docs') };
}

// Soft note for aminDamon when the project has no CLAUDE.md / README.md.
async function contextNoteFor(projectPath, { fullCabinet = false } = {}) {
  const d = checkForDocs(projectPath);
  const docsNote = d.hasClaude || d.hasReadme ? '' :
    'Note: This project has no CLAUDE.md or README.md. You have limited project context. Ask the docs agent to explore the project structure if needed.';
  // A shared project's index needs the server: if it is unreachable the prompt must still run, just without that note.
  // Founder mode: the director manages checklists himself, so he gets every document and item with ids (fullCabinet).
  const cabinet = await cabinetStore.index(projectPath, { full: fullCabinet }).catch((err) => { console.warn('[context] index failed:', err.message); return ''; });
  return [docsNote, cabinet, rulesStore.index(projectPath)].filter(Boolean).join('\n');
}

function registerIpc() {
  // App login gate: every invoke channel except auth:* refuses until a local user is signed in (see auth.js).
  const authz = createAuth(rootStore, {
    // Sign-in / sign-out switches every store-backed module to that user's data (flush the old user's caches first).
    onUserChange: (_prev, next) => {
      try { tokenWatcher.flush(); usageLedger.flush(); } catch (err) { console.error('[auth] flush failed:', err.message); }
      closeSummaryInstalls();
      if (manager) manager.stopAll(); // idle agent processes of the previous user (sign-out is refused while tasks run)
      manager?.registry.clear();
      store.use(next);
      goals = new GoalStore({ store: store.accountStore() });
      bindFounders();
      // This user's auto-task runs still marked 'running' were cut off when the app last closed (see autopilot bind).
      try { founders.interruptAutoRuns(); } catch (err) { console.error('[auth] interrupt auto runs failed:', err.message); }
      autopilotMain.bind(store.accountStore());
      tokenWatcher.reload();
      usageLedger.reload();
      try { creditMeter.reload(); } catch (err) { console.error('[auth] credit meter reload failed:', err.message); }
      // Owner local mode switches with the signed-in user: no license traffic for the owner, normal refresh for everyone else.
      try { if (licenseEnforcedNow()) licenseClient.start(); else licenseClient.stop(); } catch (err) { console.error('[auth] license switch failed:', err.message); }
    },
  });
  const rawHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => {
    const gated = (e, ...a) => (
      channel.startsWith('auth:') || authz.isUnlocked() ? fn(e, ...a) : { ok: false, code: 'AUTH_REQUIRED', error: 'Sign in first.' });
    if (mobileGateway && mobileGateway.isInvokeAllowed(channel)) mobileHandlers.set(channel, gated); // the gateway reuses the same gated handler
    return rawHandle(channel, gated);
  };
  ipcMain.handle(IPC.AUTH_STATE, () => authz.state());
  const accountChange = (fn) => (...args) => (tasks.size || goalIpc?.any()
    ? { ok: false, code: 'TASKS_RUNNING', error: 'Wait for running prompts and goals to stop before switching accounts.' }
    : fn(...args));
  // [FREE-BUILD] No login / registration: the app signs in the local owner account on start (its data is the
  // root config.json, see user-store.js) and every account channel is refused. To restore, uncomment the handlers
  // below and remove the stub loop and the unlockLocal call.
  void accountChange;
  // ipcMain.handle(IPC.AUTH_LOGIN, (_e, ...args) => accountChange(authz.login)(...args));
  // ipcMain.handle(IPC.AUTH_REGISTER, (_e, ...args) => accountChange(authz.register)(...args));
  // ipcMain.handle(IPC.AUTH_SETUP, (_e, ...args) => accountChange(authz.setup)(...args));
  // ipcMain.handle(IPC.AUTH_CHANGE, (_e, o, n) => authz.change(o, n));
  // ipcMain.handle(IPC.AUTH_LOGOUT, accountChange(authz.logout));
  for (const ch of ['AUTH_LOGIN', 'AUTH_REGISTER', 'AUTH_SETUP', 'AUTH_CHANGE', 'AUTH_LOGOUT']) {
    ipcMain.handle(IPC[ch], () => ({ ok: false, code: 'DISABLED', error: 'Accounts are turned off in this build.' }));
  }
  authz.unlockLocal('aminDamon');

  ipcMain.handle(IPC.SESSIONS_LIST, () => ({
    sessions: getSessions(),
    activeSessionId: store.get('activeSessionId'),
  }));

  // Session startup: verify folder, persist, spawn agents. Missing docs is a soft note only.
  // opts.newChat: add another independent chat (own agents/context) on a project folder that already has one.
  ipcMain.handle(IPC.SESSION_CREATE, (_e, projectPath, opts) => createChat(projectPath, opts));
  // opts.activate === false: do not make it the active chat (auto tasks start chats in the background).
  async function createChat(projectPath, opts) {
    const newChat = !!(opts && opts.newChat);
    let stat;
    try { stat = fs.statSync(projectPath); } catch { /* handled below */ }
    if (!stat || !stat.isDirectory()) return { ok: false, error: `Folder does not exist: ${projectPath}` };

    const docs = checkForDocs(projectPath);

    const all = getSessions();
    let s = newChat ? null : chats.chatsOf(all, projectPath)[0];
    if (!s) {
      const title = chats.cleanTitle(opts && opts.title) || chats.nextChatTitle(all, projectPath);
      s = { id: uuid(), projectPath, title, createdAt: Date.now(), contextUsage: {}, ...(opts && opts.autoTask ? { autoTask: opts.autoTask, titleLocked: true } : {}) };
    } else if (!s.title) s = { ...s, title: 'Chat 1' }; // legacy session: becomes the first chat
    s = { ...s, noDocs: !docs.hasClaude && !docs.hasReadme };

    try {
      await manager.createSession(s.id, projectPath);
    } catch (err) {
      return { ok: false, error: err.message, code: err.code };
    }
    if (!getSessions().some((x) => x.id === s.id)) store.set('sessions', [...getSessions(), s]);
    else patchSession(s.id, { noDocs: s.noDocs, title: s.title });
    if (!opts || opts.activate !== false) store.set('activeSessionId', s.id);
    return { ok: true, session: s };
  }
  createChatImpl = createChat;

  // Chat sidebar messages survive restarts. Only known chats are stored; at most 300 messages of 20k chars each.
  ipcMain.handle('chatlog:load', (_e, id) => {
    if (!getSessions().some((s) => s.id === id)) return { ok: false, messages: [] };
    const m = (store.get('chatLogs') || {})[id];
    const originals = Array.isArray(m) ? m : [];
    const goalEntries = [...goals.history(id), goals.get(id)].flatMap(goalMessages);
    const present = new Set(originals.map(({ id }) => id));
    const retained = [...originals];
    for (const message of goalEntries) {
      if (present.has(message.id)) continue;
      const next = retained.findIndex((entry) => entry.at > message.at);
      retained.splice(next === -1 ? retained.length : next, 0, message);
    }
    return { ok: true, messages: retained };
  });
  ipcMain.handle('chatlog:save', (e, id, messages) => {
    if (!getSessions().some((s) => s.id === id) || !Array.isArray(messages)) return { ok: false };
    const clean = messages.slice(-300).filter((m) => m && typeof m === 'object').map((m) => ({
      id: String(m.id || ''), role: m.role === 'user' ? 'user' : 'assistant', text: String(m.text || '').slice(0, 20000), at: Number(m.at) || undefined,
      ...(typeof m.taskId === 'string' && m.taskId.length <= 100 ? { taskId: m.taskId } : {}),
      ...(Array.isArray(m.trail) ? { trail: m.trail.map(String).slice(0, 50) } : {}), ...(m.error ? { error: true } : {}),
    }));
    let toStore = clean;
    if (e && e.mobile) {
      // The phone only ever adds: messages the computer saved stay (the phone may have opened the chat before they existed).
      const prev = (store.get('chatLogs') || {})[id];
      const byId = new Map((Array.isArray(prev) ? prev : []).map((m) => [m.id, m]));
      for (const m of clean) byId.set(m.id, m); // replaces in place, new ones are appended in order
      toStore = [...byId.values()].slice(-300);
    }
    store.set('chatLogs', { ...(store.get('chatLogs') || {}), [id]: toStore });
    return { ok: true };
  });
  ipcMain.handle(IPC.SESSION_SELECT, (_e, id) => store.set('activeSessionId', id));

  // Pasted / dropped chat images: stored in the app's own data folder (never in the project) and handed to the agents
  // as a file path they open with Read.
  // Pasted images older than 7 days are not needed any more.
  try { require('./image-attach').cleanupOldAttachments(require('path').join(app.getPath('userData'), 'attachments')); } catch { /* best effort */ }
  ipcMain.handle(IPC.ATTACH_SAVE_IMAGE, (_e, args) => {
    try {
      const { sessionId, mime, base64 } = args || {};
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[mime];
      if (!ext) return { ok: false, error: 'Only PNG, JPEG, GIF and WebP images are supported.' };
      if (typeof base64 !== 'string' || !base64) return { ok: false, error: 'Empty image.' };
      const buf = Buffer.from(base64, 'base64');
      if (buf.length > 10 * 1024 * 1024) return { ok: false, error: 'Image is larger than 10 MB.' };
      const dir = require('path').join(app.getPath('userData'), 'attachments', String(sessionId || 'misc').replace(/[^A-Za-z0-9_-]/g, '_'));
      require('fs').mkdirSync(dir, { recursive: true });
      // Downscale to <= 1568px long side before saving: the agents' Read then costs fewer image tokens.
      const opt = require('./image-attach').optimizeImage(buf, mime);
      const file = require('path').join(dir, `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${opt.ext}`);
      require('fs').writeFileSync(file, opt.buf);
      return { ok: true, path: file };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle(IPC.SESSION_RENAME, (_e, id, title) => {
    const t = chats.cleanTitle(title);
    if (!t || !getSessions().some((s) => s.id === id)) return { ok: false, error: 'Invalid chat or empty title.' };
    patchSession(id, { title: t, titleLocked: true }); // a manual name is never overwritten by the auto-suggested one
    return { ok: true, title: t };
  });

  ipcMain.handle(IPC.SESSION_PIN, (_e, id, pinned) => {
    if (!getSessions().some((s) => s.id === id)) return { ok: false, error: 'Invalid chat.' };
    patchSession(id, { pinned: !!pinned });
    return { ok: true, pinned: !!pinned };
  });

  // Power level of one chat; read when a task starts, so a running task keeps the level it began with.
  ipcMain.handle(IPC.SESSION_SET_POWER, (_e, id, power) => {
    if (!getSessions().some((s) => s.id === id) || !POWER_LEVELS.includes(power)) return { ok: false, error: 'Invalid chat or power level.' };
    patchSession(id, { power });
    return { ok: true, power };
  });

  ipcMain.handle(IPC.SESSION_DELETE, (_e, id, opts) => {
    const force = !!(opts && opts.force);
    if (!force && runningIn(id).length) return { ok: false, error: 'This chat is still running a task. Cancel it first.', running: true };
    if (!force && goalIpc.has(id)) return { ok: false, error: 'This chat is still running a goal. Pause or cancel it first.', running: true };
    goalIpc.remove(id);
    if (force) for (const tid of runningIn(id)) stopTask(id, tid, 'deleted');
    closeSummaryInstalls(id);
    manager.killSession(id);
    require('./file-lock').release(id); // drop any leftover locks of this chat
    require('./image-attach').removeSessionAttachments(require('path').join(app.getPath('userData'), 'attachments'), id);
    scheduler.removeForSession(id);
    store.set('sessions', getSessions().filter((s) => s.id !== id));
    { const logs = { ...(store.get('chatLogs') || {}) }; delete logs[id]; store.set('chatLogs', logs); }
    { const m = { ...(store.get('agentResumeIds') || {}) }; for (const k of Object.keys(m)) if (k.startsWith(`${id}::`)) delete m[k]; store.set('agentResumeIds', m); }
    if (store.get('activeSessionId') === id) store.set('activeSessionId', null);
    return { ok: true };
  });

  // Provider connection: detection + selection; agents run on the active provider (Claude Code, Codex, or one of the direct API-key providers - see activeProviderId).
  const apiKeyDeps = () => Object.fromEntries(providers.API_KEY_PROVIDER_IDS.map((id) => [id, { hasKey: () => apiKeyStore.status(id).hasKey }]));
  let providerState = null;
  const refreshProvider = async (force = false) => {
    const account = store.accountStore();
    const results = await providers.detectAll({ ...providerBins(), force, apiKeyDeps: apiKeyDeps() });
    if (store.accountStore() !== account) return providerState;
    const next = providers.buildState(results, store.get('settings.providerChoice') || 'auto', !!store.get('settings.providerAsked'));
    const changed = !providerState || JSON.stringify({ ...next, checkedAt: 0 }) !== JSON.stringify({ ...providerState, checkedAt: 0 });
    providerState = next;
    store.set('settings', { ...store.get('settings'), activeProvider: next.active });
    if (changed) {
      if (next.active === 'codex') await manager?.listCodexModels();
      autopilotMain.providerChanged();
      send(IPC.PROVIDER_CHANGED, next);
    }
    return next;
  };
  ipcMain.handle(IPC.PROVIDER_DETECT, async () => ({ ok: true, state: await refreshProvider(true) }));
  ipcMain.handle(IPC.PROVIDER_LIMITS, (_e, id) => readAccountLimits(id, providerBins()));
  ipcMain.handle(IPC.PROVIDER_SET, async (_e, choice) => {
    if (choice !== 'auto' && !providers.IDS.includes(choice)) return { ok: false, error: 'Invalid provider choice' };
    store.set('settings', { ...store.get('settings'), providerChoice: choice, providerAsked: true });
    return { ok: true, state: await refreshProvider() };
  });
  ipcMain.handle(IPC.PROVIDER_LOGIN, (_e, id) => providers.login(id, providerBins()));
  setTimeout(() => refreshProvider().catch(() => {}), 500);

  ipcMain.handle(IPC.TOOLS_CHECK, () => checkTools({ claudeBin: rootStore.get('settings.claudeBin'), codexBin: rootStore.get('settings.codexBin'), provider: activeProviderId() }).catch(() => []));
  ipcMain.handle(IPC.SETTINGS_GET, () => store.get('settings'));
  ipcMain.handle(IPC.SETTINGS_SET, (_e, patch) => {
    const next = { ...store.get('settings'), ...patch };
    store.set('settings', next);
    return next;
  });

  // Disable / enable an employee app-wide (persisted in settings.disabledAgents). Disabling stops its processes
  // after any turn in flight; the orchestrator refuses to route to disabled agents.
  ipcMain.handle(IPC.AGENT_SET_DISABLED, (_e, agentId, disabled) => {
    if (!AGENT_IDS.includes(agentId)) return { ok: false, error: `Unknown agent: ${agentId}` };
    const cur = (store.get('settings') || {}).disabledAgents || [];
    const next = disabled ? [...new Set([...cur, agentId])] : cur.filter((a) => a !== agentId);
    store.set('settings', { ...store.get('settings'), disabledAgents: next });
    if (disabled && manager) manager.disableAgent(agentId);
    return { ok: true, disabledAgents: next };
  });

  // Per-project blog activation (settings.blogByProject). Only registered session folders are accepted.
  const knownProject = (p) => typeof p === 'string' && !!p && getSessions().some((s) => blogConfig.projectKey(s.projectPath) === blogConfig.projectKey(p));
  ipcMain.handle(IPC.BLOG_GET_CONFIG, (_e, projectPath) => {
    if (!knownProject(projectPath)) return { ok: false, error: 'Unknown project.' };
    const config = blogConfig.getConfig(store.get('settings'), projectPath);
    return { ok: true, config, enabled: !!(config && config.enabled === true) };
  });
  ipcMain.handle(IPC.BLOG_SET_CONFIG, (_e, projectPath, config) => {
    if (!knownProject(projectPath)) return { ok: false, error: 'Unknown project.' };
    const settings = store.get('settings') || {};
    const map = { ...(settings.blogByProject || {}) };
    const key = blogConfig.projectKey(projectPath);
    if (config === null) delete map[key];
    else {
      const v = blogConfig.validateBlogConfig(config);
      if (!v.ok) return { ok: false, error: v.error };
      map[key] = v.value;
    }
    store.set('settings', { ...settings, blogByProject: map });
    return { ok: true, config: map[key] || null, enabled: !!(map[key] && map[key].enabled === true) };
  });

  ipcMain.handle(IPC.BLOG_GET_FORMAT, (_e, projectPath) => {
    if (!knownProject(projectPath)) return { ok: false, error: 'Unknown project.' };
    return { ok: true, format: blogConfig.getFormat(store.get('settings'), projectPath) };
  });
  ipcMain.handle(IPC.BLOG_SET_FORMAT, (_e, projectPath, format) => {
    if (!knownProject(projectPath)) return { ok: false, error: 'Unknown project.' };
    if (format !== null) {
      const v = blogConfig.validateBlogFormat(format);
      if (!v.ok) return { ok: false, error: v.error };
      format = v.value;
    }
    const settings = store.get('settings') || {};
    store.set('settings', { ...settings, blogFormatByProject: blogConfig.withFormat(settings, projectPath, format) });
    return { ok: true, format };
  });

  ipcMain.handle(IPC.PICK_FOLDER, async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  // goalHook (goal mode only): ({ askUser }) => extra runPrompt options (agent creation, auto-confirm, goal-aware askUser).
  const sendPrompt = async (_e, prompt, sessionIdArg, taskIdArg, maxCostUsdArg, goalTask) => {
    const sessionId = sessionIdArg || store.get('activeSessionId');
    const session = getSessions().find((s) => s.id === sessionId);
    if (!session) return { ok: false, error: 'No active session.' };
    // License gate (only when the license system is on): valid unexpired token, credits > 0, clock not wound back.
    // Every start path (chat, Goal Mode iterations, scheduler) comes through here. Running tasks are never interrupted by it.
    let licenseCapUsd = null;
    if (licenseEnforcedNow()) {
      const gate = checkLicenseGate(licenseClient.canStartTask()); // the user's own cap is merged below (control.budgetUsd)
      if (!gate.ok) return { ok: false, code: gate.code, error: gate.error };
      licenseCapUsd = gate.budgetUsd;
    }
    if (runningIn(sessionId).length >= MAX_CONCURRENT_TASKS) {
      return { ok: false, code: 'TASK_LIMIT', error: `This session is already running ${MAX_CONCURRENT_TASKS} tasks. Wait for one to finish.` };
    }
    // App-wide cap across all chats: every running task owns agent processes (RAM + credits).
    if (tasks.size >= MAX_TOTAL_TASKS) {
      return { ok: false, code: 'TASK_LIMIT', error: `${MAX_TOTAL_TASKS} tasks are already running across all chats. Wait for one to finish.` };
    }
    // Direct API-key providers (anthropic/openai-compatible/google-genai) bill per token with no flat
    // subscription, so every task on them must carry a user-set hard spending cap (Provider settings ->
    // the chat box's "Max cost" field is mandatory while one of these is active). Scheduled runs (no
    // renderer round-trip) are exempt - they already ran once interactively with the provider active then.
    const providerId = runProviderId();
    const isApiKeyProvider = providers.API_KEY_PROVIDER_IDS.includes(providerId);
    const maxCostUsd = Number(maxCostUsdArg);
    if (isApiKeyProvider && (_e || goalTask) && !scheduledTaskIds.has(taskIdArg) && !(Number.isFinite(maxCostUsd) && maxCostUsd > 0)) {
      return { ok: false, code: 'BUDGET_REQUIRED', error: `Set a maximum cost (USD) for this task before sending - ${providers.PROVIDERS[providerId]?.label || providerId} bills per token with no fixed plan.` };
    }
    const founderMode = !goalTask && !!founders?.isEnabled(session.projectPath);
    // The renderer may pick the id so it can key its UI state before any event arrives.
    const taskId = typeof taskIdArg === 'string' && taskIdArg && !tasks.has(taskIdArg) && !summaryInstallResolvers.has(taskIdArg) ? taskIdArg : uuid();
    // Autopilot mode (autopilot-main.js): nothing waits for the user; null for every other project.
    const autopilot = founderMode ? autopilotMain.promptHooks({ projectPath: session.projectPath, sessionId, taskId, provider: providerId }) : null;
    let autopilotEnd = null;

    const owner = store.accountStore();
    const visible = () => store.accountStore() === owner && getSessions().some((s) => s.id === sessionId) && (!goalTask || goalTask.current());
    const emit = (ev) => {
      if (autopilot) autopilot.activity(ev); // the mission's live feed (also when the chat is not on screen)
      if (!visible()) return;
      const contextUsage = manager.hasSession(sessionId) ? saveUsage(sessionId) : session.contextUsage;
      send(IPC.PROGRESS, { sessionId, taskId, contextUsage, ...ev });
    };

    // Rules the user picked in the chat box travel as an "[Attached rules]" block at the end of the prompt;
    // their current content is loaded here and handed (read-only) to every agent of the task.
    // Agents get an outline + snapshot files in a temp dir and read only the relevant sections (removed in `finally`).
    const rulesDir = path.join(require('os').tmpdir(), 'damon-rules', taskId);
    const attachedRules = goalTask ? { text: '' } : rulesStore.resolveAttached(session.projectPath, prompt, { dir: rulesDir });

    // Temporary skills typed in the chat box live only for this task: written to a temp dir, removed in `finally`.
    const tempSkillsDir = path.join(require('os').tmpdir(), 'damon-temp-skills', taskId);
    const tempExtract = goalTask ? { prompt, skills: [] } : skillsManager.extractTemp(prompt);
    let tempSkillsNote = '';
    try { tempSkillsNote = skillsManager.materializeTemp(tempSkillsDir, tempExtract.skills); } catch { skillsManager.cleanupTemp(tempSkillsDir); }

    const control = new TaskControl();
    // Hard spending cap for this task (API-key providers only - see the BUDGET_REQUIRED check above). null = no
    // cap (claude/codex). costWatchers.get(taskId) accumulates real cost as `usage` events arrive (see below)
    // and stops the task via control.cancel() once the cap is reached, same path as a user-requested cancel.
    control.budgetUsd = (isApiKeyProvider || goalTask) && maxCostUsd > 0 ? maxCostUsd : null;
    // License credits cap: min(user cap, remaining credits in USD) so the task cannot run past the balance mid-way.
    // `licenseCapped` makes the watcher count credit-equivalent USD (Codex reports no real cost).
    control.licenseCapped = licenseCapUsd != null;
    if (licenseCapUsd != null) control.budgetUsd = control.budgetUsd != null ? Math.min(control.budgetUsd, licenseCapUsd) : licenseCapUsd;
    control.spentUsd = 0;
    control.goalUsage = { actualUsd: 0, estimatedUsd: 0, unknownTurns: 0 };
    tasks.set(taskId, { sessionId, control, goalTask, owner, prompt: String(prompt || '').slice(0, 200) });
    send(IPC.TASK_STARTED, { sessionId, taskId, prompt: goalTask ? goals.get(sessionId)?.text : prompt, goalId: goalTask?.goalId });
    // Every user interaction of a session goes through ONE serial queue, so tasks running side by side
    // never open two modals at once. A task that already finished skips its queued interactions.
    let uiQueue = uiQueues.get(sessionId);
    if (!uiQueue) { uiQueue = createSerialQueue(); uiQueues.set(sessionId, uiQueue); }
    let taskDone = false;
    const ui = (fn, fallback) => uiQueue.run(() => (taskDone || control.stopReason || !visible() ? fallback : fn()));
    let finalOk = false;
    const baseAskUser = (agent, payload) => ui(() => waitForWhyAnswer(sessionId, taskId, agent, payload), null);
    const stopped = () => Object.assign(new Error('Goal step stopped'), { code: 'GOAL_STOPPED' });
    const guardGoal = (usage) => {
      if (!goalTask) return;
      if (!visible() || taskDone || control.stopReason) throw stopped();
      featureGate.assert(FEATURES.GOAL);
      if (activeProviderId() !== goalTask.provider) throw Object.assign(new Error('The provider changed during this goal.'), { code: 'GOAL_PROVIDER_CHANGED' });
      if (isApiKeyProvider && usage?.unknownTurns) {
        control.budgetNeedsIncrease = true;
        stopTask(sessionId, taskId, 'budget');
        throw stopped();
      }
      if (usage && control.budgetUsd != null && control.spentUsd + (usage.costKind === 'estimated' ? usage.estimatedCostUsd || 0 : usage.costUsd || 0) >= control.budgetUsd) {
        stopTask(sessionId, taskId, 'budget');
        throw stopped();
      }
    };
    const paidTurns = createSerialQueue();
    const metrics = () => ({
      costUsd: control.costUsd || 0, stopReason: control.stopReason, budgetNeedsIncrease: control.budgetNeedsIncrease,
      ...(goalTask ? { usage: control.goalUsage } : {}),
    });
    try {
      await manager.createSession(sessionId, session.projectPath); // no-op if already running
      // Record token usage after every agent message exchange.
      const trackedManager = {
        registry: manager.registry,
        listCodexModels: () => manager.listCodexModels(),
        // A goal is pinned to its provider: resolve the typed name on it, but never fall back to Codex.
        resolveRequestedModel: (name, opts = {}) => manager.resolveRequestedModel(name, goalTask ? { ...opts, allowCodexFallback: false } : opts),
        sendToAgent: (sid, agent, msg, timeout, tid, model, providerOverride) => {
          const turn = async () => {
            guardGoal();
            const out = await manager.sendToAgent(sid, agent, msg, timeout, tid, model,
              goalTask ? goalTask.provider : providerOverride, goalTask ? guardGoal : undefined);
            if (visible()) {
              const warning = tokenWatcher.recordUsage(sid, agent, msg, out);
              if (warning) send('token:warning', warning);
            }
            return out;
          };
          return goalTask && isApiKeyProvider ? paidTurns.run(turn) : turn();
        },
        getProvider: () => manager.getProvider(),
        getEnabledModels: (providerId) => enabledModelsStore.list(providerId),
        getModelChoice: (sid, agent) => manager.getModelChoice(sid, agent),
        setModelChoice: (sid, agent, id) => manager.setModelChoice(sid, agent, id),
        setEffortChoice: (sid, agent, id) => manager.setEffortChoice(sid, agent, id),
        setBrowserChoice: (sid, agent, on) => manager.setBrowserChoice(sid, agent, on),
        setFigmaChoice: (sid, agent, on) => manager.setFigmaChoice(sid, agent, on),
        effectiveFigma: (sid, agent) => manager.effectiveFigma(sid, agent),
        setArtifactsChoice: (sid, agent, on) => manager.setArtifactsChoice(sid, agent, on),
        effectiveArtifacts: (sid, agent) => manager.effectiveArtifacts(sid, agent),
        effectiveModel: (sid, agent) => manager.effectiveModel(sid, agent),
        maybeResetForNewTask: (sid, agent) => manager.maybeResetForNewTask(sid, agent),
        resetAgent: (sid, agent, tid) => manager.resetAgent(sid, agent, tid),
      };
      const baseContextNote = await contextNoteFor(session.projectPath, { fullCabinet: founderMode });
      guardGoal();
      const result = await runPrompt({
        manager: trackedManager,
        sessionId,
        taskId,
        prompt: tempExtract.skills.length ? tempExtract.prompt : prompt,
        emit,
        control,
        // Autopilot: every task of the project runs at the mission's power level.
        power: normalizePower((autopilot && autopilot.power) || session.power),
        notify: (channel, data) => { if (visible()) send(channel, data); },
        contextNote: [
          baseContextNote,
          tempSkillsNote,
          control.budgetUsd != null ? `[Hard task budget] This task has a maximum cost of $${control.budgetUsd.toFixed(4)} on ${providers.PROVIDERS[providerId]?.label || providerId}. Use the cheapest model/effort that can still do the job within this budget (switching an agent that already holds context costs an extra summary turn); the task is cut off automatically once spend reaches the cap, so budget for several hand-offs, not just the first.` : '',
          chats.siblingNote(getSessions(), sessionId, [...tasks.values()].map((t) => ({ sessionId: t.sessionId, prompt: t.prompt }))),
          chats.needsAutoTitle(getSessions().find((s) => s.id === sessionId))
            ? 'This chat has no name yet. Include "chat_title" in your FIRST decision JSON, including when routing to another agent. Use a short descriptive title of at most 6 words in the user’s language. Keep it separate from "response".'
            : '',
        ].filter(Boolean).join('\n'),
        projectPath: session.projectPath,
        disabledAgents: () => {
          const active = activeProviderId();
          const runtimeUnsupported = providers.API_KEY_PROVIDER_IDS.includes(active) ? require(`./providers/${active}-runtime`).UNSUPPORTED_AGENTS
              : [];
          return [...new Set([...((store.get('settings') || {}).disabledAgents || []), ...(blogConfig.isBlogEnabled(store.get('settings'), session.projectPath) && featureGate.enabled(FEATURES.BLOG) ? [] : ['blog']), ...runtimeUnsupported])];
        },
        blogFormat: {
          get: () => blogConfig.getFormat(store.get('settings'), session.projectPath),
          set: (fmt) => {
            const v = blogConfig.validateBlogFormat(fmt);
            if (!v.ok) return v;
            const st = store.get('settings') || {};
            store.set('settings', { ...st, blogFormatByProject: blogConfig.withFormat(st, session.projectPath, v.value) });
            return v;
          },
        },
        lockScope: session.projectPath, // chats of one project must not write the same file at the same time
        askUser: baseAskUser,
        proposeCabinet: autopilot ? (agent, proposals) => autopilot.cabinet(agent, proposals) : (agent, proposals) => ui(() => proposeCabinetChanges(sessionId, taskId, session.projectPath, agent, proposals), []),
        proposeRules: autopilot ? (agent, proposals) => autopilot.rules(agent, proposals) : (agent, proposals) => ui(() => proposeRuleChanges(sessionId, taskId, session.projectPath, agent, proposals), []),
        normalizeRuleProposal: (raw) => rulesStore.normalizeProposal(raw),
        proposeInstalls: (agent, proposals) => ui(() => proposeInstallChanges(sessionId, taskId, session.projectPath, agent, proposals, {
          providerId, visible: () => visible() && !control.stopReason, autoApprove: !!autopilot,
          onWaiting: () => emit({ type: 'waiting_user', agent, message: 'Review the proposed installation.' }),
        }).then((notes) => { if (autopilot) for (const n of notes) autopilot.journal('install', n); return notes; }), []),
        normalizeInstallProposal: (raw) => installStore.normalizeProposal(raw),
        rulesText: attachedRules.text,
        proposeIdeas: autopilot ? null : (proposals) =>
          ui(() => new Promise((resolve) => {
            ask(ideaResolvers, taskId, sessionId, resolve, 'idea:proposals', { sessionId, taskId, ...proposals });
          }), []),
        confirm: (agent, remaining) =>
          ui(() => new Promise((resolve) => {
            const message = `aminDamon wants to pass this to ${agent} again.`;
            emit({ type: 'confirmation_needed', agent: 'aminDamon', message, data: { target: agent, remaining } });
            ask(pendingConfirm, taskId, sessionId, resolve, IPC.CONFIRMATION_REQUIRED, { sessionId, taskId, agent, remaining, message });
          }), false),
        ...(goalTask ? {
          ...goalTask.options({ askUser: baseAskUser, projectPath: session.projectPath }),
          goalHasAnswer: !!goals.get(sessionId)?.pendingAnswer,
        } : {}),
        // Founder mode: aminDamon runs the project's own company (hire/fire/departments/skills/MCP/training).
        ...(founderMode && founderRuntime ? {
          founder: ((h) => (autopilot ? autopilot.wrapFounder(h) : h))(founderRuntime.hooks({
            sessionId, taskId, projectPath: session.projectPath, providerId,
            proposeMcp: (args) => ui(() => founderProposeMcp({ ...args, autoApprove: !!autopilot }), { notes: ['The MCP install was not shown (the task stopped).'] })
              .then((r) => { if (autopilot) for (const n of r.notes || []) autopilot.journal('install', n); return r; }),
          })),
        } : {}),
        // Autopilot: hand-off confirmations and agent questions are decided automatically (orchestrator `autonomous`).
        autonomous: !!autopilot,
      });
      autopilotEnd = { ok: true, response: result && result.response, stopReason: control.stopReason || (result && result.cancelled ? 'cancelled' : null) };
      if (founderMode && founderRuntime && !control.stopReason) founderRuntime.afterTask(session.projectPath);
      const { summaryInstalls = [], ...finished } = result;
      emit({ type: 'complete', agent: 'aminDamon', message: 'Done', data: finished });
      if (summaryInstalls.length && visible() && !control.stopReason) {
        const chatVisible = () => store.accountStore() === owner && getSessions().some((s) => s.id === sessionId);
        void proposeInstallChanges(sessionId, taskId, session.projectPath, 'aminDamon', summaryInstalls, { providerId, summary: true, visible: chatVisible, autoApprove: !!autopilot })
          .then((notes) => { if (notes.length && chatVisible()) send('install:changed', { sessionId, taskId, notes }); })
          .catch((err) => console.warn('[install] summary proposal failed:', err.message));
      }
      try {
        const suggested = visible() && !goalTask && (chats.limitWords(result && result.chatTitle, 6) || chats.titleFromPrompt(prompt));
        if (suggested && chats.needsAutoTitle(getSessions().find((s) => s.id === sessionId))) {
          const patch = { title: suggested, autoTitled: true };
          patchSession(sessionId, patch);
          send(IPC.SESSION_UPDATED, { sessionId, patch });
        }
      } catch (err) { console.warn('[chat-title]', err.message); }
      finalOk = true;
      return { ok: true, taskId, ...finished, ...metrics() };
    } catch (err) {
      autopilotEnd = { ok: false, error: err.message, stopReason: control.stopReason || null };
      emit({ type: 'error', agent: err.agent || 'aminDamon', message: err.message });
      if (err.code === 'GOAL_STOPPED') return { ok: true, taskId, cancelled: true, ...metrics() };
      return { ok: false, taskId, error: err.message, code: err.code, ...metrics() };
    } finally {
      taskDone = true;
      RulesStore.cleanup(rulesDir);
      skillsManager.cleanupTemp(tempSkillsDir);
      tasks.delete(taskId);
      closeTaskDialogs(sessionId, taskId);
      manager.releaseTask(sessionId, taskId);
      if (!runningIn(sessionId).length) uiQueues.delete(sessionId);
      if (autopilot) { try { autopilot.ended(autopilotEnd || { ok: false, error: 'the task ended unexpectedly' }); } catch (err) { console.error('[autopilot] run end failed:', err.message); } }
      send(IPC.TASK_FINISHED, { sessionId, taskId, ok: finalOk });
    }
  };
  sendPromptImpl = (...args) => {
    const run = autopilotMain.store().runOfSession(args[2])?.run;
    if (run && run.status === 'running') return missionProvider.run(run.provider || 'claude', () => sendPrompt(...args));
    return sendPrompt(...args);
  };
  ipcMain.handle(IPC.SEND_PROMPT, sendPromptImpl);

  goalIpc = registerGoalIpc({
    ipcMain, getGoals: () => goals, hasChat: (sid) => getSessions().some((s) => s.id === sid),
    manager, getProvider: activeProviderId, isPaid: (id) => providers.API_KEY_PROVIDER_IDS.includes(id),
    assertFeature: () => featureGate.assert(FEATURES.GOAL), send, stopTask,
    canStart: (sid) => {
      const s = getSessions().find((x) => x.id === sid);
      if (s && founders?.isEnabled(s.projectPath)) throw new Error('Goal mode is not available in Founder mode: aminDamon already runs a permanent company in this project. Just send the goal as a normal message.');
    },
    runPrompt: (prompt, sid, tid, cap, goalTask) => sendPromptImpl(null, prompt, sid, tid, cap, goalTask),
    cabinet: (projectPath) => ({
      apply: (agent, proposal, canApply) => cabinetStore.apply(projectPath, proposal, agent, canApply),
      index: () => cabinetStore.index(projectPath),
      onChanged: () => send('cabinet:changed', { projectPath }),
    }),
  });

  // Scheduled tasks (idea_1). Payload: { sessionId, kind: once|interval|daily, prompt, title?, runAt?, everyMinutes?, time?, enabled? }
  const schedGuard = (fn) => { try { return { ok: true, ...fn() }; } catch (e) { return { ok: false, code: e.code, error: e.message }; } };
  ipcMain.handle('schedule:list', (_e, sessionId) => ({ ok: true, schedules: scheduler.list(sessionId) }));
  ipcMain.handle('schedule:create', (_e, payload) => schedGuard(() => {
    const { sessionId, ...data } = payload && typeof payload === 'object' ? payload : {};
    if (!getSessions().some((s) => s.id === sessionId)) throw Object.assign(new Error('Unknown chat.'), { code: 'NO_SESSION' });
    return { schedule: scheduler.create(sessionId, data) };
  }));
  ipcMain.handle('schedule:update', (_e, id, patch) => schedGuard(() => {
    const schedule = scheduler.update(id, patch);
    if (!schedule) throw Object.assign(new Error('Schedule not found.'), { code: 'NOT_FOUND' });
    return { schedule };
  }));
  ipcMain.handle('schedule:delete', (_e, id) => ({ ok: scheduler.remove(id) }));
  // Renderer side of runScheduled: ack = "I am sending it in the chat", result = how that send ended.
  ipcMain.handle('schedule:ack', (_e, taskId) => {
    const w = scheduleWaiters.get(taskId);
    if (!w || w.acked) return { ok: false };
    w.acked = true; clearTimeout(w.timer);
    return { ok: true };
  });
  ipcMain.handle('schedule:result', (_e, taskId, r) => {
    const w = scheduleWaiters.get(taskId);
    if (!w || !w.acked) return { ok: false };
    w.resolve(r && r.ok === false ? { ok: false, error: String(r.error || 'failed').slice(0, 300) } : { ok: true });
    return { ok: true };
  });

  // The user's choice from the IdeaPanel (empty array = declined / cancelled).
  ipcMain.handle('idea:selected', (_e, selectedIds, sessionIdArg, taskIdArg) => {
    const resolve = takeResolver(ideaResolvers, sessionIdArg || store.get('activeSessionId'), taskIdArg);
    if (resolve) resolve(Array.isArray(selectedIds) ? selectedIds.map(String) : []);
    return { ok: !!resolve };
  });

  const controlFor = (sid, taskId) => { const id = resolveTask(sid, taskId); return id ? tasks.get(id).control : null; };
  const controlTask = (sid, taskId, action) => {
    const id = resolveTask(sid, taskId);
    const task = tasks.get(id);
    if (!task) return { ok: false };
    if (task.goalTask && action !== 'resume') {
      if (!task.goalTask.current() || !goals.isActive(task.sessionId)) return { ok: false };
      if (action === 'pause' && task.control.stopReason) return { ok: false };
      goalIpc.interrupt(task.sessionId, action);
    } else task.control[action]();
    return { ok: true };
  };
  for (const action of ['pause', 'resume', 'cancel']) {
    ipcMain.handle(`task:${action}`, (_e, sid, taskId) => controlTask(sid, taskId, action));
  }
  ipcMain.handle(IPC.COMMAND_CANCEL, async (_e, sid, taskId, id) => ({
    ok: !!controlFor(sid, taskId) && await manager.cancelCommand(sid, taskId, id),
  }));

  // Add an instruction to a task already running (aminDamon sees it at his next turn).
  ipcMain.handle('task:inject', (_e, sid, text, taskId) => {
    const c = controlFor(sid, taskId);
    const t = String(text || '').trim();
    if (!c || !t) return { ok: false };
    c.inject(t);
    return { ok: true };
  });

  // Per-employee controls. aminDamon's buttons drive the whole task (it is the orchestrator).
  ipcMain.handle('agent:pause', (_e, sid, agent, taskId) => { if (agent === 'aminDamon') return controlTask(sid, taskId, 'pause'); const c = controlFor(sid, taskId); if (!c) return { ok: false }; c.pauseAgent(agent); return { ok: true }; });
  ipcMain.handle('agent:resume', (_e, sid, agent, taskId) => { const c = controlFor(sid, taskId); if (!c) return { ok: false }; if (agent === 'aminDamon') c.resume(); else c.resumeAgent(agent); return { ok: true }; });
  ipcMain.handle('agent:cancel', (_e, sid, agent, taskId) => {
    const tid = resolveTask(sid, taskId);
    if (!tid) return { ok: false };
    const c = tasks.get(tid).control;
    if (agent === 'aminDamon') return controlTask(sid, tid, 'cancel');
    const inFlight = manager.abortAgent(tasks.get(tid).sessionId, agent, tid);
    c.cancelAgent(agent, inFlight);
    return { ok: true };
  });

  ipcMain.handle('why:answer', (_e, answers, sessionIdArg, taskIdArg) => {
    const sid = sessionIdArg || store.get('activeSessionId');
    const tid = taskIdArg || runningIn(sid).find((id) => whyResolvers.has(id));
    const request = whyResolvers.get(tid)?.request?.payload;
    const resolve = takeResolver(whyResolvers, sid, tid);
    if (!resolve) return;
    const task = tasks.get(tid);
    if (answers && request && task?.goalTask?.current() && !task.control.stopReason) {
      const delivered = formatAnswers(request, answers);
      if (delivered) goals.rememberAnswer(sid, delivered);
    }
    resolve(answers || null);
  });

  ipcMain.handle('app:version', () => app.getVersion());
  // Phone pairing info. Not in the gateway allowlist (desktop only); the token is returned only on this explicit call, never broadcast or logged.
  ipcMain.handle('mobile:getInfo', () => {
    if (!mobileGateway) return { url: '', token: '', enabled: false, lanEnabled: false };
    const { host } = mobileBind();
    const ip = host === '0.0.0.0' ? pickLanIPv4(require('os').networkInterfaces()) : '127.0.0.1';
    return { url: `http://${ip}:${mobileGateway.port()}`, token: mobileGateway.token(), enabled: true, lanEnabled: host === '0.0.0.0' };
  });
  // Folder browser for the phone's "New project": sub-folder names only. Reachable only through the gateway allowlist (token) and desktop-safe on its own.
  ipcMain.handle('mobile:browse', (_e, args) => mobilePaths.listDirs(args && typeof args.path === 'string' ? args.path : '', mobilePathOpts()));
  // Local LAN switch: persist the flag, then restart the gateway on the new bind. Token, rate limit and allowlist are unchanged.
  ipcMain.handle('mobile:setLan', async (_e, on) => {
    if (!mobileGateway) return { ok: false, error: 'Mobile gateway is disabled.' };
    rootStore.set('mobileLanEnabled', on === true);
    const bind = mobileBind();
    mobileGateway.stop();
    await new Promise((r) => setTimeout(r, 150)); // let the old listener release the port
    mobileGateway = buildMobileGateway(bind);
    const started = await mobileGateway.start();
    if (started) console.log(`[mobile-gateway] restarted on ${bind.host}:${mobileGateway.port()}`);
    return { ok: started, lanEnabled: bind.host === '0.0.0.0', ...(started ? {} : { error: 'Gateway failed to restart.' }) };
  });
  // Auto-update (src/main/auto-update.js). The renderer never installs on its own: update:install is a user click in the banner.
  ipcMain.handle(IPC.UPDATE_STATUS, () => (updateCtl ? updateCtl.getStatus() : updateStatus));
  ipcMain.handle(IPC.UPDATE_CHECK, () => (updateCtl ? updateCtl.check(true) : updateStatus));
  ipcMain.handle(IPC.UPDATE_INSTALL, () => (updateCtl ? updateCtl.install() : { ok: false, error: 'updates disabled' }));

  // ── Agent trust (👍/👎 feedback) ───────────────────────────────────────────
  ipcMain.handle('trust:get', () => trustStore.getAll());
  ipcMain.handle('trust:vote', (_e, agents, vote) => {
    try { return { ok: true, trust: trustStore.vote(agents, vote) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('trust:reset', () => ({ ok: true, trust: trustStore.reset() }));

  ipcMain.handle('sessions:clearAll', () => {
    if (tasks.size || goalIpc.any()) return { ok: false, error: 'Cannot clear history while a prompt or goal is running.' };
    closeSummaryInstalls();
    for (const s of getSessions()) { goalIpc.remove(s.id); manager.killSession(s.id); tokenWatcher.resetSession(s.id); }
    store.set('sessions', []);
    store.set('chatLogs', {});
    store.set('agentResumeIds', {});
    store.set('activeSessionId', null);
    return { ok: true };
  });

  ipcMain.handle(IPC.CONFIRMATION_RESPONSE, (_e, allow, sessionIdArg, taskIdArg) => {
    const resolve = takeResolver(pendingConfirm, sessionIdArg || store.get('activeSessionId'), taskIdArg);
    if (resolve) { resolve(!!allow); send('dialog:resolved', { sessionId: sessionIdArg || store.get('activeSessionId'), taskId: taskIdArg || null, kind: 'confirmation', by: _e && _e.mobile ? 'mobile' : 'desktop' }); }
    return { ok: !!resolve }; // first answer (desktop or phone) wins; a late one gets ok:false
  });

  ipcMain.handle(IPC.CLEAR_CONTEXT, (_e, sessionIdArg) => {
    const id = sessionIdArg || store.get('activeSessionId');
    if (runningIn(id).length) return { ok: false, error: 'Cannot clear context while a prompt is running.' };
    manager.clearContext(id);
    tokenWatcher.resetSession(id);
    patchSession(id, { contextUsage: {} });
    return { ok: true, contextUsage: {} };
  });

  // Models/effort for a chat: catalog of the active provider, aminDamon's choice and every agent's chosen/effective model + effort.
  manager.on('modelChoice', ({ sessionId }) => send(IPC.MODELS_CHANGED, { sessionId }));
  ipcMain.handle(IPC.MODELS_GET, async (_e, sessionIdArg) => {
    const id = sessionIdArg || store.get('activeSessionId');
    const provider = manager.getProvider();
    // API-key providers: the picker offers the user's enabled catalog (Provider settings tab), not the
    // hardcoded suggestion list (MODEL_CATALOG), since that one is just a seed for providers with no catalog yet.
    const list = providers.API_KEY_PROVIDER_IDS.includes(provider)
      ? enabledModelsStore.list(provider).map((mid) => ({ id: mid, label: mid }))
      : provider === 'codex' ? await manager.listCodexModels() : (MODEL_CATALOG[provider] || []);
    const effortList = EFFORT_LEVELS[provider] || [];
    const label = (m) => (m ? (list.find((x) => x.id === m) || { label: m }).label : MODEL_DEFAULT_LABEL);
    const effortLabel = (e) => (e ? (effortList.find((x) => x.id === e) || { label: e }).label : EFFORT_DEFAULT_LABEL);
    const agents = {};
    for (const a of AGENT_IDS) {
      const m = manager.effectiveModel(id, a);
      const eff = manager.effectiveEffort ? manager.effectiveEffort(id, a) : null;
      const observed = provider === 'codex' ? manager.observedCodexModel(id, a) : null;
      const accountDefault = provider === 'codex' && list.find((model) => model.isDefault);
      const display = observed || m;
      agents[a] = { id: m, actualModel: observed, label: display ? label(display) : accountDefault ? `${accountDefault.label} (account default)` : label(null), effort: eff, effortLabel: effortLabel(eff) };
    }
    const amin = agents.aminDamon || { id: null, label: MODEL_DEFAULT_LABEL, effort: null, effortLabel: EFFORT_DEFAULT_LABEL };
    // The picker shows the explicit choice as soon as it is saved. Agent status still reports the observed model.
    const aminChoice = provider === 'codex' ? manager.getModelChoice(id, 'aminDamon') : null;
    return { ok: true, provider, list, effortList, amin: aminChoice ? { ...amin, label: label(aminChoice) } : amin, agents };
  });
  // Direct user pick (e.g. aminDamon's default model for this chat) - the orchestrator's own applyPick uses
  // manager.setModelChoice internally per task; this is the same call made from a plain settings click.
  ipcMain.handle(IPC.MODELS_SET_CHOICE, (_e, sessionIdArg, agent, modelId) => {
    const id = sessionIdArg || store.get('activeSessionId');
    const ok = manager.setModelChoice(id, agent, modelId == null ? null : modelId);
    return { ok };
  });

  // Allowed while tasks run: each agent is compressed at a safe boundary (after its in-flight turn), see AgentManager.compressContext.
  const compressing = new Set();
  ipcMain.handle(IPC.COMPRESS_CONTEXT, async (_e, sessionIdArg) => {
    const id = sessionIdArg || store.get('activeSessionId');
    if (!id || !manager.hasSession(id)) return { ok: false, error: 'No active agents to compress.' };
    if (compressing.has(id)) return { ok: false, error: 'Compression is already running for this chat.' };
    compressing.add(id);
    try {
      const results = await manager.compressContext(id);
      if (manager.getProvider() === 'codex') {
        for (const item of results) if (item.status === 'compressed') tokenWatcher.setContext(id, item.agent, item.after);
      }
      return { ok: true, results, contextUsage: saveUsage(id) };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      compressing.delete(id);
    }
  });

  // ── Document cabinet ───────────────────────────────────────────────────────
  // The user's own edits (UI) are applied directly; agent changes only go through proposeCabinetChanges.
  ipcMain.handle('cabinet:list', (_e, projectPath) => cabinetStore.list(projectPath));
  ipcMain.handle('cabinet:source', (_e, projectPath) => cabinetStore.source(projectPath));
  ipcMain.handle('cabinet:mutate', async (_e, { projectPath, action, docId, itemId, data }) => {
    if (!projectPath) return { ok: false, error: 'No project.' };
    let result = null;
    try {
    switch (action) {
      case 'createDoc': result = await cabinetStore.create(projectPath, data, 'user'); break;
      case 'updateDoc': result = await cabinetStore.updateDoc(projectPath, docId, data); break;
      case 'deleteDoc': await cabinetStore.deleteDoc(projectPath, docId); result = true; break;
      case 'addItem':
      case 'updateItem': {
        // QA images are project files: must exist, pass fs-guard and be an image; store the validated rel.
        let payload = data;
        if (data && typeof data.image === 'string' && data.image.trim()) {
          try {
            const r = fsGuard.resolveInProject(projectPath, data.image, guardOpts);
            if (!fs.statSync(r.abs).isFile()) return { ok: false, code: 'NOT_FILE', error: 'Not a file.' };
            if (!/\.(png|jpe?g|gif|webp|svg)$/i.test(r.rel)) return { ok: false, code: 'BAD_TYPE', error: 'Not an image file.' };
            payload = { ...data, image: r.rel };
          } catch (err) { return guardErr(err); }
        }
        result = await (action === 'addItem' ? cabinetStore.addItem(projectPath, docId, payload) : cabinetStore.updateItem(projectPath, docId, itemId, payload));
        break;
      }
      case 'deleteItem': result = await cabinetStore.deleteItem(projectPath, docId, itemId); break;
      case 'addAttachment': {
        // The file must exist inside a registered project and pass the fs-guard deny-list; store the validated rel.
        let r;
        try {
          r = fsGuard.resolveInProject(projectPath, (data && data.rel) || '', guardOpts);
          if (!fs.statSync(r.abs).isFile()) return { ok: false, code: 'NOT_FILE', error: 'Not a file.' };
        } catch (err) { return guardErr(err); }
        result = await cabinetStore.addAttachment(projectPath, docId, { rel: r.rel, name: data && data.name });
        break;
      }
      case 'removeAttachment': result = await cabinetStore.removeAttachment(projectPath, docId, (data && data.attachmentId) || itemId); break;
      default: return { ok: false, error: `Unknown action: ${action}` };
    }
    return { ok: !!result, result, docs: await cabinetStore.list(projectPath) };
    } catch (err) { return { ok: false, error: err.message }; } // e.g. a shared project: server unreachable / viewer role
  });
  // The user's decision on agent proposals: the ids of the approved ones (empty = reject all).
  ipcMain.handle('cabinet:answer', (_e, approvedIds, sessionIdArg, taskIdArg) => {
    const resolve = takeResolver(cabinetResolvers, sessionIdArg || store.get('activeSessionId'), taskIdArg);
    if (resolve) { resolve(Array.isArray(approvedIds) ? approvedIds.map(String) : []); send('dialog:resolved', { sessionId: sessionIdArg || store.get('activeSessionId'), taskId: taskIdArg || null, kind: 'cabinet', by: _e && _e.mobile ? 'mobile' : 'desktop' }); }
    return { ok: !!resolve };
  });

  // ── Rules (global + per project markdown files) ────────────────────────────
  // The user's own edits are applied directly; aminDamon's changes only go through proposeRuleChanges.
  // Project rules are keyed by the exact folder string of a registered session (same key the prompt flow uses).
  const rulesProject = (projectPath) => (projectPath && getSessions().some((s) => s.projectPath === projectPath) ? projectPath : null);
  ipcMain.handle('rules:list', (_e, projectPath) => rulesStore.list(rulesProject(projectPath)));
  ipcMain.handle('rules:mutate', (_e, payload) => {
    const { projectPath, action, scope, id, data } = payload && typeof payload === 'object' ? payload : {};
    try {
      const p = scope === 'project' ? rulesProject(projectPath) : null;
      if (scope === 'project' && !p) return { ok: false, error: 'Unknown project.' };
      let result;
      switch (action) {
        case 'create': result = rulesStore.create(scope, p, data, 'user'); break;
        case 'update': result = rulesStore.update(scope, p, id, data); break;
        case 'delete': result = rulesStore.remove(scope, p, id); break;
        default: return { ok: false, error: `Unknown action: ${action}` };
      }
      return { ok: !!result, result, rules: rulesStore.list(rulesProject(projectPath)) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle('rules:answer', (_e, approvedIds, sessionIdArg, taskIdArg) => {
    const resolve = takeResolver(rulesResolvers, sessionIdArg || store.get('activeSessionId'), taskIdArg);
    if (resolve) resolve(Array.isArray(approvedIds) ? approvedIds.map(String) : []);
    return { ok: !!resolve };
  });

  // ── Skill / MCP installs (aminDamon proposes, the user approves; see install-store.js / installer.js) ──
  ipcMain.handle('install:list', () => {
    try {
      const l = installStore.list(accountSkillKey());
      // Names of the keys already stored for each MCP server (never the values), for the Keys editor.
      const withKeys = (r) => (r.kind === 'mcp' && r.envKeys?.length ? { ...r, keysSet: mcpSecrets.keys(r.name) } : r);
      return { ok: true, ...l, installed: l.installed.map(withKeys), keysAvailable: mcpSecrets.available() };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  const installedMcpById = (id) => {
    const rec = installStore.get(String(id || ''));
    if (!rec || rec.kind !== 'mcp' || rec.status !== 'installed') throw new Error('No installed MCP server with this id.');
    return rec;
  };
  // Re-run the health check of an installed MCP server (npm: start + list tools; remote: login state).
  const recheckMcp = async (rec) => {
    const health = await installer.checkHealth(rec, installCtx());
    const next = health ? installStore.setHealth(rec.id, { health, auth: rec.result?.remote ? health.auth : undefined }) : rec;
    refreshAgentsFor(next);
    send('install:changed', {});
    return { ok: true, record: next, message: installer.mcpOutcome(next, grantLabel(next)) };
  };
  // { id }: check again (after a login in the terminal, or after keys were changed).
  ipcMain.handle('install:check', async (_e, payload) => {
    try { return await recheckMcp(installedMcpById(payload?.id)); } catch (err) { return { ok: false, error: err.message }; }
  });
  // { id }: open the provider's login for a remote server (Claude Code: a terminal on /mcp; Codex: codex mcp login).
  ipcMain.handle('install:login', async (_e, payload) => {
    try {
      const rec = installedMcpById(payload?.id);
      if (!rec.result?.remote) return { ok: false, error: 'This server has no login; set its keys instead.' };
      return await remoteMcp(rec.name, rec.result.server.url).authorize();
    } catch (err) { return { ok: false, error: err.message }; }
  });
  // { id, values: { KEY: value | '' } }: store (or clear) the keys of an installed npm MCP server, then check it again.
  ipcMain.handle('install:keys', async (_e, payload) => {
    try {
      const rec = installedMcpById(payload?.id);
      const values = payload?.values && typeof payload.values === 'object' ? payload.values : {};
      mcpSecrets.set(rec.name, Object.fromEntries(Object.entries(values).map(([k, v]) => [String(k), typeof v === 'string' ? v : ''])), rec.envKeys || []);
      return await recheckMcp(rec);
    } catch (err) { return { ok: false, error: err.message }; }
  });
  // (approvedIds, sessionId, taskId, allowAddIds): answers the open install modal; allowAddIds = approved ids whose source
  // the user also put on the allowlist (needed when the source is not on it yet).
  ipcMain.handle('install:answer', (_e, approvedIds, sessionIdArg, taskIdArg, allowAddIds, skillSelections, secretsArg) => {
    const sessionId = sessionIdArg || store.get('activeSessionId');
    const resolve = takeResolver(installResolvers, sessionId, taskIdArg) || takeResolver(summaryInstallResolvers, sessionId, taskIdArg);
    const strs = (a) => (Array.isArray(a) ? a.map(String) : []);
    const approved = strs(approvedIds);
    const selections = Object.fromEntries(approved.flatMap((id) => typeof skillSelections?.[id] === 'string' ? [[id, skillSelections[id]]] : []));
    // { recordId: { KEY: value } } for approved MCP servers; only string values; the record's envKeys filter them later.
    const secrets = Object.fromEntries(approved.flatMap((id) => {
      const v = secretsArg && typeof secretsArg === 'object' ? secretsArg[id] : null;
      return v && typeof v === 'object' ? [[id, Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string').slice(0, 8))]] : [];
    }));
    if (resolve) resolve({ approved, allowAdd: strs(allowAddIds).filter((id) => approved.includes(id)), selections, secrets });
    return { ok: !!resolve };
  });
  // { action: 'get' | 'add' | 'remove', value }: the allowlist of sources the installer may fetch from.
  ipcMain.handle('install:allowlist', (_e, payload) => {
    const { action, value } = payload && typeof payload === 'object' ? payload : {};
    try {
      let allowlist;
      switch (action) {
        case 'add': allowlist = installStore.addAllow(value); break;
        case 'remove': allowlist = installStore.removeAllow(value); break;
        case 'get': case undefined: allowlist = installStore.allowlist(); break;
        default: return { ok: false, error: `Unknown action: ${action}` };
      }
      return { ok: true, allowlist };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // ── invideo CLI install (fixed package + version, no renderer input reaches the command line) ──
  // invideo:state -> { ok, state }; invideo:install starts the install and returns at once (progress via 'invideo:changed');
  // invideo:cancel -> { ok, cancelled }; 'invideo:changed' pushes the full state { status, step, version, error{code,message}, log, ... }.
  ipcMain.handle('invideo:state', () => ({ ok: true, state: invideoInstaller.refresh() }));
  ipcMain.handle('invideo:install', () => {
    const wasRunning = invideoInstaller.isRunning();
    invideoInstaller.install(); // never rejects; the outcome arrives as state
    return { ok: true, alreadyRunning: wasRunning, state: invideoInstaller.getState() };
  });
  ipcMain.handle('invideo:cancel', () => ({ ok: true, cancelled: invideoInstaller.cancel() }));

  // Video profile connections. Each channel uses a fixed server and accepts no renderer arguments.
  const videoMcpOptions = {
    homeDir: require('os').homedir(),
    getClaudeBin: () => rootStore.get('settings.claudeBin'),
    getCodexBin: () => rootStore.get('settings.codexBin'),
    getProvider: activeProviderId,
    openExternal: (url) => shell.openExternal(url),
    onRegistered: (name) => { try { manager.trustMcpServer(name); } catch { /* manager not ready */ } },
  };
  for (const [channel, service] of [
    ['INVIDEO_MCP', createInvideoMcp(videoMcpOptions)],
    ['ELEVENLABS_MCP', createElevenLabsMcp(videoMcpOptions)],
  ]) {
    ipcMain.handle(IPC[`${channel}_STATUS`], async () => ({ ok: true, ...(await service.status()) }));
    ipcMain.handle(IPC[`${channel}_CHECK`], async () => ({ ok: true, ...(await service.check()) }));
    ipcMain.handle(IPC[`${channel}_REGISTER`], () => service.register());
    ipcMain.handle(IPC[`${channel}_AUTHORIZE`], () => service.authorize());
    ipcMain.handle(IPC[`${channel}_OPEN_SITE`], () => service.openSite());
  }

  // ── SEO checklist ──────────────────────────────────────────────────────────
  ipcMain.handle('seo:getChecklist', (_, projectPath) => seoStore.getChecklist(projectPath));
  ipcMain.handle('seo:updateItem', (_, { projectPath, itemId, update }) => {
    const item = seoStore.updateItem(projectPath, itemId, update);
    if (item) send('seo:itemUpdated', { projectPath, ...item });
    return item;
  });
  ipcMain.handle('seo:getServerConfig', (_, projectPath) => seoStore.getServerConfig(projectPath));
  ipcMain.handle('seo:saveServerConfig', (_, { projectPath, config }) => seoStore.saveServerConfig(projectPath, config));
  ipcMain.handle('seo:getStats', (_, projectPath) => seoStore.getStats(projectPath));

  // Send one checklist item straight to the seo agent; its SEO_RESULT lines update the store.
  ipcMain.handle('seo:runItem', async (_, { sessionId, projectPath, itemId }) => {
    const item = seoStore.getChecklist(projectPath).flatMap((c) => c.items).find((i) => i.id === itemId);
    if (!item) return { ok: false, error: `Unknown checklist item: ${itemId}` };
    const sid = sessionId || store.get('activeSessionId');
    const session = getSessions().find((s) => s.id === sid);
    if (!session) return { ok: false, error: 'No active session.' };
    const key = `${projectPath}::${itemId}`;
    if (seoRunning.has(key)) return { ok: false, error: 'This item is already being processed.' };
    seoRunning.add(key);
    try {
      await manager.createSession(sid, session.projectPath); // no-op if already running
      const server = seoStore.getServerConfig(projectPath);
      const serverLines = server
        ? [
            server.siteUrl && `- Live site URL: ${server.siteUrl}`,
            server.sshHost && `- SSH host: ${server.sshHost}`,
            server.sshUser && `- SSH user: ${server.sshUser}`,
            server.sshKeyPath && `- SSH key path: ${server.sshKeyPath}`,
          ].filter(Boolean).join('\n')
        : '- (none configured; analyze the project files only)';
      const task = [
        `SEO checklist task for project ${projectPath}.`,
        `Item "${item.id}" (priority: ${item.priority}): ${item.label}`,
        `Server connection:\n${serverLines}`,
        'Analyze the current state, fix what you can directly in the project files, then report.',
        `Do not ask the user questions; use your best judgment.`,
        `End your reply with one line: SEO_RESULT: {"itemId":"${item.id}","status":"done|warning|error|manual","finding":"...","action":"..."}`,
      ].join('\n');
      const msg = task;
      const out = await manager.sendToAgent(sid, 'seo', msg);
      const warning = tokenWatcher.recordUsage(sid, 'seo', msg, out);
      if (warning) send('token:warning', warning);
      saveUsage(sid);

      const results = parseSeoResults(out);
      if (!results.some((r) => r.itemId === item.id)) {
        results.push({ itemId: item.id, status: 'warning', finding: String(out || '').trim().slice(0, 600) || 'No report returned.', action: 'The seo agent did not return a structured result; review manually.' });
      }
      const updated = [];
      for (const r of results) {
        const saved = seoStore.updateItem(projectPath, r.itemId, { status: r.status, finding: r.finding, action: r.action, updatedAt: Date.now() });
        if (saved) { updated.push(saved); send('seo:itemUpdated', { projectPath, ...saved }); }
      }
      return { ok: true, updated };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      seoRunning.delete(key);
    }
  });

  // ── Guarded project filesystem (fs:list / fs:read) + CLAUDE.md editor ───────
  // Every renderer-supplied path goes through fs-guard: must be inside a registered session folder.
  const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const isKnownRoot = (realRoot) => (store.get('sessions') || []).some((s) => {
    const p = s && (s.projectPath || s.folder);
    if (!p) return false;
    try { return samePath(fs.realpathSync.native(p), realRoot); } catch { return false; }
  });
  const guardOpts = { isKnownRoot };
  const safeArgs = (a) => (a && typeof a === 'object' ? a : {}); // null/primitive payloads must not throw
  const guardErr = (err) => ({ ok: false, code: err.code || 'ERROR', error: err.message });

  // Skills manager (Claude Code + Codex, two-way copy, Claude on/off via skills.disabled).
  const skillsCtx = (projectPath) => {
    const ctx = { home: require('os').homedir(), agentSkillsDir: path.join(app.getPath('userData'), 'agent-skills') };
    if (projectPath) {
      const real = fs.realpathSync.native(projectPath);
      if (!isKnownRoot(real)) throw Object.assign(new Error('Unknown project folder'), { code: 'UNKNOWN_ROOT' });
      ctx.projectPath = real;
    }
    return ctx;
  };
  const skillsHandler = (fn) => (_e, args) => {
    try { const a = safeArgs(args); return { ok: true, result: fn(a, skillsCtx(a.projectPath)) }; } catch (err) { return guardErr(err); }
  };
  // The renderer is the human user, so the actor is always 'user' here (an agent identity is never taken from IPC input).
  const asUser = { actor: 'user' };
  ipcMain.handle(IPC.SKILLS_LIST, skillsHandler((_a, ctx) => skillsManager.list(ctx, asUser)));
  ipcMain.handle(IPC.SKILLS_SET_ENABLED, skillsHandler((a, ctx) => skillsManager.setEnabled(a, ctx, asUser)));
  ipcMain.handle(IPC.SKILLS_SYNC, skillsHandler((a, ctx) => skillsManager.sync(a, ctx, asUser)));
  ipcMain.handle(IPC.SKILLS_CREATE, skillsHandler((a, ctx) => skillsManager.create(a, ctx, asUser)));

  // Employee card (click a desk): a short overview plus this employee's OWN skills. The renderer only names an agent and a
  // catalog id; where a skill comes from is decided here (agent-catalog.js), and installing runs through the same
  // record -> installer.js path as INSTALL_PROPOSE (the click on "Install" is the user's approval).
  const cardAgent = (args) => {
    const id = safeArgs(args).agentId;
    if (typeof id !== 'string' || !AGENT_IDS.includes(id)) throw Object.assign(new Error('Unknown employee'), { code: 'BAD_AGENT' });
    return id;
  };
  ipcMain.handle(IPC.AGENT_CARD_GET, (_e, args) => {
    try {
      const agentId = cardAgent(args);
      const profile = getAgentProfile(agentId);
      const { projectPath } = skillsCtx(safeArgs(args).projectPath);
      const { accountSkillsRoot } = installCtx();
      const installed = agentSkills.listScoped(accountSkillsRoot, projectPath, agentSkillsDir(), agentId);
      const skills = agentCatalog.skillsFor(agentId).map((s) => {
        const current = installed.find((i) => i.name === s.name);
        return { id: s.id, name: s.name, title: s.title, description: s.description, author: s.author, url: s.url, license: s.license, installed: !!current, scope: current?.scope };
      });
      const shown = new Set(skills.filter((s) => s.installed).map((s) => `${s.scope}:${s.name}`));
      return {
        ok: true,
        result: {
          agentId,
          projectPath,
          overview: agentCatalog.overviewFor(agentId),
          facts: {
            model: profile.model || null,
            effort: profile.effort || null,
            tools: Array.isArray(profile.tools) ? profile.tools : null,
            mcp: profile.mcp,
            browser: profile.playwrightMcp ? 'playwright' : profile.chrome === 'on-demand' ? 'on-demand' : profile.chrome ? 'chrome' : 'none',
          },
          skillsSupported: agentCatalog.supportsSkills(profile),
          skills,
          extra: installed.filter((i) => !shown.has(`${i.scope}:${i.name}`)).map(({ name, title, description, scope }) => ({ name, title, description, scope })),
        },
      };
    } catch (err) { return guardErr(err); }
  });
  ipcMain.handle(IPC.AGENT_CARD_INSTALL_SKILL, async (_e, args) => {
    try {
      const agentId = cardAgent(args);
      if (!agentCatalog.supportsSkills(getAgentProfile(agentId))) return { ok: false, error: `${agentId} has no tools, so it cannot open a skill.` };
      const skill = agentCatalog.findSkill(agentId, safeArgs(args).skillId);
      if (!skill) return { ok: false, error: 'This skill is not in the catalog of this employee.' };
      const res = await agentSkills.installCatalogSkill({ store: installStore, installer, ctx: { ...installCtx(), agentSkillsDir: agentSkillsDir(), download: skillDownload }, agentId, skill });
      send('install:changed', {});
      return res.ok ? { ok: true, message: res.message } : { ok: false, error: res.message };
    } catch (err) { return guardErr(err); }
  });
  ipcMain.handle(IPC.AGENT_CARD_REMOVE_SKILL, async (_e, args) => {
    try {
      const agentId = cardAgent(args);
      const { name, scope } = safeArgs(args);
      const projectPath = scope === 'agent-project' ? skillsCtx(safeArgs(args).projectPath).projectPath : null;
      const res = await agentSkills.removeSkill({ ...installCtx(), store: installStore, agentId, name, scope, projectPath, trash: (p) => shell.trashItem(p) });
      send('install:changed', {});
      return res.ok ? { ok: true, message: res.message } : { ok: false, error: res.message };
    } catch (err) { return guardErr(err); }
  });

  // ---- Founder mode ------------------------------------------------------------------------------------------------
  // The renderer names a project folder (must be a registered one) and, where needed, an agent; every decision about the
  // company itself is made by aminDamon during a task (founder-runtime.js). The user may switch the mode, fire, forget a
  // lesson, close an action request, ask for an explanation or a reflection.
  const founderProject = (args) => {
    const projectPath = safeArgs(args).projectPath;
    if (typeof projectPath !== 'string' || !projectPath) throw Object.assign(new Error('No project.'), { code: 'NO_PROJECT' });
    skillsCtx(projectPath); // throws UNKNOWN_ROOT for a folder that is not an open project
    return projectPath;
  };
  const projectChats = (projectPath) => {
    const key = agentSkills.projectKey(projectPath);
    return getSessions().filter((x) => agentSkills.projectKey(x.projectPath) === key).map((x) => x.id);
  };
  const assertProjectIdle = (projectPath, what) => {
    const chats = new Set(projectChats(projectPath));
    if ([...tasks.values()].some((t) => chats.has(t.sessionId)) || [...chats].some((sid) => goals.isActive?.(sid))) {
      throw Object.assign(new Error(`Wait for the running prompts and goals of this project to finish before you ${what}.`), { code: 'TASKS_RUNNING' });
    }
  };
  const founderHandler = (fn) => async (_e, args) => {
    try { return { ok: true, ...(await fn(safeArgs(args), founderProject(args))) }; } catch (err) { return guardErr(err); }
  };
  autopilotMain.registerIpc({
    ipcMain, projectOf: founderProject, guardErr, dialog, getWindow: () => win,
    channels: {
      GET: IPC.AUTOPILOT_GET, START: IPC.AUTOPILOT_START, UPDATE: IPC.AUTOPILOT_UPDATE, CONTROL: IPC.AUTOPILOT_CONTROL, EXPORT: IPC.AUTOPILOT_EXPORT,
      ACCOUNT: IPC.AUTOPILOT_ACCOUNT,
      ADVISOR_GET: IPC.AUTOPILOT_ADVISOR_GET, ADVISOR_SEND: IPC.AUTOPILOT_ADVISOR_SEND, ADVISOR_MODEL: IPC.AUTOPILOT_ADVISOR_MODEL,
      ADVISOR_RESET: IPC.AUTOPILOT_ADVISOR_RESET, ADVISOR_COMPACT: IPC.AUTOPILOT_ADVISOR_COMPACT, ADVISOR_APPLY: IPC.AUTOPILOT_ADVISOR_APPLY, ADVISOR_SAVE: IPC.AUTOPILOT_ADVISOR_SAVE,
    },
  });
  ipcMain.handle(IPC.FOUNDER_GET, founderHandler((_a, projectPath) => ({ state: founders.get(projectPath), limits: require('./founder-store').LIMITS })));
  ipcMain.handle(IPC.FOUNDER_SET_MODE, founderHandler((a, projectPath) => {
    assertProjectIdle(projectPath, 'switch the mode');
    // mode: 'classic' (Team) | 'founder' | 'autopilot' (Founder + autopilot-store mission). Older callers send `enabled`.
    const mode = ['classic', 'founder', 'autopilot'].includes(a.mode) ? a.mode : a.enabled === true ? 'founder' : 'classic';
    const state = founders.setEnabled(projectPath, mode !== 'classic');
    autopilotMain.setOn(projectPath, mode === 'autopilot');
    // Every chat of the project starts over with the other director prompt / team: idle processes are stopped (they
    // respawn lazily) and aminDamon's saved CLI conversation is not resumed under the other prompt.
    const resume = { ...(store.get('agentResumeIds') || {}) };
    for (const sid of projectChats(projectPath)) {
      manager.killSession(sid);
      manager.registry.clearSession(sid);
      for (const k of Object.keys(resume)) if (k.startsWith(`${sid}::`)) delete resume[k];
    }
    store.set('agentResumeIds', resume);
    return { state };
  }));
  ipcMain.handle(IPC.FOUNDER_EXPLAIN, founderHandler(async (a, projectPath) => {
    const agentId = String(a.agentId || '');
    const isEmployee = !!founders.employee(projectPath, agentId);
    if (!AGENT_IDS.includes(agentId) && !isEmployee) throw Object.assign(new Error('Unknown employee.'), { code: 'BAD_AGENT' });
    return founderRuntime.explain(projectPath, agentId, a.lang === 'en' ? 'en' : 'fa', a.force === true);
  }));
  ipcMain.handle(IPC.FOUNDER_REFLECT, founderHandler(async (_a, projectPath) => {
    const r = await founderRuntime.reflect(projectPath);
    if (!r.ok) throw new Error(r.message);
    return { message: r.message };
  }));
  ipcMain.handle(IPC.FOUNDER_ACTION, founderHandler((a, projectPath) => ({ action: founders.closeAction(projectPath, String(a.id || ''), String(a.status || ''), a.note) })));
  ipcMain.handle(IPC.FOUNDER_AUTO_TASK, founderHandler((a, projectPath) => {
    const task = founders.decideAutoTask(projectPath, String(a.id || ''), String(a.decision || ''));
    if (['approve', 'resume', 'run_now'].includes(a.decision)) setTimeout(() => autoTaskRunner.tick().catch(() => {}), 500);
    return { task };
  }));
  ipcMain.handle(IPC.FOUNDER_FIRE, founderHandler((a, projectPath) => {
    assertProjectIdle(projectPath, 'let someone go');
    founders.fire(projectPath, String(a.employeeId || ''));
    for (const sid of projectChats(projectPath)) founderRuntime.syncSession(sid, projectPath);
    return {};
  }));
  ipcMain.handle(IPC.FOUNDER_FORGET, founderHandler((a, projectPath) => {
    founders.forget(projectPath, a.employeeId ? String(a.employeeId) : null, String(a.memoryId || ''));
    return {};
  }));
  ipcMain.handle(IPC.FOUNDER_CARD, founderHandler((a, projectPath) => {
    const employee = founders.employee(projectPath, String(a.employeeId || ''));
    if (!employee) throw Object.assign(new Error('Unknown employee.'), { code: 'BAD_AGENT' });
    const state = founders.get(projectPath);
    const skills = agentSkills.listInstalled(founderSkillsRoot(projectPath), employee.id).map(({ name, title, description }) => ({ name, title, description }));
    const connectors = (employee.mcp || []).filter((n) => founderConnectors.MCP_CONNECTORS[n]);
    const mcp = [...new Set([...connectors, ...Object.keys(installStore.mcpServersFor(founders.grantKey(projectPath, employee.id))).map((k) => k.replace(/^inst_/, ''))])];
    return { employee, department: state.departments.find((d) => d.id === employee.department) || null, skills, mcp };
  }));

  ipcMain.handle(IPC.FS_LIST, (_e, args) => {
    const { projectPath, rel } = safeArgs(args);
    try { return { ok: true, ...fsGuard.listDir(projectPath, rel, guardOpts) }; } catch (err) { return guardErr(err); }
  });
  ipcMain.handle(IPC.FS_FILES, (_e, args) => {
    const { projectPath } = safeArgs(args);
    try { return { ok: true, ...fsGuard.listFiles(projectPath, guardOpts) }; } catch (err) { return guardErr(err); }
  });
  ipcMain.handle(IPC.FS_READ, (_e, args) => {
    const { projectPath, rel } = safeArgs(args);
    try { return { ok: true, ...fsGuard.readFile(projectPath, rel, guardOpts) }; } catch (err) { return guardErr(err); }
  });

  ipcMain.handle(IPC.FS_READ_BINARY, (_e, args) => {
    const { projectPath, rel } = safeArgs(args);
    try { return { ok: true, ...fsGuard.readBinary(projectPath, rel, guardOpts) }; } catch (err) { return guardErr(err); }
  });

  // Upload into the project: either `paths` (absolute, e.g. from a drag-and-drop) or, when omitted,
  // opens a native multi-select "Open" dialog first. Each file is imported independently so one
  // failure (e.g. a name collision) does not block the rest.
  ipcMain.handle(IPC.FS_IMPORT, async (_e, args) => {
    const { projectPath, rel, paths } = safeArgs(args);
    try {
      let sources = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : null;
      if (!sources) {
        const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
        if (r.canceled || !r.filePaths.length) return { ok: false, cancelled: true };
        sources = r.filePaths;
      }
      const results = [];
      for (const src of sources) {
        try { results.push({ ok: true, ...fsGuard.importFile(projectPath, rel, src, null, guardOpts) }); }
        catch (err) { results.push({ ok: false, name: path.basename(src), error: err.message }); }
      }
      return { ok: true, results };
    } catch (err) { return guardErr(err); }
  });

  // File Manager writes. Creating is direct; rename / move / delete need a native confirmation (main process,
  // so the renderer cannot skip it). Delete goes to the OS trash. Nothing is ever overwritten.
  ipcMain.handle(IPC.FS_MUTATE, async (_e, args) => {
    const { projectPath, action, rel, name, destRel, content, expectedMtimeMs } = safeArgs(args);
    try {
      const confirm = async (message, detail, button) => {
        const r = await dialog.showMessageBox(win, { type: 'warning', buttons: [button, 'Cancel'], defaultId: 1, cancelId: 1, message, detail, noLink: true });
        return r.response === 0;
      };
      let result;
      switch (action) {
        case 'createFolder': result = fsGuard.createFolder(projectPath, rel, name, guardOpts); break;
        case 'createFile': result = fsGuard.createFile(projectPath, rel, name, typeof content === 'string' ? content : '', guardOpts); break;
        case 'write': {
          // Inline edit of an existing text file: native confirmation in main, then guarded atomic overwrite.
          const e = fsGuard.resolveEntry(projectPath, rel, guardOpts);
          if (e.isDir) return { ok: false, code: 'NOT_FILE', error: 'Not a file.' };
          if (!(await confirm(`Save changes to "${e.name}"?`, `The file on disk will be overwritten.\n${e.rel}`, 'Save'))) return { ok: false, cancelled: true };
          result = fsGuard.writeFile(projectPath, rel, content, expectedMtimeMs, guardOpts); break;
        }
        case 'rename': {
          fsGuard.assertValidName(name);
          const e = fsGuard.resolveEntry(projectPath, rel, guardOpts);
          if (!(await confirm(`Rename "${e.name}" to "${name}"?`, e.rel, 'Rename'))) return { ok: false, cancelled: true };
          result = fsGuard.renameEntry(projectPath, rel, name, guardOpts); break;
        }
        case 'move': {
          const e = fsGuard.resolveEntry(projectPath, rel, guardOpts);
          if (!(await confirm(`Move "${e.name}" to "${destRel || '(project root)'}"?`, e.rel, 'Move'))) return { ok: false, cancelled: true };
          result = fsGuard.moveEntry(projectPath, rel, destRel || '', guardOpts); break;
        }
        case 'delete': {
          const e = fsGuard.resolveEntry(projectPath, rel, guardOpts);
          const what = e.isLink ? 'link' : e.isDir ? 'folder and everything in it' : 'file';
          if (!(await confirm(`Delete "${e.name}"?`, `This ${what} will be moved to the trash.\n${e.rel}`, 'Delete'))) return { ok: false, cancelled: true };
          result = await fsGuard.deleteEntry(projectPath, rel, { ...guardOpts, trash: (p) => shell.trashItem(p) }); break;
        }
        case 'zip': result = fsGuard.zipEntry(projectPath, rel, guardOpts); break;
        case 'unzip': result = fsGuard.unzipEntry(projectPath, rel, guardOpts); break;
        default: return { ok: false, code: 'BAD_ACTION', error: `Unknown action: ${action}` };
      }
      return { ok: true, result };
    } catch (err) { return guardErr(err); }
  });

  // Only <project>/CLAUDE.md is ever touched (fixed filename, no renderer-supplied sub-path).
  const claudeMdTarget = (projectPath) => fsGuard.resolveInProject(projectPath, 'CLAUDE.md', { ...guardOpts, mustExist: false });
  ipcMain.handle('claudemd:read', (_e, projectPath) => {
    try {
      const { abs, exists } = claudeMdTarget(projectPath);
      if (!exists) return { ok: true, exists: false, content: '', mtimeMs: 0 };
      // BOM is stripped and CRLF normalised to LF for the editor; the write handler restores both.
      const raw = fs.readFileSync(abs, 'utf8');
      const content = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      return { ok: true, exists: true, content, mtimeMs: fs.statSync(abs).mtimeMs };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  // expectedMtimeMs: mtime the editor loaded; a mismatch means the file changed on disk (e.g. by an agent).
  ipcMain.handle('claudemd:write', (_e, args) => {
    try {
      const { projectPath, content, expectedMtimeMs, force } = safeArgs(args);
      const { abs: file, exists } = claudeMdTarget(projectPath);
      if (typeof content !== 'string') throw new Error('Invalid content.');
      if (!force && exists && expectedMtimeMs != null && fs.statSync(file).mtimeMs !== expectedMtimeMs) {
        return { ok: false, conflict: true, error: 'CLAUDE.md changed on disk since it was loaded.' };
      }
      // Preserve the original BOM and dominant line ending (new files: LF, no BOM).
      let bom = false;
      let crlf = false;
      if (exists) {
        const orig = fs.readFileSync(file, 'utf8');
        bom = orig.charCodeAt(0) === 0xFEFF;
        const crlfCount = (orig.match(/\r\n/g) || []).length;
        const lfCount = (orig.match(/\n/g) || []).length - crlfCount;
        crlf = crlfCount > lfCount;
      }
      let out = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      if (crlf) out = out.replace(/\n/g, '\r\n');
      if (bom) out = '\uFEFF' + out;
      // Atomic write: temp file in the same directory, then rename over the target.
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      try {
        fs.writeFileSync(tmp, out, 'utf8');
        fs.renameSync(tmp, file);
      } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* already gone */ }
        throw err;
      }
      return { ok: true, mtimeMs: fs.statSync(file).mtimeMs };
    } catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('token:getStats', (_e, id) => tokenWatcher.getStats(id || store.get('activeSessionId')));
  ipcMain.handle('token:setBudget', (_e, id, limit) => {
    try { return { ok: true, budget: tokenWatcher.setBudget(id || store.get('activeSessionId'), limit) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('token:getHistory', (_e, id, limit) => tokenWatcher.getHistory(id || store.get('activeSessionId'), limit || 20));
  ipcMain.handle('token:reset', (_e, id) => { tokenWatcher.resetSession(id || store.get('activeSessionId')); return { ok: true }; });
  // Usage report from the permanent ledger. opts: { scope: 'chat'|'project'|'app', range: '7d'|'30d'|'90d'|'all', sessionId?, projectPath? }.
  // The chat / project are resolved here from the active session when the renderer omits them (never trusted for anything but filtering).
  ipcMain.handle('usage:report', (_e, opts) => {
    try {
      const o = opts && typeof opts === 'object' ? opts : {};
      const sessions = getSessions();
      const sessionId = o.sessionId || store.get('activeSessionId');
      const cur = sessions.find((s) => s.id === sessionId);
      const projectPath = typeof o.projectPath === 'string' && o.projectPath ? o.projectPath : (cur ? cur.projectPath : null);
      const labels = { sessions: Object.fromEntries(sessions.map((s) => [s.id, s.title || s.id.slice(0, 8)])) };
      return { ok: true, report: buildReport({ rows: usageLedger.rows(), scope: o.scope, sessionId, projectPath, range: o.range, labels }) };
    } catch (err) { return { ok: false, error: err.message }; }
  });

  // Resource monitor: sampled only while a renderer is subscribed (keyed by webContents id, so a reload cannot leak a subscriber).
  ipcMain.handle(IPC.RESOURCE_SUBSCRIBE, (e) => {
    try {
      const wc = e.sender;
      if (!subscribedSenders.has(wc.id)) {
        subscribedSenders.add(wc.id);
        wc.once('destroyed', () => { subscribedSenders.delete(wc.id); resourceMonitor.unsubscribe(wc.id); });
      }
      return resourceMonitor.subscribe(wc.id);
    } catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle(IPC.RESOURCE_UNSUBSCRIBE, (e) => {
    try { subscribedSenders.delete(e.sender.id); return resourceMonitor.unsubscribe(e.sender.id); }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle(IPC.RESOURCE_HISTORY, () => ({ ok: true, history: resourceMonitor.getHistory() }));
}

const subscribedSenders = new Set();
const resourceMonitor = createResourceMonitor({
  app,
  get manager() { return manager; },
  tokenWatcher,
  getSessionIds: () => getSessions().map((s) => s.id),
  send: (channel, payload) => send(channel, payload),
});

// Marketing email connection (Gmail OAuth). Account record lives in the per-user settings, tokens encrypted with safeStorage.
const emailService = createEmailService({
  featureGuard: () => featureGate.assert(FEATURES.GMAIL), // service-level backstop (connect/read/draft/send/agentEnv)
  getRecord: () => (store.get('settings') || {}).emailAccount || null,
  setRecord: (rec) => {
    const s = { ...(store.get('settings') || {}) };
    if (rec) s.emailAccount = rec; else delete s.emailAccount;
    store.set('settings', s);
  },
  safeStorage,
  openExternal: (url) => shell.openExternal(url),
  confirm: async (m) => {
    const isSend = m.action === 'send';
    const detail = `From: ${m.account}\nTo: ${m.to.join(', ')}${m.cc.length ? `\nCc: ${m.cc.join(', ')}` : ''}\nSubject: ${m.subject}\n\n${m.body.slice(0, 1500)}${m.body.length > 1500 ? '\n…(truncated)' : ''}`;
    const r = await dialog.showMessageBox(win, { type: isSend ? 'warning' : 'question', buttons: [isSend ? 'Send email' : 'Create draft', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, message: isSend ? 'The marketing agent wants to SEND this email' : 'The marketing agent wants to create this draft', detail });
    return r.response === 0;
  },
});
ipcMain.handle(IPC.EMAIL_STATUS, () => emailService.status());
ipcMain.handle(IPC.EMAIL_CONNECT, (_e, p) => featureGate.check(FEATURES.GMAIL) || emailService.connect(p || {}));
ipcMain.handle(IPC.EMAIL_DISCONNECT, () => emailService.disconnect());
ipcMain.handle(IPC.EMAIL_SET_READ, (_e, on) => featureGate.check(FEATURES.GMAIL) || emailService.setReadEnabled(on));

// Umami Analytics connection (seo + marketing). Record lives in the per-user settings, token encrypted with safeStorage.
const umamiService = createUmamiService({
  getRecord: () => (store.get('settings') || {}).umamiAccount || null,
  setRecord: (rec) => {
    const s = { ...(store.get('settings') || {}) };
    if (rec) s.umamiAccount = rec; else delete s.umamiAccount;
    store.set('settings', s);
  },
  safeStorage,
});
ipcMain.handle(IPC.UMAMI_STATUS, () => umamiService.status());
ipcMain.handle(IPC.UMAMI_CONNECT, (_e, p) => umamiService.connect(p || {}));
ipcMain.handle(IPC.UMAMI_DISCONNECT, () => umamiService.disconnect());

// Stock media + captions (video agent): API keys encrypted in the per-user settings, used only here behind a local bridge.
const mediaService = createMediaService({
  getRecord: () => (store.get('settings') || {}).mediaKeys || null,
  setRecord: (rec) => {
    const s = { ...(store.get('settings') || {}) };
    if (rec) s.mediaKeys = rec; else delete s.mediaKeys;
    store.set('settings', s);
  },
  safeStorage,
  fetchImpl: (url, init) => net.fetch(url, { cache: 'no-store', credentials: 'omit', ...init }), // follows the system proxy
  isProjectRoot: (realRoot) => (store.get('sessions') || []).some((s) => {
    const p = s && (s.projectPath || s.folder);
    if (!p) return false;
    try {
      const real = fs.realpathSync.native(p);
      return process.platform === 'win32' ? real.toLowerCase() === realRoot.toLowerCase() : real === realRoot;
    } catch { return false; }
  }),
});
ipcMain.handle(IPC.MEDIA_KEYS_STATUS, () => mediaService.status());
ipcMain.handle(IPC.MEDIA_KEYS_SAVE, (_e, p) => mediaService.saveKey(p || {}));
ipcMain.handle(IPC.MEDIA_KEYS_REMOVE, (_e, p) => mediaService.removeKey(p || {}));
ipcMain.handle(IPC.MEDIA_KEYS_OPEN_SITE, async (_e, p) => {
  const id = p && p.provider;
  if (!Object.prototype.hasOwnProperty.call(MEDIA_PROVIDERS, id)) return { ok: false, error: 'Unknown provider.' };
  try { await shell.openExternal(MEDIA_PROVIDERS[id].site); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
});
// Read-only: the renderer shows credit balance / lock badges but never decides plans or gates anything itself.
ipcMain.handle(IPC.LICENSE_STATUS, () => {
  const enforced = featureGate.enforced();
  if (!enforced) return { enforced: false, ok: true };
  const s = licenseClient.getStatus();
  return {
    enforced: true, ok: s.ok, state: s.state, reason: s.reason, creditsMc: s.creditsMc || 0, credits: s.credits || 0,
    expiresAt: s.expiresAt, resetAt: s.resetAt, plan: s.plan,
    locked: { goal: !featureGate.enabled(FEATURES.GOAL), gmail: !featureGate.enabled(FEATURES.GMAIL), blog: !featureGate.enabled(FEATURES.BLOG) },
  };
});

// Shared projects (Damon server): sign-in, bind a project folder to a server project, members, invites and the invite inbox.
// bind / unbind / leave switch the project's storage backend, so the renderer is told to reload the cabinet.
const notifyStorageChanged = (projectPath) => {
  if (!projectPath) return;
  send('cabinet:changed', { projectPath });
};
// Live sync: other members' cabinet changes reload the panel, a new invite notifies the invitee, lost access unbinds.
const serverSync = createServerSync({
  link: serverLink,
  bindings: storageBindings,
  onChanged: (projectPath, resource) => {
    if (resource === 'cabinet') send('cabinet:changed', { projectPath });
    else send(IPC.SERVER_MEMBERS_CHANGED, { projectPath });
  },
  onInvites: () => send(IPC.SERVER_INVITES_CHANGED, {}),
  onAccessLost: (projectPath) => { notifyStorageChanged(projectPath); send(IPC.SERVER_ACCESS_LOST, { projectPath }); },
});
// [FREE-BUILD] Live sync with the shared-project server turned off (no backend). To restore, uncomment.
// const serverSyncTimer = setInterval(() => { serverSync.tick().catch(() => {}); }, 10000);
// serverSyncTimer.unref();
// setTimeout(() => { serverSync.tick().catch(() => {}); }, 3000).unref();
// app.on('before-quit', () => { clearInterval(serverSyncTimer); serverSync.stop(); });

// [FREE-BUILD] Shared projects / invites (Damon server) turned off: every channel answers "disabled" and nothing
// touches the network. To restore, delete this stub loop and uncomment the handlers below.
for (const ch of ['SERVER_STATUS', 'SERVER_SIGN_IN', 'SERVER_SIGN_OUT', 'SERVER_MEMBERS', 'SERVER_INVITE', 'SERVER_REVOKE_INVITE',
  'SERVER_REMOVE_MEMBER', 'SERVER_INBOX', 'SERVER_ACCEPT_INVITE', 'SERVER_DECLINE_INVITE']) {
  ipcMain.handle(IPC[ch], () => ({ ok: false, code: 'DISABLED', error: 'Project sharing is turned off in this build.', invites: [] }));
}
// ipcMain.handle(IPC.SERVER_STATUS, (_e, projectPath) => serverLink.ensureAccount(typeof projectPath === 'string' ? projectPath : undefined));
// ipcMain.handle(IPC.SERVER_SIGN_IN, (_e, p) => serverLink.signIn(p || {}));
// ipcMain.handle(IPC.SERVER_SIGN_OUT, (_e, p) => serverLink.signOut(p || {}));
// ipcMain.handle(IPC.SERVER_MEMBERS, (_e, p) => serverLink.members(p || {}));
// ipcMain.handle(IPC.SERVER_INVITE, async (_e, p) => {
//   const r = await serverLink.invite(p || {});
//   if (r.ok) { serverSync.tick(); if (r.shared) notifyStorageChanged(p.projectPath); }
//   return r;
// });
// ipcMain.handle(IPC.SERVER_REVOKE_INVITE, (_e, p) => serverLink.revokeInvite(p || {}));
// ipcMain.handle(IPC.SERVER_REMOVE_MEMBER, async (_e, p) => { const r = await serverLink.removeMember(p || {}); if (r.ok && r.left) { notifyStorageChanged(p.projectPath); serverSync.tick(); } return r; });
// ipcMain.handle(IPC.SERVER_INBOX, (_e, p) => serverLink.inbox(p || {}));
// ipcMain.handle(IPC.SERVER_ACCEPT_INVITE, async (_e, p) => { const r = await serverLink.acceptInvite(p || {}); if (r.ok) { notifyStorageChanged(p.projectPath); serverSync.tick(); } return r; });
// ipcMain.handle(IPC.SERVER_DECLINE_INVITE, (_e, p) => serverLink.declineInvite(p || {}));

// Direct API-key providers (anthropic, openai-compatible, google-genai), alongside the Claude Code / Codex
// CLIs. One record per provider id in the per-user settings, key encrypted with safeStorage - same
// pattern as the Gmail token above.
const apiKeyStore = createApiKeyStore({
  getRecord: (providerId) => (store.get('settings') || {}).apiKeys?.[providerId] || null,
  setRecord: (providerId, rec) => {
    const s = { ...(store.get('settings') || {}) };
    const keys = { ...(s.apiKeys || {}) };
    if (rec) keys[providerId] = rec; else delete keys[providerId];
    s.apiKeys = keys;
    store.set('settings', s);
  },
  safeStorage,
});
ipcMain.handle(IPC.API_KEY_STATUS, (_e, providerId) => apiKeyStore.status(providerId));
ipcMain.handle(IPC.API_KEY_SET, (_e, providerId, key, extra) => { const r = apiKeyStore.setKey(providerId, key, extra || {}); providers.clearCache(); return r; });
ipcMain.handle(IPC.API_KEY_CLEAR, (_e, providerId) => { const r = apiKeyStore.clearKey(providerId); providers.clearCache(); return r; });
ipcMain.handle(IPC.API_KEY_PRESETS, () => ({ ok: true, presets: require('./providers/openai-presets').PRESETS }));

// Per-provider model enable/disable (Provider settings tab): which of the provider's own full model list
// aminDamon may pick from for this provider. Empty by default - no model enabled until the user turns one on.
const enabledModelsStore = createEnabledModelsStore({
  getRecord: (providerId) => (store.get('settings') || {}).enabledModels?.[providerId] || null,
  setRecord: (providerId, list) => {
    const s = { ...(store.get('settings') || {}) };
    s.enabledModels = { ...(s.enabledModels || {}), [providerId]: list };
    store.set('settings', s);
  },
});
ipcMain.handle(IPC.MODEL_CATALOG_GET, async (_e, providerId, opts) => {
  const cfg = apiKeyStore.getConfig(providerId);
  const r = await modelCatalog.fetchModels(providerId, cfg, opts || {});
  if (!r.ok) return r;
  return { ok: true, models: r.models, enabled: enabledModelsStore.list(providerId) };
});
ipcMain.handle(IPC.MODEL_CATALOG_SET_ENABLED, (_e, providerId, modelId, enabled) => {
  return { ok: true, enabled: enabledModelsStore.setEnabled(providerId, modelId, !!enabled) };
});
// Back-compat aliases for the earlier single-provider channels, left wired in case other code still calls them.
ipcMain.handle(IPC.ANTHROPIC_KEY_STATUS, () => apiKeyStore.status('anthropic'));
ipcMain.handle(IPC.ANTHROPIC_KEY_SET, (_e, key) => { const r = apiKeyStore.setKey('anthropic', key); providers.clearCache(); return r; });
ipcMain.handle(IPC.ANTHROPIC_KEY_CLEAR, () => { const r = apiKeyStore.clearKey('anthropic'); providers.clearCache(); return r; });

// Internal scraping service path for agents (blog runs `python "$DAMON_SCRAPER_PY" --url ...` via Bash).
// Forward slashes: works unquoted-safe in Git Bash, PowerShell and cmd, and in Python.
process.env.DAMON_SCRAPER_PY = require('./scraper').scraperScriptPath().split('\\').join('/');

// Remotion video kit template (backend/video-kit): packaged -> resources/backend/video-kit, dev -> repo backend/video-kit.
// The video agent copies it to marketing/videos/_kit on first use (see prompts.js PART B, step B0).
{
  const _fs = require('fs'), _path = require('path');
  const packagedKit = process.resourcesPath ? _path.join(process.resourcesPath, 'backend', 'video-kit') : null;
  const kitDir = packagedKit && _fs.existsSync(packagedKit) ? packagedKit : _path.join(__dirname, '..', '..', 'backend', 'video-kit');
  process.env.DAMON_VIDEO_KIT = kitDir.split('\\').join('/');
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return; // a second instance is quitting
  if (licenseEnforcedNow()) licenseClient.start();
  // Lets a main-slot agent --resume its own Claude Code CLI conversation after this app restarts, instead of
  // starting with an empty context while the chat sidebar still shows the old messages. Keyed per (chat, agent).
  const resumeKey = (sessionId, agent) => `${sessionId}::${agent}`;
  const getResumeId = (sessionId, agent) => (store.get('agentResumeIds') || {})[resumeKey(sessionId, agent)] || null;
  const persistResumeId = (sessionId, agent, claudeSessionId) => {
    store.set('agentResumeIds', { ...(store.get('agentResumeIds') || {}), [resumeKey(sessionId, agent)]: claudeSessionId });
  };
  const forgetResumeId = (sessionId, agent) => {
    const m = { ...(store.get('agentResumeIds') || {}) };
    delete m[resumeKey(sessionId, agent)];
    store.set('agentResumeIds', m);
  };
  manager = new AgentManager({ claudeBin: rootStore.get('settings.claudeBin'), codexBin: rootStore.get('settings.codexBin'), getProvider: runProviderId, getApiKeyConfig: (providerId) => apiKeyStore.getConfig(providerId), getEnabledModels: (providerId) => enabledModelsStore.list(providerId), autoCompressTokens: rootStore.get('settings.autoCompressTokens'), getResumeId, persistResumeId, forgetResumeId });
  manager.attachmentsRoot = path.join(app.getPath('userData'), 'attachments');
  setInterval(() => manager.reapIdle(), 60 * 1000).unref?.();
  manager.emailMcpFile = () => {
    if (!featureGate.enabled(FEATURES.GMAIL)) return null; // no damon_email MCP config without the "gmail" feature
    try {
      const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'backend', 'email', 'damon-email-mcp.js') : null;
      const script = (packaged && fs.existsSync(packaged)) ? packaged : path.join(__dirname, '..', '..', 'backend', 'email', 'damon-email-mcp.js');
      const f = path.join(require('os').tmpdir(), 'damonix-email-mcp.json');
      // No secret on disk: the token is expanded from the marketing process env (no Bash there to read it).
      fs.writeFileSync(f, JSON.stringify({ mcpServers: { damon_email: { command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1', DAMON_EMAIL_URL: '${DAMON_EMAIL_URL}', DAMON_EMAIL_TOKEN: '${DAMON_EMAIL_TOKEN}' } } } }));
      return f;
    } catch { return null; }
  };
  manager.umamiMcpFile = () => {
    try {
      const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'backend', 'umami', 'damon-umami-mcp.js') : null;
      const script = (packaged && fs.existsSync(packaged)) ? packaged : path.join(__dirname, '..', '..', 'backend', 'umami', 'damon-umami-mcp.js');
      if (!umamiService.isConnected()) return null; // skip silently: the agent still works, just without analytics tools
      const f = path.join(require('os').tmpdir(), 'damonix-umami-mcp.json');
      // No secret on disk: the token is expanded from the agent's own process env.
      fs.writeFileSync(f, JSON.stringify({ mcpServers: { damon_umami: { command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1', DAMON_UMAMI_URL: '${DAMON_UMAMI_URL}', DAMON_UMAMI_TOKEN: '${DAMON_UMAMI_TOKEN}', DAMON_UMAMI_WEBSITE_ID: '${DAMON_UMAMI_WEBSITE_ID}' } } } }));
      return f;
    } catch { return null; }
  };
  // damon_media (video agent): one config per project folder, because the server is told which project it writes into.
  manager.mediaMcpFile = (projectPath) => {
    try {
      if (!projectPath || !mediaService.hasKeys()) return null; // no key saved: the agent works without stock/STT tools
      const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'backend', 'stock', 'damon-media-mcp.js') : null;
      const script = (packaged && fs.existsSync(packaged)) ? packaged : path.join(__dirname, '..', '..', 'backend', 'stock', 'damon-media-mcp.js');
      const hash = require('crypto').createHash('sha1').update(projectPath).digest('hex').slice(0, 12);
      const f = path.join(require('os').tmpdir(), `damonix-media-mcp-${hash}.json`);
      // No secret on disk: the bridge address and token are expanded from the video process env.
      fs.writeFileSync(f, JSON.stringify({ mcpServers: { damon_media: { command: process.execPath, args: [script, '--root', projectPath], env: { ELECTRON_RUN_AS_NODE: '1', DAMON_MEDIA_URL: '${DAMON_MEDIA_URL}', DAMON_MEDIA_TOKEN: '${DAMON_MEDIA_TOKEN}' } } } }));
      return f;
    } catch { return null; }
  };
  // User-approved MCP servers (install-store.js) that this agent may use, as one --mcp-config file; null when none.
  manager.installedMcpFile = (agentId, sessionId) => {
    try {
      // A founder employee's MCP grants are keyed per project (two projects may both have an employee "dev").
      const { key, projectPath } = mcpGrantKey(sessionId, agentId);
      // Connectors (ElevenLabs, invideo) granted by aminDamon: the user's own registration, so their login is reused.
      const granted = projectPath ? (founders.employee(projectPath, agentId)?.mcp || []) : [];
      const servers = { ...founderConnectors.serversFor(require('os').homedir(), granted), ...installStore.mcpServersFor(key) };
      if (!Object.keys(servers).length) return null;
      const f = path.join(require('os').tmpdir(), `damonix-installed-mcp-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
      fs.writeFileSync(f, JSON.stringify({ mcpServers: servers }));
      return f;
    } catch { return null; }
  };
  // Values of the keys the user stored for those servers: only into this agent's process env (never a file).
  manager.installedMcpEnv = (agentId, sessionId) => installStore.mcpEnvFor(mcpGrantKey(sessionId, agentId).key, (n) => mcpSecrets.get(n));
  // Approved remote servers are registered at user scope; keep them out of every other agent's user-server config.
  manager.privateMcpNames = () => installStore.list(accountSkillKey()).installed.filter((r) => r.kind === 'mcp' && r.result?.remote).map((r) => r.name);
  // The employee's own skills (agent-skills.js): a short name/description/path note, prepended by AgentManager._withSkills.
  manager.agentSkillsNote = (agentId, profile, projectPath, sessionId) => (sessionId && isFounderEmployee(sessionId, agentId)
    ? agentSkills.noteFor(founderSkillsRoot(projectPath), agentId, profile) // founder employees: this project's skills only
    : agentSkills.noteFor(agentSkillsDir(), agentId, profile, { accountRoot: installCtx().accountSkillsRoot, projectPath }));
  // Founder mode: aminDamon's prompt/profile switch per project, and employees get their long-term memory of the project.
  manager.isFounderProject = (projectPath) => !!founders?.isEnabled(projectPath);
  manager.agentMemoryNote = (sessionId, agentId) => {
    if (!isFounderEmployee(sessionId, agentId)) return '';
    const projectPath = manager.sessions.get(sessionId)?.projectPath;
    return projectPath ? founders.employeeMemoryNote(projectPath, agentId) : '';
  };
  founderRuntime = createFounderRuntime({
    founders: () => founders,
    manager,
    agentCatalog,
    agentSkills,
    skillsRoot: founderSkillsRoot,
    installSkill: async ({ projectPath, employee, skill }) => {
      const entry = agentCatalog.anySkill(skill);
      if (!entry) return { ok: false, message: 'not in the catalog' };
      const res = await agentSkills.installCatalogSkill({ store: installStore, installer, ctx: { ...installCtx(), agentSkillsDir: founderSkillsRoot(projectPath), download: skillDownload }, agentId: employee, skill: entry });
      send('install:changed', {});
      return res;
    },
    providerTools: (providerId) => require('./goal-store').teamCapabilities(providerId || activeProviderId()).tools,
    providerModels: (providerId) => {
      const id = providerId || activeProviderId();
      const { AUTO_PICK } = require('../shared/constants');
      const policy = AUTO_PICK[id] || AUTO_PICK.claude;
      const enabled = id !== 'claude' && id !== 'codex' ? enabledModelsStore.list(id) : [];
      const models = id === 'codex' ? codexCatalog().map((row) => row.id) : enabled && enabled.length ? enabled : [...(policy.models || []), ...(policy.heavy || [])];
      return { models, efforts: (EFFORT_LEVELS[id] || EFFORT_LEVELS.claude).map((x) => x.id) };
    },
    oneShotModel: () => (activeProviderId() === 'claude' ? 'claude-sonnet-5' : null),
    trash: (p) => shell.trashItem(p),
    gate: () => {
      if (!licenseEnforcedNow()) return;
      const g = checkLicenseGate(licenseClient.canStartTask());
      if (!g.ok) throw Object.assign(new Error(g.error), { code: g.code });
    },
  });
  manager.agentEnv = (agentName) => {
    if (agentName === 'marketing') return { ...emailService.agentEnv(), ...umamiService.agentEnv() };
    if (agentName === 'seo') return umamiService.agentEnv();
    // invideo: DAMON_INVIDEO_BIN + .bin on PATH once installed from Settings (prompt A2); media: bridge URL + token
    if (agentName === 'video') return { ...invideoInstaller.agentEnv(), ...mediaService.agentEnv() };
    return {};
  };
  emailService.startBridge().catch((err) => console.error('[email] bridge failed:', err.message));
  mediaService.startBridge().catch((err) => console.error('[media] bridge failed:', err.message));
  manager.on('status', (data) => send('agent:status', data));
  manager.on('fileChange', (data) => send(IPC.FILE_CHANGE, data));
  manager.on('commandRun', (data) => send(IPC.COMMAND_RUN, data));
  // Automatic context compression (threshold in agent-manager.js): keep the stored context estimates current.
  manager.on('autoCompress', (data) => {
    try { if (data.status === 'compressed' && manager.hasSession(data.sessionId)) saveUsage(data.sessionId); } catch (err) { console.error('[auto-compress] save failed:', err.message); }
  });
  // One JSON line per model/effort switch of a running agent, to compare how often it happens over time.
  manager.on('specSwap', (data) => {
    fs.appendFile(path.join(app.getPath('userData'), 'model-swaps.jsonl'), `${JSON.stringify(data)}\n`, (err) => { if (err) console.error('[spec-swap] log failed:', err.message); });
  });
  manager.on('usage', (data) => {
    const task = data.taskId && tasks.get(data.taskId);
    if (data.taskId && (!task || task.owner !== store.accountStore() || (task.goalTask && !task.goalTask.current()))) return;
    try {
      const warning = tokenWatcher.recordRealUsage(data.sessionId, data.agent, data);
      if (warning) send('token:warning', warning);
    } catch (err) { console.error('[usage] record failed:', err.message); }
    try { usageLedger.record(data); } catch (err) { console.error('[usage-ledger] record failed:', err.message); }
    // Autopilot: mission chats count against the mission's weekly token budget; a run past its cap is stopped.
    try { autopilotMain.onUsage(data); } catch (err) { console.error('[autopilot] usage record failed:', err.message); }
    // Founder mode: turns per hand-off of an employee feed its "slowing down" health flag (founder-store recordTurns).
    // Codex reports one turn per run, which says nothing about the work, so it is skipped.
    try {
      if (founders && data.provider !== 'codex' && data.sessionId && isFounderEmployee(data.sessionId, data.agent)) {
        const projectPath = manager.sessions.get(data.sessionId)?.projectPath;
        if (projectPath) founders.recordTurns(projectPath, data.agent, data.turns);
      }
    } catch (err) { console.error('[founder] turns record failed:', err.message); }
    // License credits: separate accumulator (Codex is metered here by tokens, unlike goal.spentUsd / the Usage table).
    try { creditMeter.record(data); } catch (err) { console.error('[credits] record failed:', err.message); }
    if (!task || task.owner !== store.accountStore()) return;
    const { control, goalTask } = task;
    const turnCost = Number(data.costUsd) || 0;
    const estimated = Number(data.estimatedCostUsd) || 0;
    const unknown = data.unknownTurns ?? (data.costKnown === false && data.costKind !== 'estimated' ? 1 : 0);
    if (goalTask) {
      control.goalUsage.actualUsd += data.costKind === 'estimated' ? 0 : turnCost;
      control.goalUsage.estimatedUsd += estimated;
      control.goalUsage.unknownTurns += unknown;
    }
    const countedCost = turnCost + (goalTask || providers.API_KEY_PROVIDER_IDS.includes(data.provider) ? estimated : 0);
    control.costUsd = (control.costUsd || 0) + countedCost;
    control.spentUsd += control.licenseCapped ? Math.max(countedCost, mcToUsd(creditMeter.creditsFor(data))) : countedCost;
    const unknownPaid = goalTask && providers.API_KEY_PROVIDER_IDS.includes(data.provider) && unknown > 0;
    if (unknownPaid) control.budgetNeedsIncrease = true;
    if (unknownPaid || (control.budgetUsd != null && control.spentUsd >= control.budgetUsd)) {
      if (goalTask) stopTask(data.sessionId, data.taskId, 'budget');
      else if (!control.cancelFlag) {
        stopTask(data.sessionId, data.taskId, 'budget');
        send('budget:exceeded', { sessionId: data.sessionId, taskId: data.taskId, spentUsd: control.spentUsd, budgetUsd: control.budgetUsd });
      }
    }
  });
  // The gateway object must exist before registerIpc() so the allowlisted handlers get recorded; it listens after.
  if (process.env.DAMON_MOBILE !== '0') {
    mobileGateway = buildMobileGateway(mobileBind());
  }
  registerIpc();
  if (mobileGateway) void mobileGateway.start().then((ok) => { if (ok) console.log(`[mobile-gateway] listening on ${mobileBind().host}:${mobileGateway.port()}`); });
  createWindow();
  scheduler.start();
  if (founders) founders.interruptAutoRuns();
  autoTaskRunner.start();
  autopilotMain.store().interruptRuns();
  autopilotMain.runner.start();
  usageCalibrator.start();
  // [FREE-BUILD] Auto-update turned off (its feed is a self-hosted server). To restore, uncomment.
  // updateCtl = setupAutoUpdate({ app, getWindow: () => win, send: (st) => { updateStatus = st; send(IPC.UPDATE_STATUS, st); } });
  void setupAutoUpdate;
});

app.on('before-quit', () => { if (mobileGateway) mobileGateway.stop(); emailService.stop(); mediaService.stop(); resourceMonitor.stop(); scheduler.stop(); autoTaskRunner.stop(); autopilotMain.runner.stop(); usageCalibrator.stop(); tokenWatcher.flush(); usageLedger.flush(); if (manager) manager.stopAll(); });
app.on('will-quit', flushStores); // after every before-quit handler has made its last changes
app.on('window-all-closed', () => app.quit());
