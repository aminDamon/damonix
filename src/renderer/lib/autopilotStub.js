// In-memory stand-in for window.damon.autopilot so Autopilot mode renders in a plain browser (no Electron).
// A sample mission for the UI preview only; the real state comes from src/main/autopilot-store.js through IPC.
const H = 3600 * 1000;
const D = 24 * H;
const states = new Map(); // projectPath -> { on, mission, archive }
const listeners = new Set();
const copy = (v) => JSON.parse(JSON.stringify(v));
const changed = (projectPath) => listeners.forEach((fn) => fn({ projectPath }));

const BRIEF = `# Sales management app

Build a web app for a small shop to manage sales:

- Products with stock, price and categories
- Customers and invoices (PDF export)
- A dashboard with daily/weekly sales and low-stock alerts
- Persian UI (RTL) first, English second

Stack is up to you; keep it simple to run locally.`;

function demoMission() {
  const now = Date.now();
  const startedAt = now - 2.4 * D;
  const run = (id, kind, title, ago, mins, tokens, report, status = 'ok', cap = 400000) => ({
    id, kind, title, sessionId: null, taskId: null, autoTaskId: null, startedAt: now - ago, endedAt: status === 'running' ? null : now - ago + mins * 60000,
    status, error: null, stopReason: null, tokens, cap, costUsd: 0, report,
    live: status === 'running' ? [
      { at: now - 2 * 60000, agent: 'rev', text: 'rev: Review the invoice PDF export (server/pdf.js, src/pages/Invoice.jsx)' },
      { at: now - 9 * 60000, agent: 'builder', text: 'builder finished' },
      { at: now - 21 * 60000, agent: 'builder', text: 'builder: Add PDF export of an invoice with the shop header and RTL layout' },
    ] : [],
  });
  return {
    id: 'msdemo', title: 'Sales management app', brief: BRIEF, briefName: 'sales-app.md', briefRev: 1, briefSeenRev: 1,
    budgetTokens: 6000000, durationHours: 168, power: 'high', maxWeeklyPct: 25, fiveHourGuard: 80, createdAt: startedAt - 0.1 * H, startedAt, endsAt: startedAt + 7 * D,
    status: 'running', resumeTo: null, statusAt: startedAt + H, endReason: null,
    assessment: { at: startedAt, verdict: 'ok', time: 'ok', tokens: 'ok', estimateTokens: 5200000, estimateHours: 40, suggestTokens: null, suggestHours: null, summary: 'The brief fits: a small app from zero, about 5.2M tokens over ~40 working hours.', approach: 'Foundation → design system → products → sales → dashboard → polish.' },
    assessTries: 1, additions: ['Search and filters on every list', 'CSV export of invoices', 'Seed data for a demo shop'],
    schedule: [
      { at: now + 3 * H, title: 'Invoices: PDF polish', goal: 'Finish invoice PDF export and its tests', tokens: 300000, milestone: 'm3' },
      { at: now + 1 * D, title: 'Dashboard charts', goal: 'Daily/weekly sales charts with the design system', tokens: 600000, milestone: 'm4' },
      { at: now + 1.3 * D, title: 'Low-stock alerts', goal: 'Alerts + settings page', tokens: 400000, milestone: 'm4' },
      { at: now + 3 * D, title: 'Hardening', goal: 'Errors, empty states, a11y, RTL checks', tokens: 500000, milestone: 'm5' },
      { at: now + 4 * D, title: 'Handover', goal: 'README, seed data, final checks', tokens: 300000, milestone: 'm5' },
    ],
    plan: '## Phases\n1. **Foundation** — Vite + React + SQLite API, RTL layout.\n2. **Catalog & stock** — products, categories, stock moves.\n3. **Sales** — customers, invoices, PDF export.\n4. **Dashboard** — charts, low-stock alerts.\n5. **Polish** — tests, README, seed data.\n\n**Assumptions:** single shop, one currency (IRR), no online payments.',
    planAt: now - 20 * H,
    milestones: [
      { id: 'm1', title: 'Project skeleton runs (npm run dev)', status: 'done', note: 'Vite + Express + SQLite' },
      { id: 'm2', title: 'Products & stock CRUD', status: 'done', note: '' },
      { id: 'm3', title: 'Customers & invoices with PDF export', status: 'doing', note: 'PDF export left' },
      { id: 'm4', title: 'Sales dashboard and low-stock alerts', status: 'todo', note: '' },
      { id: 'm5', title: 'Tests, README and seed data', status: 'todo', note: '' },
    ],
    progress: 45,
    usage: { total: 1380000, costUsd: 0, weightedUsd: 92 },
    kickoffTries: 1, retryAt: null, autoTaskIds: ['atdemo1'], tasksReleased: false,
    runs: [
      run('r4', 'auto', 'Invoices: PDF export', 0.4 * H, 0, 90000, '', 'running'),
      run('r3', 'auto', 'Customers & invoices', 20 * H, 48, 410000, '## Done\n- Customers list/create/edit (`src/pages/Customers.jsx`)\n- Invoices with line items and totals (`server/routes/invoices.js`)\n\n## Checks\n- `npm test` — 18 passed\n\n## Next\nPDF export of invoices (next session).'),
      run('r2', 'auto', 'Products & stock', 1.4 * D, 55, 520000, '## Done\n- Products, categories and stock moves (API + UI)\n- Low-stock threshold per product\n\n## Checks\n- `npm test` — 11 passed'),
      run('r1', 'kickoff', 'Sales management app', 2.4 * D, 38, 360000, '## Kickoff\nThe folder was empty: started a new app.\n\n- Plan with 5 milestones\n- Hired **builder** (full-stack) and **qa** (reviewer)\n- Scheduled 2 work sessions a day (10:00, 16:00)\n\n## Done in this run\nProject skeleton: Vite + React (RTL), Express + SQLite.'),
    ],
    log: [
      { at: now - 0.4 * H, kind: 'run', text: 'Work session “Customers & invoices” ok (410,000 tokens).' },
      { at: now - 20 * H, kind: 'milestone', text: 'Milestone done: Products & stock CRUD' },
      { at: now - 2.3 * D, kind: 'schedule', text: 'Scheduled work session “Daily build sessions”.' },
      { at: now - 2.3 * D, kind: 'install', text: '📦 Install: skill “frontend-design” installed for builder.' },
      { at: startedAt, kind: 'start', text: 'Mission started: “Sales management app” — 2,000,000 tokens/week for 7 day(s), from sales-app.md.' },
    ],
    final: null, endedAt: null,
  };
}

