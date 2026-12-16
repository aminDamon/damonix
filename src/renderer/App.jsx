import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { AnimatePresence } from 'framer-motion';
import { MessageSquare, LayoutGrid } from 'lucide-react';
import { useIsMobile, MOBILE_QUERY } from './lib/useIsMobile.js';
import ConnectionBanner from './components/ConnectionBanner.jsx';
import SessionSidebar, { groupByProject, chatLabel } from './components/SessionSidebar.jsx';
import CompanyFloor2D from './components/CompanyFloor2D.jsx';
import { useGoal, isGoalActive } from './components/GoalControls.jsx';
import { setDynamicAgents, setFounderAgents } from './lib/agents.js';
import FounderFloor from './components/FounderFloor.jsx';
import { useFounder } from './lib/useFounder.js';
import AutopilotFloor from './components/AutopilotFloor.jsx';
import { useAutopilot } from './lib/useAutopilot.js';
import { createAutopilotStub, wrapFounderStub } from './lib/autopilotStub.js';
import { founder3dAgents, departmentLabels } from './lib/founderAvatars.js';
import BlogFormatModal from './components/BlogFormatModal.jsx';
import { createAgentCardStub } from './lib/agentCardStub.js';
import AgentProfileModal from './components/AgentProfileModal.jsx';
import EmailConnectModal from './components/EmailConnectModal.jsx';
import InvideoInstallModal from './components/InvideoInstallModal.jsx';
import UmamiConnectModal from './components/UmamiConnectModal.jsx';
// The 3D floor (three.js) is loaded only when the 3D view is actually shown.
const CompanyFloor = React.lazy(() => import('./components/CompanyFloor.jsx'));
import ChatSidebar from './components/ChatSidebar.jsx';
import SessionModal from './components/SessionModal.jsx';
// [FREE-BUILD] Project sharing (invites) turned off. To restore, uncomment these imports, the invite effect and the two modals at the end.
// import InviteModal from './components/InviteModal.jsx';
// import InvitesInbox from './components/InvitesInbox.jsx';
const SHARING_ENABLED = false; // [FREE-BUILD]
import ConfirmationModal from './components/ConfirmationModal.jsx';
import Notice from './components/Notice.jsx';
import WhyPanel from './components/WhyPanel.jsx';
import WhyIndicator from './components/WhyIndicator.jsx';
import TokenWarning from './components/TokenWarning.jsx';
import SettingsPanel from './components/SettingsPanel.jsx';
import useProvider from './lib/useProvider.js';
import useModels from './lib/useModels.js';
import SeoPanel from './components/SeoPanel.jsx';
import ClaudeMdEditor from './components/ClaudeMdEditor.jsx';
import FileManager from './components/FileManager.jsx';
import IdeaPanel from './components/IdeaPanel.jsx';
import CabinetPanel from './components/CabinetPanel.jsx';
import CabinetProposalModal from './components/CabinetProposalModal.jsx';
import RulesPanel from './components/RulesPanel.jsx';
import RulesProposalModal from './components/RulesProposalModal.jsx';
import InstallProposalModal from './components/InstallProposalModal.jsx';
import { createCabinetStub } from './lib/cabinetStub.js';
import { createResourceStub } from './lib/resourceStub.js';
import ResourcePanel from './components/ResourcePanel.jsx';
import ToolsBanner from './components/ToolsBanner.jsx';
import UpdateBanner from './components/UpdateBanner.jsx';
import { createRulesStub } from './lib/rulesStub.js';
import { createFounderStub } from './lib/founderStub.js';
import { createMobileBridge, getMobileToken } from './lib/mobileBridge.js';
import { useLicense, OutOfCreditsBanner } from './components/LicenseControls.jsx';

// Stub so the UI still renders in a plain browser (no Electron preload). In a phone browser a paired token turns the
// gateway-backed subset on top of it (mobileBridge); in Electron window.damon (the real preload) is used unchanged.
const demoApi = {
  chatLog: { load: async () => ({ ok: true, messages: [] }), save: async () => ({ ok: true }) },
  listSessions: async () => ({ sessions: [], activeSessionId: null }),
  createSession: async (p, opts) => ({ ok: true, session: { id: opts?.newChat ? `${p}#${Date.now()}` : p, projectPath: p, title: opts?.newChat ? `Chat ${Date.now() % 100}` : 'Chat 1', createdAt: Date.now(), contextUsage: {} } }),
  renameSession: async (_id, title) => ({ ok: true, title }),
  pinSession: async (_id, pinned) => ({ ok: true, pinned }),
  setSessionPower: async (_id, power) => ({ ok: true, power }),
  onSessionUpdated: () => () => {},
  deleteSession: async () => ({ ok: true }),
  selectSession: async () => {},
  pickFolder: async () => 'C:\\demo\\project',
  sendPrompt: async () => ({ ok: true, response: 'Demo mode.', trail: ['aminDamon'] }),
  confirmationResponse: async () => {},
  clearContext: async () => ({ ok: true }),
  compressContext: async () => ({ ok: true, results: [{ agent: 'aminDamon', status: 'compressed', before: 24000, after: 2500 }], contextUsage: {} }),
  onProgress: () => () => {},
  onAgentStatus: () => () => {},
  onFileChange: () => () => {},
  onCommandRun: () => () => {},
  cancelCommand: async () => ({ ok: false }),
  limits: { maxConcurrentTasks: 2, maxTotalTasks: 6 },
  task: { onStarted: () => () => {}, onFinished: () => () => {}, onDialogsClosed: () => () => {}, inject: async () => ({}), pauseAgent: async () => ({}), resumeAgent: async () => ({}), cancelAgent: async () => ({}), onAgentPaused: () => () => {}, onAgentResumed: () => () => {}, pause: async () => ({}), resume: async () => ({}), cancel: async () => ({}), onPaused: () => () => {}, onResumed: () => () => {}, onCancelled: () => () => {}, onBudgetExceeded: () => () => {} },
  onConfirmationRequired: () => () => {},
  onDialogResolved: () => () => {},
  onWhyQuestion: () => () => {},
  sendWhyAnswer: async () => {},
  getVersion: async () => '1.0.0',
  checkTools: async () => [],
  clearAllSessions: async () => ({ ok: true }),
  token: { onWarning: () => () => {}, setBudget: async () => ({ ok: true }), getStats: async () => ({}) },
  idea: { onProposals: () => () => {}, select: async () => ({ ok: true }) },
  cabinet: createCabinetStub(),
  resource: createResourceStub(),
  rules: createRulesStub(),
  agentCard: createAgentCardStub(),
  founder: wrapFounderStub(createFounderStub()),
  autopilot: createAutopilotStub(),
  install: { list: async () => ({ ok: true, pending: [], installed: [], history: [], allowlist: [] }), answer: async () => ({ ok: false }), allowlist: async () => ({ ok: false, error: 'Not available in the browser preview.' }), onProposals: () => () => {}, onChanged: () => () => {} },
  fs: {
    mutate: async () => ({ ok: false, error: 'Not available in the browser preview.' }),
    files: async () => ({ ok: true, truncated: false, files: ['README.md', 'package.json', 'src/index.js'] }),
    list: async (_p, rel) => (!rel
      ? { ok: true, rel: '', total: 3, truncated: false, entries: [{ name: 'src', type: 'dir' }, { name: 'README.md', type: 'file', size: 42 }, { name: 'package.json', type: 'file', size: 60 }] }
      : rel === 'src'
      ? { ok: true, rel, total: 1, truncated: false, entries: [{ name: 'index.js', type: 'file', size: 30 }] }
      : { ok: true, rel, total: 0, truncated: false, entries: [] }),
    read: async (_p, rel) => {
      const content = /\.md$/i.test(rel) ? '# Demo project\n\nDemo mode: sample content.\n' : `// Demo mode: sample content for ${rel}\n`;
      return { ok: true, rel, size: content.length, binary: false, truncated: false, content };
    },
    readBinary: async (_p, rel) => {
      const ext = String(rel || '').split('.').pop().toLowerCase();
      const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
      if (!MIME[ext]) return { ok: false, code: 'BAD_TYPE', error: 'File type is not supported.' };
      // 1x1 transparent PNG / tiny SVG as demo content
      const base64 = ext === 'svg' ? btoa('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#3b82f6"/></svg>')
        : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      return { ok: true, rel, size: base64.length, mtimeMs: Date.now(), mime: MIME[ext], ext, base64 };
    },
  },
  claudeMd: { read: async () => ({ ok: true, exists: false, content: '', mtimeMs: 0 }), write: async () => ({ ok: false, error: 'Demo mode.' }) },
  seo: {
    getChecklist: async () => [], updateItem: async () => null, getServerConfig: async () => null,
    saveServerConfig: async ({ config }) => config, getStats: async () => ({ total: 0, done: 0, warning: 0, error: 0, pending: 0, manual: 0 }),
    runItem: async () => ({ ok: false, error: 'Demo mode.' }), onItemUpdated: () => () => {},
  },
};
const api = window.damon || (getMobileToken() ? createMobileBridge(demoApi) : demoApi);