// A simplified copy of autopilot-store.js paceOf (preview only).
function paceOf(m, now) {
  const budget = m.budgetTokens;
  const used = m.usage.total;
  const target = Math.floor(budget * 0.93);
  const finalReserve = Math.round(Math.max(12000, Math.min(150000, budget * 0.04)));
  const workCap = Math.max(0, target - finalReserve);
  const dur = m.durationHours * H;
  const finalMargin = Math.round(Math.max(600000, Math.min(3 * H, dur * 0.06)));
  const front = dur <= 3 * H ? 0.5 : dur <= D ? 0.3 : dur <= 7 * D ? 0.2 : 0.12;
  const workEnd = m.startedAt ? m.endsAt - finalMargin : null;
  const frac = m.startedAt ? Math.max(0, Math.min(1, (now - m.startedAt) / (workEnd - m.startedAt))) : 0;
  const released = Math.round(workCap * Math.min(1, front + (1 - front) * frac));
  const minStart = Math.round(Math.max(8000, Math.min(100000, budget * 0.02)));
  const cap = m.maxWeeklyPct || null;
  const wUsed = (m.usage.weightedUsd || 0) / 9.4;
  const week = { used: wUsed, source: 'calibrated', confidence: 'medium', crossCheck: wUsed * 1.15, cap, target: cap ? cap * 0.93 : null, work: cap ? cap * 0.89 : null, released: cap ? cap * 0.89 * Math.min(1, front + (1 - front) * frac) : null, ahead: false, exhausted: false };
  const five = { used: 34, resetsAt: now + 2.2 * H, guard: m.fiveHourGuard || null, hold: null, missionPct: 6.5 };
  return { budget, used, left: Math.max(0, budget - used), target, finalReserve, workCap, workLeft: Math.max(0, workCap - used), released, ahead: !!m.startedAt && used + minStart > released, nextAt: null, runCap: Math.round(workCap * 0.2), minStart, started: !!m.startedAt, finalMargin, workEnd, endsAt: m.endsAt, week, five };
}

const of = (p) => { if (!states.has(p)) states.set(p, { projectPath: p, on: false, mission: null, archive: [] }); return states.get(p); };
const view = (p) => {
  if (!states.has(p)) return null;
  const st = copy(of(p));
  if (st.mission) { st.mission.pace = paceOf(st.mission, Date.now()); st.mission.running = st.mission.runs.some((r) => r.status === 'running'); }
  return st;
};
const LIMITS = { BRIEF: 120000, MIN_BUDGET: 100000, MAX_BUDGET: 1000000000, MIN_HOURS: 1, MAX_HOURS: 2160, MIN_PCT: 0.5, MAX_PCT: 100 };

// A sample Claude account reading + calibration (main: usage-calibration.js).
const account = () => {
  const now = Date.now();
  return {
    latest: { at: now - 3 * 60000, five: { used: 34, resetsAt: now + 2.2 * H }, week: { used: 41, resetsAt: now + 3.5 * D } },
    rates: { week: { usdPerPct: 9.4, tokensPerPct: 520000, segments: 6, dropped: 1, confidence: 'medium' }, five: { usdPerPct: 1.1, tokensPerPct: 61000, segments: 9, dropped: 0, confidence: 'high' } },
    lastTry: now - 3 * 60000, error: null, counts: { week: 7, five: 9 },
  };
};

// The advisor chat (main: autopilot-advisor.js): canned answers for the preview.
const advisorStates = new Map();
const advisorListeners = new Set();
const ADVISOR_MODELS = [{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }, { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }];
const advOf = (p) => { if (!advisorStates.has(p)) advisorStates.set(p, { model: null, messages: [], busy: null }); return advisorStates.get(p); };
const advView = (p) => { const a = advOf(p); return { ...copy(a), defaultModel: 'claude-sonnet-5-5', models: ADVISOR_MODELS }; };
const SAMPLE_BRIEF = '# Sales management app\n\n> **Instructions for Autopilot:** MVP only; Persian UI (RTL) first; commit after each phase.\n\n## Goal\nA local web app for a small shop to manage sales.\n\n## Scope (MVP)\n- Products, stock, categories\n- Customers and invoices (PDF)\n- Daily/weekly sales dashboard\n\n## Out of scope\nOnline payments, multi-shop.\n';
function createAdvisorStub() {
  const changedA = (p) => advisorListeners.forEach((fn) => fn({ projectPath: p }));
  return {
    get: async (p) => ({ ok: true, advisor: advView(p) }),
    send: async (p, msg) => {
      const a = advOf(p);
      a.messages.push({ id: `u${Date.now()}`, role: 'user', text: msg.text || `(attached ${msg.attachment?.name})`, at: Date.now(), ...(msg.attachment ? { attachment: { name: msg.attachment.name, chars: msg.attachment.text.length } } : {}) });
      a.busy = { since: Date.now() };
      changedA(p);
      await new Promise((r) => setTimeout(r, 1200));
      a.busy = null;
      a.messages.push({
        id: `a${Date.now()}`, role: 'assistant', at: Date.now(), model: a.model || 'claude-sonnet-5-5',
        text: 'This is the browser preview, so this answer is a sample.\n\nFor a small app from zero I would plan **about 4M tokens over 3 days at medium power**: the foundation and design system first, then one slice per feature. Here is a mission file you can apply:',
        proposal: { title: 'Sales management app', budgetTokens: 4000000, durationHours: 72, power: 'medium', maxWeeklyPct: 6, brief: SAMPLE_BRIEF, briefName: 'sales-app.md' },
      });
      changedA(p);
      return { ok: true, advisor: advView(p) };
    },
    setModel: async (p, model) => { advOf(p).model = model || null; changedA(p); return { ok: true, advisor: advView(p) }; },
    reset: async (p) => { advOf(p).messages = []; changedA(p); return { ok: true, advisor: advView(p) }; },
    apply: async (p, id, target) => {
      const m = advOf(p).messages.find((x) => x.id === id);
      if (!m?.proposal) return { ok: false, error: 'No proposal.' };
      m.applied = { how: target, at: Date.now() };
      if (target === 'mission') { const st = of(p); if (st.mission) Object.assign(st.mission, m.proposal); changed(p); }
      changedA(p);
      return { ok: true, proposal: m.proposal, advisor: advView(p) };
    },
    save: async () => ({ ok: false, error: 'Saving files is not available in the browser preview.' }),
    onChanged: (cb) => { advisorListeners.add(cb); return () => advisorListeners.delete(cb); },
  };
}