const EMPTY = [];
const EMPTY_OBJ = {};
const maxUsage =(u) => Math.max(0, ...Object.values(u || {}));
const MAX_CONCURRENT_TASKS = api.limits?.maxConcurrentTasks || 2; // exposed by preload from src/shared/constants.js
const MAX_TOTAL_TASKS = api.limits?.maxTotalTasks || 4; // across all chats
const newTaskId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `t-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const newTask = (id, sessionId, prompt) => ({ id, sessionId, prompt: String(prompt).slice(0, 80), startedAt: Date.now(), statuses: {}, statusText: 'aminDamon is routing...', paused: false, cancelling: false, pausedAgents: {}, stepsDone: 0 });
const RANK = { error: 3, working: 2, thinking: 1 };

/** How one progress event changes a task's per-agent statuses. */
function reduceProgress(t, ev) {
  const patch = { statusText: ev.message || '' };
  switch (ev.type) {
    case 'routing': patch.statuses = { [ev.agent]: 'thinking' }; break;
    case 'working': patch.statuses = { ...t.statuses, aminDamon: 'thinking', [ev.agent]: 'working' }; break;
    case 'waiting_user': patch.statuses = { ...t.statuses, aminDamon: 'thinking', [ev.agent]: 'thinking' }; break;
    case 'agent_done': { const next = { ...t.statuses }; delete next[ev.agent]; patch.statuses = next; break; } // one agent of a parallel batch finished
    case 'confirmation_needed': patch.statuses = { aminDamon: 'thinking' }; break;
    case 'error': patch.statuses = { [ev.agent]: 'error' }; break;
    default: patch.statuses = {}; // complete
  }
  return patch;
}

export default function App() {
  const [sessions, setSessions] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [conn, setConn] = useState(() => (api.connection ? api.connection.status() : 'online')); // phone: link to the computer
  const [missingTools, setMissingTools] = useState([]);
  const [toolsDismissed, setToolsDismissed] = useState(false);
  // Auto-update state pushed by the main process (update:status). Only downloading/downloaded are shown (UpdateBanner).
  const [updateStatus, setUpdateStatus] = useState(null);
  useEffect(() => {
    api.update?.status?.().then((st) => st && setUpdateStatus(st)).catch(() => {});
    const off = api.update?.onStatus?.((st) => setUpdateStatus(st));
    return () => { if (typeof off === 'function') off(); };
  }, []);
  const recheckTools = useCallback(async () => {
    try { const m = await api.checkTools?.(); setMissingTools(Array.isArray(m) ? m : []); if (m && m.length) setToolsDismissed(false); } catch { /* check is best effort */ }
  }, []);
  useEffect(() => { recheckTools(); }, [recheckTools]);
  const [modalOpen, setModalOpen] = useState(false);
  // Running tasks of every session: taskId -> { id, sessionId, prompt, startedAt, statuses, statusText, paused, cancelling, pausedAgents, stepsDone }
  const [tasks, setTasks] = useState({});
  const [focusTaskId, setFocusTaskId] = useState(null); // the task whose employees the team panel shows
  const [chats, setChats] = useState({}); // sessionId -> [{ id, role, text, trail?, error? }]
  const [projectsOpen, setProjectsOpen] = useState(false);
  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useState('chat'); // mobile shell shows ONE of: 'chat' | 'main' (floor + panels)
  const [invitePath, setInvitePath] = useState(null); // project folder whose invite dialog is open
  const [inboxOpen, setInboxOpen] = useState(false);
  const [invites, setInvites] = useState([]); // pending invitations addressed to this user
  // Modal requests wait in FIFO queues (tasks of different sessions can ask at the same time); the head is shown.
  const [confirmQueue, setConfirmQueue] = useState([]);
  const [whyQueue, setWhyQueue] = useState([]);
  const [ideaQueue, setIdeaQueue] = useState([]);
  const [cabinetQueue, setCabinetQueue] = useState([]);
  const [rulesQueue, setRulesQueue] = useState([]);
  const [installQueue, setInstallQueue] = useState([]);
  const [notice, setNotice] = useState(null);
  const [tokenWarnings, setTokenWarnings] = useState([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [blogFormatOpen, setBlogFormatOpen] = useState(false);
  const [profileAgent, setProfileAgent] = useState(null); // employee card (desk click): agent id or null
  const closeProfile = useCallback(() => setProfileAgent(null), []);
  const [emailOpen, setEmailOpen] = useState(false);
  const [umamiOpen, setUmamiOpen] = useState(false);
  const [invideoOpen, setInvideoOpen] = useState(false);
  const provider = useProvider(api);
  const models = useModels(api, activeId, provider.state?.active);
  const showShiShi = import.meta.env.DEV;
  const [floorMode, setFloorMode] = useState(() => {
    // No saved choice: a phone gets the light 2D floor (the 3D one pulls ~1.2 MB of three.js and a WebGL scene).
    const phone = typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(MOBILE_QUERY).matches;
    try {
      const saved = localStorage.getItem('damon.floorMode');
      return saved === '2d' || saved === '3d' ? saved : (phone ? '2d' : '3d');
    } catch { return phone ? '2d' : '3d'; }
  });
  const changeFloorMode = (m) => {
    setFloorMode(m);
    try { localStorage.setItem('damon.floorMode', m); } catch { /* ignore */ }
  };
  const [disabledAgents, setDisabledAgents] = useState([]); // employees switched off app-wide (right-click on the floor)
  useEffect(() => {
    if (api.getSettings) api.getSettings().then((s) => setDisabledAgents(s?.disabledAgents || [])).catch(() => {});
  }, []);
  const toggleAgentDisabled = async (agentId, disabled) => {
    if (api.setAgentDisabled) {
      const r = await api.setAgentDisabled(agentId, disabled);
      if (r?.ok) setDisabledAgents(r.disabledAgents);
    } else {
      setDisabledAgents((d) => (disabled ? [...new Set([...d, agentId])] : d.filter((a) => a !== agentId)));
    }
  };
  const [seoOpen, setSeoOpen] = useState(false);
  const [mdOpen, setMdOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [openFile, setOpenFile] = useState(null); // project-relative file preselected in the Files view
  const [fileChanges, setFileChanges] = useState({}); // `${sessionId}::${taskId}::${path}` -> live change record
  const [commandRuns, setCommandRuns] = useState({}); // `${sessionId}::${taskId}::${id}` -> live command record
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rules, setRules] = useState({ global: [], project: [] }); // company-wide + active project's rule files
  // [FREE-BUILD] Subscription / credits UI turned off: no license status, no credit badge, no "Upgrade" button.
  // To restore: const license = useLicense(); and uncomment the OutOfCreditsBanner below.
  const license = null; void useLicense;
  const onLicenseUpgrade = () => {}; // placeholder — no real upgrade flow yet
  const [statusMessages, setStatusMessages] = useState({});
  const [routeReasons, setRouteReasons] = useState({}); // agentId -> why aminDamon routed to it
  const [queues, setQueues] = useState({}); // sessionId -> prompts waiting for a free task slot
  const queuesRef = useRef({});
  queuesRef.current = queues;
  const tasksRef = useRef({});
  tasksRef.current = tasks;
  const activeIdRef = useRef(null);
  activeIdRef.current = activeId;
  const [cabinet, setCabinet] = useState(null);
  const [cabinetOpenPath, setCabinetOpenPath] = useState(null);
  const cabinetRequest = useRef(0);
  // Several chats run at the same time: a chat's modal is shown only while that chat is open; the rest wait in the
  // queue (the sidebar marks the chat as "waiting for you").
  const headFor = (q) => q.find((x) => !x.sessionId || x.sessionId === activeId) || null;
  const confirmReq = headFor(confirmQueue);
  const whyQuestion = headFor(whyQueue);
  const whyPending = whyQueue.some((x) => !x.sessionId || x.sessionId === activeId);
  const ideaProposals = headFor(ideaQueue);
  const cabinetProposal = headFor(cabinetQueue);
  const rulesProposal = headFor(rulesQueue);
  const installProposal = headFor(installQueue.filter((item) => !item.summary));
  const dropItem = (setter, item) => setter((q) => q.filter((x) => x !== item));
  const waiting = {};
  for (const q of [confirmQueue, whyQueue, ideaQueue, cabinetQueue, rulesQueue, installQueue]) for (const x of q) if (x.sessionId && !x.summary) waiting[x.sessionId] = (waiting[x.sessionId] || 0) + 1;
  const messages = chats[activeId] || EMPTY;

  // Persist chat messages: load a chat's saved log the first time it is opened, then save changes (debounced).
  const chatLoaded = useRef(new Set());
  const chatSaved = useRef({});
  useEffect(() => {
    const sid = activeId;
    if (!sid || chatLoaded.current.has(sid)) return undefined;
    let dead = false;
    let retry = null;
    let tries = 0;
    // A failed load (phone offline for a moment) must not count as "loaded with no messages": the next save would then
    // overwrite the saved history with the few messages this screen has. Keep trying instead; nothing is saved until it loads.
    const load = () => api.chatLog.load(sid).then((r) => {
      if (dead) return;
      if (!r?.ok || !Array.isArray(r.messages)) throw new Error('chat history unavailable');
      const saved = r.messages;
      chatLoaded.current.add(sid);
      chatSaved.current[sid] = null;
      setChats((p) => ({ ...p, [sid]: [...new Map([...saved, ...(p[sid] || [])].map((m) => [m.id, m])).values()] }));
    }).catch(() => { if (!dead && ++tries < 30) retry = setTimeout(load, 3000); });
    load();
    return () => { dead = true; clearTimeout(retry); };
  }, [activeId, conn]);
  useEffect(() => {
    const t = setTimeout(() => {
      for (const sid of Object.keys(chats)) {
        if (!chatLoaded.current.has(sid) || chatSaved.current[sid] === chats[sid]) continue;
        chatSaved.current[sid] = chats[sid];
        api.chatLog.save(sid, chats[sid]).catch(() => {});
      }
    }, 400);
    return () => clearTimeout(t);
  }, [chats]);
  const pushMessage = (sid, msg) => { const id = `${Date.now()}-${Math.random()}`; setChats((p) => ({ ...p, [sid]: [...(p[sid] || []), { id, at: Date.now(), ...msg }] })); return id; };
  const removeMessageById = (sid, id) => setChats((p) => ({ ...p, [sid]: (p[sid] || []).filter((m) => m.id !== id) }));
  const activeRef = useRef(null);
  activeRef.current = activeId;
  const projectPathRef = useRef(null);
  const active = sessions.find((s) => s.id === activeId) || null;
  const activeProjectPath = active?.projectPath || null;
  projectPathRef.current = activeProjectPath;
  const reloadCabinet = useCallback(async () => {
    const projectPath = projectPathRef.current;
    const request = ++cabinetRequest.current;
    if (!projectPath) { setCabinet(null); return; }
    try {
      const docs = (await api.cabinet.list(projectPath)) || [];
      if (request === cabinetRequest.current && projectPath === projectPathRef.current) {
        setCabinet({ projectPath, docs });
      }
    } catch { /* Keep the last available cabinet for this project. */ }
  }, []);
  const updateCabinetDocs = (projectPath, docs) => {
    if (projectPath !== projectPathRef.current) return;
    cabinetRequest.current++;
    setCabinet({ projectPath, docs });
  };

  const reloadRules = useCallback(async () => {
    try {
      const r = await api.rules.list(projectPathRef.current);
      if (r && Array.isArray(r.global) && Array.isArray(r.project)) setRules(r); // an error object ({ ok:false }) keeps the old list
    } catch { /* keep the old list */ }
  }, []);

  const patchTask = useCallback((id, fn) => setTasks((prev) => (
    prev[id] ? { ...prev, [id]: { ...prev[id], ...(typeof fn === 'function' ? fn(prev[id]) : fn) } } : prev
  )), []);
  // Events carry a taskId; one without it (legacy) belongs to the session's first task.
  const tidOf = (ev) => ev.taskId || Object.values(tasksRef.current).find((t) => t.sessionId === ev.sessionId)?.id;
  const dropModals = useCallback((taskId) => {
    const keep = (q) => (q.some((x) => x.taskId === taskId) ? q.filter((x) => x.taskId !== taskId) : q);
    setConfirmQueue(keep); setWhyQueue(keep); setIdeaQueue(keep); setCabinetQueue(keep); setRulesQueue(keep);
    setInstallQueue((q) => q.filter((x) => x.summary || x.taskId !== taskId));
  }, []);
  const endTask = useCallback((taskId) => {
    setTasks((prev) => { if (!prev[taskId]) return prev; const n = { ...prev }; delete n[taskId]; return n; });
    dropModals(taskId);
  }, [dropModals]);

  const activeTasks = Object.values(tasks).filter((t) => t.sessionId === activeId).sort((a, b) => a.startedAt - b.startedAt);
  const totalRunning = Object.keys(tasks).length;
  const running = {};
  for (const t of Object.values(tasks)) running[t.sessionId] = (running[t.sessionId] || 0) + 1;
  const busy = activeTasks.length > 0; // at least one task is running
  const full = activeTasks.length >= MAX_CONCURRENT_TASKS || totalRunning >= MAX_TOTAL_TASKS; // no free slot (this chat or app-wide): new prompts are queued
  const focusTask = activeTasks.find((t) => t.id === focusTaskId) || activeTasks[activeTasks.length - 1] || null;
  // Goal mode: the custom agents of this chat's running/paused goal appear in the floor's "Goal team" zone; when the goal
  // finishes or is cancelled the list is empty and the floor looks normal again. agentMeta() (lib/agents.js) resolves them everywhere.
  const onGoalMessages = useCallback((sid, incoming) => setChats((prev) => {
    const messages = prev[sid] || [];
    const known = new Set(messages.map(({ id }) => id));
    const added = incoming.filter(({ id }) => !known.has(id));
    return added.length ? { ...prev, [sid]: [...messages, ...added] } : prev;
  }), []);
  const goalLive = useGoal(activeId, onGoalMessages);
  const goalAgents = useMemo(() => (isGoalActive(goalLive.goal) ? goalLive.goal.agents || [] : []), [goalLive.goal]);
  setDynamicAgents(goalAgents); // module-level registry read by agentMeta(); set during render so children see it
  // Founder mode (per project): aminDamon's own company replaces the built-in team on the floor.
  const founder = useFounder(api, activeProjectPath);
  setFounderAgents(founder.state); // same idea: agentMeta() resolves the employees everywhere (badges, status rows, modal)
  const [modeBusy, setModeBusy] = useState(false);
  // Founder 3D floor: aminDamon + the employees he built from the 3D templates, desks grouped by department.
  const founderAgents3d = useMemo(() => (founder.enabled ? founder3dAgents(founder.state) : null), [founder.enabled, founder.state]);
  const founderDepts3d = useMemo(() => (founderAgents3d ? departmentLabels(founderAgents3d) : []), [founderAgents3d]);
  // Autopilot mode (per project): Founder mode without the user in the loop; aminDamon runs one mission end to end.
  const autopilot = useAutopilot(api, activeProjectPath);
  const projectMode = founder.enabled ? (autopilot.on ? 'autopilot' : 'founder') : 'classic';
  // Autopilot shows mission control by default; 2D/3D show the company he built for the mission.
  const [autopilotView, setAutopilotView] = useState('mission');
  const switchProjectMode = async (mode) => {
    if (!active || modeBusy || mode === projectMode) return;
    setModeBusy(true);
    const r = await (api.founder?.setMode ? api.founder.setMode(activeProjectPath, mode !== 'classic', mode) : Promise.resolve({ ok: false, error: 'Not available.' })).catch((err) => ({ ok: false, error: err.message }));
    const [, ap] = await Promise.all([founder.reload(), autopilot.reload()]);
    setModeBusy(false);
    if (!r?.ok) { setNotice({ kind: 'error', text: r?.error || 'Could not switch the mode.' }); return; }
    // The window reloads with new code, but the main process only after a restart: an older one ignores the mode
    // (it turns Founder on) and has no autopilot handlers. Say so instead of claiming Autopilot is on.
    if (mode === 'autopilot' && !ap?.state?.on) {
      setNotice({ kind: 'error', text: `Autopilot did not turn on${ap?.error ? ` (${ap.error})` : ''}. The app's main process is older than this screen: quit the app completely and start it again, then pick Autopilot.` });
      return;
    }
    if (mode === 'autopilot') setAutopilotView('mission');
    setNotice({ kind: 'info', text: mode === 'autopilot'
      ? 'Autopilot is on for this project: give aminDamon a mission file, a token budget, a time and a power level. He first checks whether they fit, then plans, staffs, schedules and reports by himself.'
      : mode === 'founder'
      ? 'Founder mode is on for this project: aminDamon starts alone and builds, trains and runs his own team here.'
      : 'Back to the classic team for this project. The founder company is kept and returns when you switch back.' });
  };
  const openChat = (sessionId) => { if (sessionId && sessions.some((s) => s.id === sessionId)) select(sessionId); };
  // The office floor shows every agent that works for ANY task of this session (busiest state wins).
  const statuses = useMemo(() => {
    const out = {};
    for (const t of activeTasks) for (const [a, st] of Object.entries(t.statuses)) if ((RANK[st] || 0) > (RANK[out[a]] || 0)) out[a] = st;
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, activeId]);

  useEffect(() => {
    // Load the chats. On the phone this call can fail (computer asleep, Wi-Fi switch): keep retrying instead of
    // staying on an empty screen, and re-sync every time the link comes back.
    let cancelled = false;
    let retryTimer = null;
    const loadSessions = () => {
      clearTimeout(retryTimer);
      Promise.resolve(api.listSessions()).then((res) => {
        if (cancelled) return;
        if (!res || !Array.isArray(res.sessions) || res.ok === false) throw new Error('chats unavailable');
        const { sessions, activeSessionId } = res;
        setSessions(sessions);
        setActiveId((cur) => (cur && sessions.some((s) => s.id === cur) ? cur : (activeSessionId || sessions[0]?.id || null)));
        setLoaded(true);
      }).catch(() => { if (!cancelled) retryTimer = setTimeout(loadSessions, 3000); });
    };
    loadSessions();
    const offConn = api.connection ? api.connection.onChange((st) => { setConn(st); if (st === 'online') loadSessions(); }) : () => {};

    const offProgress = api.onProgress((ev) => {
      if (ev.contextUsage) {
        setSessions((prev) => prev.map((s) => (s.id === ev.sessionId ? { ...s, contextUsage: ev.contextUsage } : s)));
      }
      const tid = tidOf(ev);
      if (tid) patchTask(tid, (t) => reduceProgress(t, ev));
      if (ev.sessionId === activeRef.current && ev.type === 'working' && ev.data?.reason) setRouteReasons((prev) => ({ ...prev, [ev.agent]: ev.data.reason }));
    });
    const offConfirm = api.onConfirmationRequired((req) => setConfirmQueue((q) => [...q, req]));
    const offWhy = api.onWhyQuestion((data) => setWhyQueue((q) => [...q, data]));
    const offToken = api.token.onWarning((data) => {
      // One toast per session: a newer (higher) level replaces the older one instead of stacking.
      setTokenWarnings((prev) => [...prev.filter((w) => w.sessionId !== data.sessionId), { ...data, id: `${Date.now()}-${Math.random()}` }]);
    });
    const offAgentStatus = api.onAgentStatus((data) => {
      if (data.step) { // Blog phase step (searching / reading / drafting): keep the last 8 as rows
        const tid = tidOf(data);
        if (tid) patchTask(tid, (t) => ({ blogSteps: [...(t.blogSteps || []), { ...data.step, at: Date.now() }].slice(-8) }));
      }
      if (data.sessionId !== activeRef.current) return;
      if (data.contextCompacted) setNotice({ kind: 'info', text: data.message });
      setStatusMessages((prev) => ({ ...prev, [data.agent]: data.message }));
    });
    const offFileChange = api.onFileChange((ev) => {
      if (!ev?.sessionId || !ev.path) return;
      setFileChanges((prev) => {
        const next = { ...prev, [`${ev.sessionId}::${ev.taskId}::${ev.path}`]: ev };
        const keys = Object.keys(next);
        if (keys.length > 300) keys.sort((a, b) => next[a].updatedAt - next[b].updatedAt).slice(0, keys.length - 300).forEach((k) => delete next[k]);
        return next;
      });
    });
    const offCommandRun = api.onCommandRun((ev) => {
      if (!ev?.sessionId || !ev.id) return;
      setCommandRuns((prev) => {
        const next = { ...prev, [`${ev.sessionId}::${ev.taskId}::${ev.id}`]: ev };
        const keys = Object.keys(next);
        if (keys.length > 300) keys.sort((a, b) => next[a].updatedAt - next[b].updatedAt).slice(0, keys.length - 300).forEach((k) => delete next[k]);
        return next;
      });
    });
    const offIdea = api.idea.onProposals((data) => setIdeaQueue((q) => [...q, data]));
    const offCabChanged = api.cabinet.onChanged((d) => { if (!d?.projectPath || d.projectPath === projectPathRef.current) reloadCabinet(); });
    const offCabProposals = api.cabinet.onProposals((data) => setCabinetQueue((q) => [...q, data])); // shown when its chat is open
    const offRulesChanged = api.rules.onChanged((d) => { if (!d?.projectPath || d.projectPath === projectPathRef.current) reloadRules(); });
    const offRulesProposals = api.rules.onProposals((data) => setRulesQueue((q) => [...q, data]));
    const offInstallProposals = api.install?.onProposals?.((data) => setInstallQueue((q) => [
      ...q.filter((x) => x.taskId !== data.taskId || x.summary !== data.summary), data,
    ])) || (() => {});
    const offInstallResults = api.install?.onChanged?.((data) => {
      if (data?.sessionId && data.notes?.length) pushMessage(data.sessionId, { role: 'assistant', text: data.notes.join('\n') });
    }) || (() => {});
    const offPaused = api.task.onPaused((d) => { const id = tidOf(d); if (id) patchTask(id, { paused: true, stepsDone: d.completedSteps?.length || 0 }); });
    const offResumed = api.task.onResumed((d) => { const id = tidOf(d); if (id) patchTask(id, { paused: false }); });
    const offAgentPaused = api.task.onAgentPaused((d) => { const id = tidOf(d); if (id) patchTask(id, (t) => ({ pausedAgents: { ...t.pausedAgents, [d.agent]: true } })); });
    const offAgentResumed = api.task.onAgentResumed((d) => { const id = tidOf(d); if (id) patchTask(id, (t) => { const n = { ...t.pausedAgents }; delete n[d.agent]; return { pausedAgents: n }; }); });
    // Safety net: the main process announces every task's end, even when the sendPrompt reply is lost.
    const offDialogs = api.task.onDialogsClosed(({ taskId }) => dropModals(taskId));
    // First answer wins: when the phone answered a confirmation / cabinet dialog, close the desktop copy (oldest match only).
    const offResolved = api.onDialogResolved?.((d) => {
      if (!d || d.by !== 'mobile') return;
      const dropFirst = (q) => { const i = q.findIndex((x) => x.sessionId === d.sessionId && (!d.taskId || x.taskId === d.taskId)); return i < 0 ? q : q.filter((_, j) => j !== i); };
      if (d.kind === 'confirmation') setConfirmQueue(dropFirst);
      else if (d.kind === 'cabinet') setCabinetQueue(dropFirst);
    });
    const offFinished = api.task.onFinished((d) => { if (d?.taskId) endTask(d.taskId); });
    const offBudgetExceeded = api.task.onBudgetExceeded((d) => {
      setNotice({ kind: 'warning', text: `Task stopped: reached the $${Number(d.budgetUsd).toFixed(4)} cost cap you set (spent $${Number(d.spentUsd).toFixed(4)}).` });
    });
    return () => { cancelled = true; clearTimeout(retryTimer); offConn(); offFileChange(); offCommandRun(); offRulesChanged(); offRulesProposals(); offInstallProposals(); offInstallResults(); offDialogs(); if (offResolved) offResolved(); offFinished(); offBudgetExceeded(); offAgentPaused(); offAgentResumed(); offCabChanged(); offCabProposals(); offIdea(); offPaused(); offResumed(); offProgress(); offConfirm(); offWhy(); offToken(); offAgentStatus(); };
  }, [patchTask, endTask, dropModals, reloadCabinet, reloadRules]);

  // Clear a desk's live message once that agent goes idle (or on session switch).
  useEffect(() => {
    setStatusMessages((prev) => {
      const next = {};
      let changed = false;
      for (const [a, m] of Object.entries(prev)) {
        if (m && statuses[a] && statuses[a] !== 'idle') next[a] = m; else if (m) changed = true;
      }
      return changed ? next : prev;
    });
  }, [statuses]);

  // Both the floor and the panel must render only the active project's cabinet.
  const cabinetDocs = cabinet?.projectPath === activeProjectPath ? cabinet.docs : EMPTY;
  const cabinetOpen = !!activeProjectPath && cabinetOpenPath === activeProjectPath;
  // Mobile: opening a panel (files, rules, SEO, CLAUDE.md, resources, cabinet) from the chat jumps to the main screen.
  const panelOpen = mdOpen || rulesOpen || filesOpen || resourcesOpen || seoOpen || cabinetOpen;
  useEffect(() => { if (isMobile && panelOpen) setMobileTab('main'); }, [isMobile, panelOpen]);
  const setCabinetOpen = (open) => {
    setCabinetOpenPath(open ? activeProjectPath : null);
    if (open) reloadCabinet();
  };
  useEffect(() => { setCabinetOpenPath(null); reloadCabinet(); reloadRules(); }, [activeProjectPath, reloadCabinet, reloadRules]);
  const needsSession = loaded && sessions.length === 0;
  const usage = Object.fromEntries(sessions.map((s) => [s.id, maxUsage(s.contextUsage)]));

  const mdDirtyRef = useRef(false);

  // Invitations: loaded on start and whenever the server pushes a change (new / revoked invite).
  const loadInvites = useCallback(async () => {
    const r = await api.server?.inbox?.({});
    if (r?.ok) setInvites(r.invites || []);
  }, []);
  // [FREE-BUILD] Invitations are off in this build (no server). To restore, uncomment this effect.
  // useEffect(() => {
  //   if (!api.server) return undefined;
  //   const t = setTimeout(() => { loadInvites().catch(() => {}); }, 2500); // after the local login has provisioned the server account
  //   const offInv = api.server.onInvitesChanged?.(() => { loadInvites().catch(() => {}); });
  //   const offLost = api.server.onAccessLost?.((d) => setNotice({ kind: 'error', text: `You no longer have access to the shared project at ${d?.projectPath || 'this folder'}; it is local again.` }));
  //   return () => { clearTimeout(t); offInv?.(); offLost?.(); };
  // }, [loadInvites]);

  // Accept = pick a folder on THIS computer, join the project into it, then open that folder like any new project.
  const acceptInvite = useCallback(async (inv) => {
    const folder = await api.pickFolder();
    if (!folder) return { ok: false };
    const r = await api.server.acceptInvite({ inviteId: inv.id, projectPath: folder });
    if (!r?.ok) return r;
    await loadInvites();
    const s = await api.createSession(folder);
    if (!s.ok) { setNotice({ kind: 'error', text: s.error }); return { ok: true }; }
    setSessions((prev) => (prev.some((p) => p.id === s.session.id) ? prev : [...prev, s.session]));
    setActiveId(s.session.id);
    setInboxOpen(false);
    setNotice(null);
    return { ok: true };
  }, [loadInvites]);
  const declineInvite = useCallback(async (inv) => {
    const r = await api.server.declineInvite({ inviteId: inv.id });
    await loadInvites();
    return r;
  }, [loadInvites]);

  const newSession = useCallback(async (picked) => {
    // The phone passes the folder it browsed to; on the desktop the click event arrives here and the native picker opens.
    const folder = typeof picked === 'string' ? picked : await api.pickFolder();
    if (!folder) return;
    const r = await api.createSession(folder);
    if (!r.ok) {
      setNotice({ kind: 'error', text: r.error });
      return;
    }
    setSessions((prev) => (prev.some((p) => p.id === r.session.id) ? prev : [...prev, r.session]));
    if (mdDirtyRef.current) {
      if (!window.confirm('You have unsaved CLAUDE.md changes. Discard them?')) { setModalOpen(false); return; }
      mdDirtyRef.current = false;
    }
    setActiveId(r.session.id);
    setModalOpen(false);
    setNotice(null);
  }, []);

  // Another independent chat (own agents + context) on an existing project folder.
  const newChat = useCallback(async (projectPath) => {
    if (!projectPath) return;
    if (mdDirtyRef.current) {
      if (!window.confirm('You have unsaved CLAUDE.md changes. Discard them?')) return;
      mdDirtyRef.current = false;
    }
    const r = await api.createSession(projectPath, { newChat: true });
    if (!r.ok) { setNotice({ kind: 'error', text: r.error }); return; }
    setSessions((prev) => (prev.some((p) => p.id === r.session.id) ? prev : [...prev, r.session]));
    setCabinetOpen(false);
    setActiveId(r.session.id);
    setFocusTaskId(null);
    api.selectSession(r.session.id);
    setProjectsOpen(true);
    setNotice(null);
  }, []);

  const pinChat = async (id, pinned) => {
    const r = await api.pinSession(id, pinned);
    if (r?.ok) setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, pinned: !!r.pinned } : s)));
    else setNotice({ kind: 'error', text: r?.error || 'Could not pin the chat.' });
  };

  const setPower = async (id, power) => {
    const r = await api.setSessionPower(id, power);
    if (r?.ok) setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, power: r.power } : s)));
    else setNotice({ kind: 'error', text: r?.error || 'Could not change the power level.' });
  };

  // Main process pushes the auto-suggested chat title (aminDamon, after the first answer).
  useEffect(() => api.onSessionUpdated((d) => {
    if (d?.sessionId && d.patch) setSessions((prev) => prev.map((s) => (s.id === d.sessionId ? { ...s, ...d.patch } : s)));
  }), []);

  const renameChat = async (id, title) => {
    const r = await api.renameSession(id, title);
    if (r?.ok) setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title: r.title, titleLocked: true } : s)));
    else setNotice({ kind: 'error', text: r?.error || 'Could not rename the chat.' });
  };

  const deleteChat = async (s) => {
    const idx = groupByProject(sessions).find((g) => g.projectPath === s.projectPath)?.chats.findIndex((c) => c.id === s.id) ?? 0;
    if (!window.confirm(`Delete chat "${chatLabel(s, Math.max(0, idx))}"? Its history and agent context are lost (the project and its cabinet stay).`)) return;
    if (s.id === activeId && !confirmLeaveMd()) return;
    let r = await api.deleteSession(s.id);
    if (r && r.ok === false && r.running) {
      // The chat is mid-task/goal: offer a force delete that stops the work immediately.
      if (!window.confirm('This chat is still working on a task. Force delete will stop it immediately and discard any unfinished work. Force delete anyway?')) return;
      r = await api.deleteSession(s.id, { force: true });
    }
    if (r && r.ok === false) { setNotice({ kind: 'error', text: r.error }); return; }
    const rest = sessions.filter((x) => x.id !== s.id);
    setSessions(rest);
    setInstallQueue((q) => q.filter((item) => item.sessionId !== s.id));
    setChats((p) => { const n = { ...p }; delete n[s.id]; return n; });
    setQueues((p) => { const n = { ...p }; delete n[s.id]; return n; });
    if (s.id === activeId) {
      const next = rest.find((x) => x.projectPath === s.projectPath) || rest[0] || null;
      setActiveId(next ? next.id : null);
      setFocusTaskId(null);
      if (next) api.selectSession(next.id);
    }
  };

  // CLAUDE.md editor reports its dirty state here; used to guard navigation away from it.
  const onMdDirtyChange = useCallback((d) => { mdDirtyRef.current = d; }, []);
  const confirmLeaveMd = () => {
    if (!mdDirtyRef.current) return true;
    if (!window.confirm('You have unsaved CLAUDE.md changes. Discard them?')) return false;
    mdDirtyRef.current = false;
    return true;
  };

  const openRules = () => { if (!confirmLeaveMd()) return; setCabinetOpen(false); setSeoOpen(false); setMdOpen(false); setFilesOpen(false); setResourcesOpen(false); setRulesOpen(true); };

  const select = (id) => {
    if (id !== activeId && !confirmLeaveMd()) return;
    setCabinetOpen(false);
    setActiveId(id);
    setFocusTaskId(null);
    api.selectSession(id);
  };

  const sendRef = useRef(null);
  // Last cost cap the user typed for each chat (API-key providers only): reused for prompts this chat queues
  // or injects after the first one, since those don't go through ChatSidebar's own mandatory-field submit.
  const lastBudgetRef = useRef({}); // sessionId -> maxCostUsd
  // A queued prompt of an otherwise idle chat is started once the app-wide task cap has room again
  // (a chat with running tasks drains its own queue when one of them finishes).
  useEffect(() => {
    if (Object.keys(tasks).length >= MAX_TOTAL_TASKS) return;
    for (const [sid, q] of Object.entries(queues)) {
      if (!q.length || Object.values(tasks).some((t) => t.sessionId === sid)) continue;
      const [next, ...rest] = q;
      setQueues((p) => ({ ...p, [sid]: rest }));
      setTimeout(() => sendRef.current && sendRef.current(next, sid, lastBudgetRef.current[sid]), 0);
      break;
    }
  }, [tasks, queues]);
  // opts.taskId: a main-chosen id (scheduled runs), so main can recognise the run; otherwise a fresh one.
  const send = async (prompt, sidArg, maxCostUsd, opts = {}) => {
    const sid = sidArg || activeId;
    const taskId = opts.taskId || newTaskId();
    setNotice(null);
    const cost = maxCostUsd !== undefined ? maxCostUsd : lastBudgetRef.current[sid];
    if (maxCostUsd !== undefined) lastBudgetRef.current[sid] = maxCostUsd;
    const userMsgId = pushMessage(sid, { role: 'user', text: prompt });
    if (!Object.values(tasksRef.current).some((t) => t.sessionId === sid)) setRouteReasons({}); // first task of the session: fresh reasons
    setTasks((p) => ({ ...p, [taskId]: newTask(taskId, sid, prompt) }));
    setFocusTaskId(taskId);
    const r = await api.sendPrompt(prompt, sid, taskId, cost);
    endTask(taskId);
    // Direct API-key providers require a cost cap (ChatSidebar blocks Send without one; this is the backend's
    // own safety net) - nothing was run, so undo the optimistic user bubble/task row instead of showing an error.
    if (r.code === 'BUDGET_REQUIRED') {
      removeMessageById(sid, userMsgId);
      setNotice({ kind: 'warning', text: r.error });
      return false;
    }
    if (r.code === 'TASK_LIMIT') { // lost a race for the last slot: wait in the queue instead
      setQueues((p) => ({ ...p, [sid]: [prompt, ...(p[sid] || [])] }));
      return false;
    }
    if (r.ok) pushMessage(sid, { role: 'assistant', taskId: r.taskId || taskId, text: r.cancelled ? `⏹ Task cancelled\n\n${r.response}` : r.response, trail: r.trail });
    else pushMessage(sid, { role: 'assistant', error: true, text: r.error || 'Unknown error' });
    // Instructions added mid-task that aminDamon could not apply in time become follow-ups.
    const late = r.ok && Array.isArray(r.leftoverInjections) ? r.leftoverInjections : [];
    const q = [...late, ...(queuesRef.current[sid] || [])];
    if (q.length && !(r.ok && r.cancelled)) {
      const [next, ...rest] = q;
      setQueues((p) => ({ ...p, [sid]: rest }));
      setTimeout(() => sendRef.current && sendRef.current(next, sid, lastBudgetRef.current[sid]), 0);
    } else if (q.length) {
      setQueues((p) => ({ ...p, [sid]: [] })); // task cancelled: drop what was waiting
    }
    return !!r.ok && !r.cancelled;
  };

  // "Hand to an agent" from a cabinet file: runs as a normal prompt (alongside other tasks, if a slot is free);
  // items get a badge so the user can verify & tick.
  const delegateFromCabinet = async ({ doc, items, agent, mut }) => {
    if (activeTasks.length >= MAX_CONCURRENT_TASKS) { setNotice({ kind: 'warning', text: `The team is already running ${MAX_CONCURRENT_TASKS} tasks. Try again when one finishes.` }); return; }
    setCabinetOpen(false);
    const who = agent === 'auto' ? 'aminDamon' : agent;
    const list = items.map((i) => {
      const meta = [i.priority && i.priority !== 'normal' ? `[${i.priority} priority]` : '', i.dueAt ? `(due ${new Date(i.dueAt).toLocaleString()})` : '', (i.tags || []).map((t) => `#${t}`).join(' ')].filter(Boolean).join(' ');
      return `- ${i.text}${meta ? ` ${meta}` : ''}${i.description ? `\n  ${i.description.replace(/\n/g, '\n  ')}` : ''}`;
    }).join('\n');
    const prompt = `From the cabinet ${doc.kind} "${doc.title}", please take care of:\n${list}${agent === 'auto' ? '' : `\nRoute this to the "${agent}" agent.`}`;
    const mark = async (state) => { for (const i of items) await mut('updateItem', { docId: doc.id, itemId: i.id, data: { assign: { agent: who, state } } }); };
    await mark('running');
    let ok = false;
    try { ok = await send(prompt); } catch { ok = false; }
    await mark(ok ? 'finished' : 'failed');
  };

  const answerRules = (approvedIds) => {
    api.rules.answer(approvedIds, rulesProposal?.sessionId, rulesProposal?.taskId);
    dropItem(setRulesQueue, rulesProposal);
  };

  const answerInstalls = async (request, approvedIds, allowAddIds, selections, secrets) => {
    dropItem(setInstallQueue, request);
    try {
      const result = await api.install.answer(approvedIds, request.sessionId, request.taskId, allowAddIds, selections, secrets);
      if (!result?.ok) setNotice({ kind: 'error', text: 'This installation request has expired.' });
    } catch (err) { setNotice({ kind: 'error', text: err.message }); }
  };
  const installCard = (request) => <InstallProposalModal key={request.taskId} request={request} inline={request.summary} onAnswer={(...answer) => answerInstalls(request, ...answer)} />;
  const summaryInstallCards = Object.fromEntries(installQueue.filter((request) => request.summary && request.sessionId === activeId)
    .map((request) => [request.taskId, installCard(request)]));

  const answerCabinet = (approvedIds) => {
    api.cabinet.answer(approvedIds, cabinetProposal?.sessionId, cabinetProposal?.taskId);
    dropItem(setCabinetQueue, cabinetProposal);
  };

  // Live progress report: built locally from the streamed agent activity, so it is instant and never
  // queues behind aminDamon's own running turn (its process handles one turn at a time).
  sendRef.current = send;

  // Scheduled tasks: when one is due, main hands it here and it is sent exactly like a prompt typed in the
  // chat box (user bubble, task row, live progress, reply), in its own chat even if another chat is open.
  // Auto tasks (founder mode): every run gets its own new chat; show it in the sidebar right away (not activated).
  useEffect(() => {
    if (!api.founder?.onAutoTaskChat) return undefined;
    return api.founder.onAutoTaskChat((d) => {
      const s = d?.session;
      if (!s?.id) return;
      setSessions((prev) => (prev.some((p) => p.id === s.id) ? prev : [...prev, s]));
    });
  }, []);
  useEffect(() => {
    if (!api.schedule?.onFire) return undefined;
    return api.schedule.onFire(async (d) => {
      if (!d?.taskId || !d.sessionId || !d.prompt) return;
      const ack = await api.schedule.ack(d.taskId).catch(() => null);
      if (!ack?.ok) return; // main already ran it headless (ack came too late)
      if (d.sessionId !== activeIdRef.current) setNotice({ kind: 'info', text: `⏰ Scheduled task started${d.title ? `: ${d.title}` : ''} (in another chat)` });
      let ok = false; let error = null;
      try { ok = await sendRef.current(d.prompt, d.sessionId, undefined, { taskId: d.taskId }); } catch (e) { error = e?.message || String(e); }
      api.schedule.result(d.taskId, ok ? { ok: true } : { ok: false, error: error || 'Task did not finish' }).catch(() => {});
    });
  }, []);
  const reportProgress = (taskId) => {
    const sid = activeId;
    const t = tasks[taskId] || focusTask;
    if (!sid || !t) return;
    const secs = Math.round((Date.now() - (t.startedAt || Date.now())) / 1000);
    const elapsed = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;
    const verb = { working: 'working', thinking: 'thinking', error: 'error' };
    const lines = Object.entries(t.statuses)
      .filter(([, st]) => st && st !== 'idle')
      .map(([id, st]) => `- **${id}** (${verb[st] || st})${statusMessages[id] ? `: ${statusMessages[id]}` : ''}`);
    const text = [
      `📡 **Live report** — ${elapsed} since the task started${t.paused ? ' (paused)' : ''}`,
      activeTasks.length > 1 ? `\nTask: ${t.prompt}` : '',
      t.statusText ? `\nCurrent step: ${t.statusText}` : '',
      lines.length ? `\n${lines.join('\n')}` : '\nNo agent is active right now.',
    ].join('');
    pushMessage(sid, { role: 'assistant', text, trail: ['aminDamon'] });
  };

  // Per-task pause / resume / cancel (agent 'aminDamon' = the whole task).
  const agentPause = (taskId, agent) => {
    if (agent !== 'aminDamon') patchTask(taskId, (t) => ({ pausedAgents: { ...t.pausedAgents, [agent]: true } }));
    api.task.pauseAgent(activeId, agent, taskId);
  };
  const agentResume = (taskId, agent) => {
    if (agent === 'aminDamon') patchTask(taskId, { paused: false });
    else patchTask(taskId, (t) => { const n = { ...t.pausedAgents }; delete n[agent]; return { pausedAgents: n }; });
    api.task.resumeAgent(activeId, agent, taskId);
  };
  const agentCancel = (taskId, agent) => {
    if (agent === 'aminDamon') patchTask(taskId, { cancelling: true, paused: false });
    else patchTask(taskId, (t) => { const n = { ...t.pausedAgents }; delete n[agent]; return { pausedAgents: n }; });
    api.task.cancelAgent(activeId, agent, taskId);
  };

  const handleIdeaSelect = (selectedIds) => {
    api.idea.select(selectedIds, ideaProposals?.sessionId, ideaProposals?.taskId);
    dropItem(setIdeaQueue, ideaProposals);
  };

  const handleWhyAnswer =(answers) => {
    api.sendWhyAnswer(answers, whyQuestion?.sessionId, whyQuestion?.taskId);
    dropItem(setWhyQueue, whyQuestion);
  };

  const dismissWarning = useCallback((id) => setTokenWarnings((p) => p.filter((w) => w.id !== id)), []);

  const answerConfirm = (allow) => {
    api.confirmationResponse(allow, confirmReq?.sessionId, confirmReq?.taskId);
    dropItem(setConfirmQueue, confirmReq);
  };

  const clearContext = async (targetId) => {
    // The sidebar passes a click event; a toast passes the warning's own session id.
    const id = typeof targetId === 'string' ? targetId : activeId;
    const r = await api.clearContext(id);
    if (r.ok) {
      // Tokens were reset, so toasts of this session are stale.
      setTokenWarnings((p) => p.filter((w) => w.sessionId !== id));
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, contextUsage: {} } : s)));
      setChats((p) => ({ ...p, [id]: [] }));
      setNotice({ kind: 'warning', text: 'Context cleared. All agents restarted with a fresh context.' });
    } else setNotice({ kind: 'error', text: r.error });
  };

  const compressContext = async () => {
    const id = activeId;
    const r = await api.compressContext(id);
    if (!r.ok) { setNotice({ kind: 'error', text: r.error }); return; }
    if (r.contextUsage) setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, contextUsage: r.contextUsage } : s)));
    const done = r.results.filter((x) => x.status === 'compressed');
    const failed = r.results.filter((x) => x.status === 'failed');
    const before = done.reduce((n, x) => n + x.before, 0);
    const after = done.reduce((n, x) => n + x.after, 0);
    const k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    const text = done.length
      ? `Context compressed (${done.map((x) => x.agent).join(', ')}): ~${k(before)} → ~${k(after)} tokens.${failed.length ? ` Failed: ${failed.map((x) => x.agent).join(', ')} (kept as is).` : ''}`
      : failed.length ? `Compression failed for ${failed.map((x) => x.agent).join(', ')}; context unchanged.` : 'Nothing to compress yet - the context is still small.';
    setNotice({ kind: 'warning', text });
  };

  return (
    <div className={`app-shell h-full flex relative ${isMobile ? 'is-mobile' : ''}`}>
      <ChatSidebar
        mobile={isMobile}
        mobileHidden={isMobile && mobileTab !== 'chat'}
        onPower={setPower}
        goalState={goalLive}
        agentGoalQuestion={whyQuestion?.goalId && whyQuestion.goalId === goalLive.goal?.id && (
          <WhyPanel key={whyQuestion.taskId} agentName={whyQuestion.agent} reason={routeReasons[whyQuestion.agent]}
            summary={whyQuestion.summary} questions={whyQuestion.questions} onSubmit={handleWhyAnswer} />
        )}
        inlineRequest={((whyQuestion && !whyQuestion.goalId) || ideaProposals) ? (
          <AnimatePresence mode="wait">
            {whyQuestion && !whyQuestion.goalId ? (
              <WhyPanel key={whyQuestion.sessionId + (whyQuestion.taskId || '') + (whyQuestion.summary || '') + whyQuestion.questions.map((q) => q.id).join()} agentName={whyQuestion.agent} reason={routeReasons[whyQuestion.agent]} summary={whyQuestion.summary} questions={whyQuestion.questions} onSubmit={handleWhyAnswer} />
            ) : (
              <IdeaPanel key="idea" proposals={ideaProposals} onSelect={handleIdeaSelect} onCancel={() => handleIdeaSelect([])} />
            )}
          </AnimatePresence>
        ) : null}
        session={active}
        chatName={active ? chatLabel(active, Math.max(0, groupByProject(sessions).find((g) => g.projectPath === active.projectPath)?.chats.findIndex((c) => c.id === active.id) ?? 0)) : ''}
        messages={messages}
        summaryInstallCards={summaryInstallCards}
        contextUsage={usage[activeId] || 0}
        license={license}
        busy={busy}
        full={full}
        taskRows={activeTasks}
        focusTaskId={focusTask?.id}
        onFocusTask={setFocusTaskId}
        onTaskPause={(id) => agentPause(id, 'aminDamon')}
        onTaskResume={(id) => agentResume(id, 'aminDamon')}
        onTaskCancel={(id) => agentCancel(id, 'aminDamon')}
        onSend={send}
        onGoalStarted={(sid, text) => pushMessage(sid, { role: 'user', text: `🎯 Goal: ${text}` })}
        onClearContext={clearContext}
        onCompressContext={compressContext}
        onReport={reportProgress}
        projectsOpen={projectsOpen}
        onToggleProjects={() => setProjectsOpen((v) => !v)}
        inviteCount={invites.length}
        onSettings={() => setSettingsOpen(true)}
        providerState={provider.state}
        models={models}
        onSeo={() => { if (!confirmLeaveMd()) return; setCabinetOpen(false); setMdOpen(false); setFilesOpen(false); setRulesOpen(false); setResourcesOpen(false); setSeoOpen(true); }}
        onClaudeMd={() => { setCabinetOpen(false); setSeoOpen(false); setFilesOpen(false); setRulesOpen(false); setResourcesOpen(false); setMdOpen(true); }}
        onFiles={() => { if (!confirmLeaveMd()) return; setCabinetOpen(false); setSeoOpen(false); setMdOpen(false); setRulesOpen(false); setResourcesOpen(false); setOpenFile(null); setFilesOpen(true); }}
        filesActive={filesOpen}
        onResources={() => { if (!confirmLeaveMd()) return; setCabinetOpen(false); setSeoOpen(false); setMdOpen(false); setRulesOpen(false); setFilesOpen(false); setOpenFile(null); setResourcesOpen(true); }}
        resourcesActive={resourcesOpen}
        fileChanges={Object.values(fileChanges).filter((c) => c.sessionId === activeId).sort((a, b) => b.updatedAt - a.updatedAt)}
        onOpenFile={(rel) => { if (!confirmLeaveMd()) return; setOpenFile(rel); setCabinetOpen(false); setSeoOpen(false); setMdOpen(false); setRulesOpen(false); setResourcesOpen(false); setFilesOpen(true); }}
        onClearFileChanges={() => setFileChanges((p) => Object.fromEntries(Object.entries(p).filter(([, c]) => c.sessionId !== activeId)))}
        commandRuns={Object.values(commandRuns).filter((c) => c.sessionId === activeId).sort((a, b) => b.updatedAt - a.updatedAt)}
        onCancelCommand={(c) => api.cancelCommand(c.sessionId, c.taskId, c.id)}
        onClearCommandRuns={() => setCommandRuns((p) => Object.fromEntries(Object.entries(p).filter(([, c]) => c.sessionId !== activeId || c.status === 'running')))}
        claudeMdActive={mdOpen}
        seoActive={seoOpen}
        rules={rules}
        onOpenRules={openRules}
        queued={queues[activeId] || EMPTY}
        onQueue={(t) => setQueues((p) => ({ ...p, [activeId]: [...(p[activeId] || []), t] }))}
        onUnqueue={(i) => setQueues((p) => ({ ...p, [activeId]: (p[activeId] || []).filter((_, k) => k !== i) }))}
        onInject={async (t) => {
          pushMessage(activeId, { role: 'user', text: `⚡ ${t}` });
          const r = await api.task.inject(activeId, t, focusTask?.id);
          if (!r?.ok) setQueues((p) => ({ ...p, [activeId]: [...(p[activeId] || []), t] })); // task just ended: queue instead
        }}
        statuses={focusTask?.statuses || EMPTY_OBJ}
        statusMessages={statusMessages}
        pausedAgents={focusTask?.pausedAgents || EMPTY_OBJ}
        taskPaused={!!focusTask?.paused}
        cancelling={!!focusTask?.cancelling}
        onAgentPause={(agent) => focusTask && agentPause(focusTask.id, agent)}
        onAgentResume={(agent) => focusTask && agentResume(focusTask.id, agent)}
        onAgentCancel={(agent) => focusTask && agentCancel(focusTask.id, agent)}
      />
      <SessionSidebar open={projectsOpen} sessions={sessions} activeId={activeId} usage={usage} running={running} waiting={waiting} onSelect={(id) => { select(id); if (isMobile) { setProjectsOpen(false); setMobileTab('chat'); } }} onNew={() => setModalOpen(true)} onNewChat={newChat} onRename={renameChat} onPin={pinChat} onPower={setPower} onDelete={deleteChat} onClose={() => setProjectsOpen(false)} inviteCount={invites.length} onInvite={SHARING_ENABLED && api.server ? setInvitePath : undefined} onOpenInbox={SHARING_ENABLED && api.server ? () => setInboxOpen(true) : undefined} />
      {isMobile && projectsOpen && <div className="fixed inset-0 z-[39] bg-black/60 animate-[fadeIn_0.2s_ease]" onClick={() => setProjectsOpen(false)} aria-hidden="true" />}
      <main className={`${isMobile && mobileTab !== 'main' ? 'hidden' : 'flex'} flex-1 flex-col min-w-0 relative`}>
        <Notice notice={notice} onClose={() => setNotice(null)} />
        <UpdateBanner status={updateStatus} onInstall={() => api.update?.install?.()} />
        {!toolsDismissed && <ToolsBanner missing={missingTools} onRecheck={recheckTools} onDismiss={() => setToolsDismissed(true)} />}
        <WhyIndicator visible={whyPending} />
        <div className="relative flex-1 flex flex-col min-h-0 transition-[filter] duration-300" style={{ filter: cabinetProposal || rulesProposal || installProposal ? 'blur(4px)' : 'none' }}>
          {mdOpen && active
            ? <ClaudeMdEditor key={active.id} api={api} session={active} onDirtyChange={onMdDirtyChange} onBack={() => { mdDirtyRef.current = false; setMdOpen(false); }} />
            : rulesOpen && active
            ? <RulesPanel key={active.id} api={api} session={active} rules={rules} onRules={setRules} onBack={() => setRulesOpen(false)} />
            : filesOpen && active
            ? <FileManager key={active.id + '|' + (openFile || '')} api={api} session={active} initialFile={openFile} onBack={() => { setOpenFile(null); setFilesOpen(false); }} />
            : resourcesOpen && active
            ? <ResourcePanel api={api} sessions={sessions} activeId={activeId} onBack={() => setResourcesOpen(false)} />
            : seoOpen && active
            ? <SeoPanel api={api} session={active} onBack={() => setSeoOpen(false)} />
            : (
              <>
                {projectMode === 'autopilot' && autopilotView === 'mission'
                  ? <AutopilotFloor autopilot={autopilot} founderState={founder.state} statuses={statuses} onOpenChat={openChat} onShowCompany={() => setAutopilotView(floorMode)} />
                  : founder.enabled && floorMode === '3d'
                  ? (
                    <React.Suspense fallback={<div className="flex-1 grid place-items-center text-[12px] text-text-dim">Loading 3D…</div>}>
                      <CompanyFloor founder agents={founderAgents3d} departments={founderDepts3d} showShiShi={showShiShi} statuses={statuses} statusMessages={statusMessages} routeReasons={routeReasons} disabledAgents={EMPTY} onAgentOpen={setProfileAgent} cabinetDocs={cabinetDocs} cabinetOpen={cabinetOpen && !!active} onCabinetOpen={() => active && setCabinetOpen(true)} onRulesOpen={() => active && openRules()} rulesCount={rules.global.length + rules.project.length} license={license} onLicenseUpgrade={onLicenseUpgrade} />
                    </React.Suspense>
                  )
                  : founder.enabled
                  ? <FounderFloor state={founder.state} limits={founder.limits} api={api} projectPath={activeProjectPath} statuses={statuses} statusMessages={statusMessages} routeReasons={routeReasons} onAgentOpen={setProfileAgent} cabinetDocs={cabinetDocs} onCabinetOpen={() => active && setCabinetOpen(true)} onRulesOpen={() => active && openRules()} rulesCount={rules.global.length + rules.project.length} />
                  : floorMode === '2d'
                  ? <CompanyFloor2D goalAgents={goalAgents} agentModels={models?.agents} statuses={statuses} statusMessages={statusMessages} routeReasons={routeReasons} disabledAgents={disabledAgents} onToggleAgent={toggleAgentDisabled} onAgentOpen={setProfileAgent} onAgentJson={() => active && setBlogFormatOpen(true)} onAgentEmail={() => setEmailOpen(true)} onAgentAnalytics={() => setUmamiOpen(true)} cabinetDocs={cabinetDocs} cabinetOpen={cabinetOpen && !!active} onCabinetOpen={() => active && setCabinetOpen(true)} onRulesOpen={() => active && openRules()} rulesCount={rules.global.length + rules.project.length} license={license} onLicenseUpgrade={onLicenseUpgrade} />
                  : (
                    <React.Suspense fallback={<div className="flex-1 grid place-items-center text-[12px] text-text-dim">Loading 3D…</div>}>
                      <CompanyFloor agentModels={models?.agents} showShiShi={showShiShi} statuses={statuses} statusMessages={statusMessages} routeReasons={routeReasons} disabledAgents={disabledAgents} onToggleAgent={toggleAgentDisabled} onAgentOpen={setProfileAgent} onAgentJson={() => active && setBlogFormatOpen(true)} onAgentEmail={() => setEmailOpen(true)} onAgentAnalytics={() => setUmamiOpen(true)} cabinetDocs={cabinetDocs} cabinetOpen={cabinetOpen && !!active} onCabinetOpen={() => active && setCabinetOpen(true)} onRulesOpen={() => active && openRules()} rulesCount={rules.global.length + rules.project.length} license={license} onLicenseUpgrade={onLicenseUpgrade} />
                    </React.Suspense>
                  )}
                {/* [FREE-BUILD] <OutOfCreditsBanner status={license} onUpgrade={onLicenseUpgrade} /> */}{void OutOfCreditsBanner}
                {/* Autopilot mission control is a scrolling page: the switcher sits above it (in the flow) instead of floating over its sticky header. */}
                <div className={`${projectMode === 'autopilot' && autopilotView === 'mission' ? 'relative order-first self-center shrink-0 my-2 md:my-3' : 'absolute left-1/2 top-3 -translate-x-1/2'} z-20 flex flex-wrap justify-center items-center gap-2 max-w-[calc(100%-1rem)]`}>
                  {active && api.founder && (
                    <div className={`flex rounded-full border border-border p-0.5 text-[11px] tracking-wider ${projectMode === 'autopilot' ? 'bg-surface [&>button]:min-h-8 max-md:[&>button]:min-h-11' : 'bg-black/50 backdrop-blur'}`} role="group" aria-label="Project mode" data-testid="project-mode">
                      {[
                        { id: 'classic', label: 'Team', title: 'Classic mode: the built-in team of specialists' },
                        { id: 'founder', label: 'Founder', title: 'Founder mode: aminDamon starts alone and hires, trains and runs his own team in this project' },
                        ...(api.autopilot ? [{ id: 'autopilot', label: 'Autopilot', title: 'Autopilot: give aminDamon a mission file, a token budget, a time and a power level (the advisor chat helps you set them up); he checks they fit, then plans, staffs, paces his sessions and reports by himself' }] : []),
                      ].map((m) => (
                        <button key={m.label} onClick={() => switchProjectMode(m.id)} aria-pressed={projectMode === m.id} title={m.title} disabled={modeBusy} data-testid={`project-mode-${m.id}`}
                          className={`rounded-full px-3 py-0.5 max-md:min-h-11 max-md:px-4 uppercase transition-colors disabled:opacity-60 ${projectMode === m.id ? (m.id === 'autopilot' ? 'bg-[color-mix(in_srgb,var(--accent)_24%,var(--text))] text-bg font-semibold before:inline-block before:size-1.5 before:rounded-full before:bg-current before:me-1.5' : 'bg-accent text-black font-semibold') : 'text-text-dim hover:text-text'}`}>
                          {m.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {(
                    <div className="flex rounded-full border border-border bg-black/50 p-0.5 text-[11px] tracking-wider backdrop-blur" role="group" aria-label="Floor view">
                      {(projectMode === 'autopilot' ? ['mission', '2d', '3d'] : ['2d', '3d']).map((m) => {
                        // Autopilot: "mission" is mission control; 2D/3D show the company (the same floors as Founder mode).
                        const on = projectMode === 'autopilot' ? autopilotView === m : floorMode === m;
                        const pick = () => { if (projectMode === 'autopilot') setAutopilotView(m); if (m !== 'mission') changeFloorMode(m); };
                        return (
                          <button key={m} onClick={pick} aria-pressed={on}
                            className={`rounded-full px-3 py-0.5 max-md:min-h-11 max-md:px-4 uppercase transition-colors ${on ? 'bg-accent text-black font-semibold' : 'text-text-dim hover:text-text'}`}>
                            {m}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          {!seoOpen && !mdOpen && !filesOpen && !rulesOpen && !resourcesOpen && active && (
            <CabinetPanel
              key={activeProjectPath}
              open={cabinetOpen} api={api} projectPath={activeProjectPath} docs={cabinetDocs} onDocs={updateCabinetDocs}
              busy={full} onClose={() => setCabinetOpen(false)} onDelegate={delegateFromCabinet}
            />
          )}
        </div>
      </main>
      {api.connection && <ConnectionBanner status={conn} onRetry={api.connection.retry} />}
      {isMobile && (
        <nav className="mobile-tabbar fixed inset-x-0 bottom-0 z-[30] grid grid-cols-2 border-t border-white/[0.08] bg-bg/95 backdrop-blur" aria-label="Main navigation">
          {[
            { id: 'chat', label: 'Chat', Icon: MessageSquare, dot: busy },
            { id: 'main', label: 'Workspace', Icon: LayoutGrid },
          ].map(({ id, label, Icon, dot }) => (
            <button key={id} onClick={() => setMobileTab(id)} aria-current={mobileTab === id ? 'page' : undefined}
              className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] transition-colors active:bg-white/[0.06] ${mobileTab === id ? 'text-accent' : 'text-text-dim'}`}>
              <Icon size={20} />
              <span>{label}</span>
              {dot && <span className="absolute top-2 left-1/2 ml-2 h-2 w-2 rounded-full bg-accent animate-pulse" />}
            </button>
          ))}
        </nav>
      )}
      <EmailConnectModal api={api} open={emailOpen} onClose={() => setEmailOpen(false)} />
      <UmamiConnectModal api={api} open={umamiOpen} onClose={() => setUmamiOpen(false)} />
      <InvideoInstallModal api={api} open={invideoOpen} onClose={() => setInvideoOpen(false)} />
      <AgentProfileModal api={api} agentId={profileAgent} projectPath={active?.projectPath} founderState={founder.enabled ? founder.state : null} onClose={closeProfile} />
      <BlogFormatModal api={api} projectPath={active?.projectPath} open={blogFormatOpen && !!active} onClose={() => setBlogFormatOpen(false)} />
      {/* [FREE-BUILD] Invite dialog and inbox turned off:
      <InviteModal api={api} open={!!invitePath} projectPath={invitePath} onClose={() => setInvitePath(null)} />
      <InvitesInbox open={inboxOpen} invites={invites} onAccept={acceptInvite} onDecline={declineInvite} onClose={() => setInboxOpen(false)} />
      */}
      <SessionModal api={api} open={needsSession || modalOpen} firstLaunch={needsSession} onPick={newSession} onClose={() => setModalOpen(false)} />
      <ConfirmationModal request={confirmReq} onAnswer={answerConfirm} />
      <AnimatePresence>
        {rulesProposal && <RulesProposalModal key={rulesProposal.sessionId + (rulesProposal.taskId || '') + rulesProposal.proposals.map((p) => p.id).join()} request={rulesProposal} onAnswer={answerRules} />}
        {installProposal && installCard(installProposal)}
      </AnimatePresence>
      <AnimatePresence>
      </AnimatePresence>
      <AnimatePresence>
        {cabinetProposal && <CabinetProposalModal key={cabinetProposal.sessionId + (cabinetProposal.taskId || '') + cabinetProposal.agent + cabinetProposal.proposals.map((p) => p.id).join()} request={cabinetProposal} onAnswer={answerCabinet} />}
      </AnimatePresence>
      <TokenWarning
        warnings={tokenWarnings}
        onDismiss={dismissWarning}
        onNewSession={(w) => { dismissWarning(w.id); if (active) newChat(active.projectPath); else setModalOpen(true); }}
        onClearContext={(w) => { dismissWarning(w.id); clearContext(w.sessionId); }}
      />
      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        api={api}
        provider={provider}
        sessionId={activeId}
        projectPath={activeProjectPath}
        onOpenUmami={() => setUmamiOpen(true)}
        onOpenInvideo={() => setInvideoOpen(true)}
        onCleared={() => { setSessions([]); setActiveId(null); setChats({}); setTasks({}); setInstallQueue([]); }}
      />
    </div>
  );
}