export function createAutopilotStub() {
  return {
    get: async (p) => ({ ok: true, state: view(p), limits: LIMITS, account: account() }),
    refreshAccount: async () => ({ ok: true, account: account() }),
    advisor: createAdvisorStub(),
    start: async (p, m) => {
      const st = of(p);
      const now = Date.now();
      const demo = demoMission();
      // The preview shows the "your decision" step: a sample assessment that finds the time too short.
      st.mission = {
        ...demo, id: `ms${now}`, title: m.title || demo.title, brief: m.brief, briefName: m.briefName, budgetTokens: m.budgetTokens, durationHours: m.durationHours, power: m.power || 'medium', maxWeeklyPct: m.maxWeeklyPct || null, fiveHourGuard: m.fiveHourGuard ?? 80,
        createdAt: now, startedAt: null, endsAt: null, status: 'review', plan: '', milestones: [], progress: 0, additions: [], schedule: [],
        assessment: { at: now, verdict: 'adjust', time: 'too_little', tokens: 'ok', estimateTokens: Math.round(m.budgetTokens * 0.8), estimateHours: Math.max(m.durationHours * 2, 6), suggestTokens: null, suggestHours: Math.max(m.durationHours * 2, 6), summary: 'Sample assessment of the browser preview: the work fits the tokens but needs more time.', approach: '' },
        usage: { total: 42000, costUsd: 0, weightedUsd: 1.2 }, runs: [{ id: 'ra', kind: 'assess', title: '', sessionId: null, taskId: null, autoTaskId: null, startedAt: now - 180000, endedAt: now, status: 'ok', error: null, stopReason: null, tokens: 42000, cap: 100000, costUsd: 0, report: 'Sample assessment.', live: [] }],
        log: [{ at: now, kind: 'start', text: `Mission created: “${m.title || demo.title}”.` }],
      };
      changed(p);
      return { ok: true, state: view(p) };
    },
    update: async (p, patch) => { const m = of(p).mission; if (m) Object.assign(m, patch); changed(p); return { ok: true, state: view(p) }; },
    control: async (p, action, opts) => {
      const m = of(p).mission;
      if (!m) return { ok: false, error: 'No mission.' };
      if (action === 'pause') m.status = 'paused';
      else if (action === 'resume') m.status = m.startedAt ? 'running' : 'review';
      else if (action === 'accept') { m.startedAt = Date.now(); m.endsAt = m.startedAt + m.durationHours * H; m.status = 'kickoff'; }
      else if (action === 'reassess') m.status = 'assessing';
      else if (action === 'extend') { m.endsAt = Date.now() + (Number(opts?.hours) || 24) * H; m.status = 'running'; m.endReason = null; m.final = null; m.timeUp = null; }
      else if (action === 'stop') { m.status = 'stopped'; m.endedAt = Date.now(); m.endReason = 'stopped by the user'; }
      else if (action === 'finish') { m.status = 'completed'; m.endedAt = Date.now(); m.endReason = 'finished early by the user'; m.final = { at: Date.now(), report: '## Summary\nThis is the sample final report of the browser preview. In the desktop app aminDamon writes it from every run report.' }; }
      changed(p);
      return { ok: true, state: view(p) };
    },
    exportReport: async () => ({ ok: false, error: 'Not available in the browser preview.' }),
    onChanged: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
  };
}

/** Wrap the founder stub so its 3-way setMode(projectPath, enabled, mode) also turns the sample Autopilot on/off. */
export function wrapFounderStub(founder) {
  const setMode = founder.setMode;
  return {
    ...founder,
    setMode: async (p, enabled, mode) => {
      const st = of(p);
      st.on = mode === 'autopilot';
      if (st.on && !st.mission) st.mission = demoMission();
      changed(p);
      return setMode(p, enabled);
    },
  };
}
