// In-memory stand-in for window.damon.founder so Founder mode renders in a plain browser (no Electron).
// Sample company for the UI preview only; the real state comes from src/main/founder-store.js through IPC.
const now = Date.now();
const H = 3600 * 1000;

function demoState(projectPath) {
  const mem = (kind, text, weight = 1, ageH = 2) => ({ id: `m${Math.random().toString(36).slice(2, 8)}`, kind, text, weight, createdAt: now - ageH * H * 3, updatedAt: now - ageH * H });
  const emp = (id, title, role, department, tools, extra = {}) => ({
    id, title, role, department, tools, prompt: `You are ${title}. ${role}. (browser preview: sample job description)`, model: 'claude-sonnet-5', effort: 'medium',
    reviews: false, cabinet: null, skills: [], mcp: [], hiredAt: now - 30 * H, updatedAt: now - 3 * H, rev: 1, explain: null,
    memory: [], stats: { tasks: 0, ok: 0, failed: 0, approved: 0, changesRequested: 0, lastTaskAt: null }, ...extra,
  });
  return {
    projectPath, enabled: false, createdAt: now - 40 * H, updatedAt: now,
    departments: [
      { id: 'engineering', name: 'Engineering', description: 'Builds the product', color: '#3b82f6', createdAt: now - 30 * H },
      { id: 'quality', name: 'Quality', description: 'Keeps it working', color: '#10b981', createdAt: now - 20 * H },
      { id: 'growth', name: 'Growth', description: 'Brings users in', color: '#d946ef', createdAt: now - 5 * H },
    ],
    employees: [
      emp('frontend', 'Frontend developer', 'Builds the React screens and keeps the design system consistent', 'engineering', ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'], {
        avatar: { template: 'engineer', skin: 'medium', hair: 'black', hairStyle: 'messy', outfit: 'navy', accessories: ['headphones'] },
        skills: ['frontend-design', 'react-conventions'],
        memory: [mem('preference', 'The user wants every screen RTL-ready with Persian copy first.', 4), mem('pitfall', 'Tailwind dark mode uses the class strategy: never rely on media queries.', 2), mem('fact', 'Shared UI primitives live in src/renderer/components/ui.')],
        stats: { tasks: 9, ok: 8, failed: 1, approved: 6, changesRequested: 2, lastTaskAt: now - 2 * H },
      }),
      emp('backend', 'Backend engineer', 'Owns the API, the database schema and the deploy scripts', 'engineering', ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'], {
        avatar: { template: 'operator', skin: 'tan', hair: 'dark', outfit: 'slate', accessories: [] },
        mcp: ['postgres'], memory: [mem('decision', 'Payments go through Zibal; no other gateway.', 3)], stats: { tasks: 5, ok: 5, failed: 0, approved: 4, changesRequested: 1, lastTaskAt: now - 6 * H },
      }),
      emp('reviewer', 'Code reviewer', 'Reviews every change for bugs, security and regressions', 'quality', ['Read', 'Grep', 'Glob'], { avatar: { template: 'reviewer', skin: 'light', hair: 'gray', outfit: 'green', accessories: ['glasses'] }, reviews: true, stats: { tasks: 7, ok: 7, failed: 0, approved: 0, changesRequested: 0, lastTaskAt: now - 2 * H } }),
      emp('copywriter', 'Persian copywriter', 'Writes landing copy, emails and social posts in the brand voice', 'growth', ['Read', 'Write', 'WebSearch'], { avatar: { template: 'writer', skin: 'olive', hair: 'auburn', hairStyle: 'bun', outfit: 'berry', accessories: ['glasses'] }, memory: [mem('preference', 'Brand voice: friendly, short sentences, no English loanwords.', 2)] }),
    ],
    alumni: [{ id: 'planner', title: 'Planner', role: 'Wrote plans', department: 'engineering', firedAt: now - 10 * H, reason: 'aminDamon plans himself now' }],
    director: {
      brief: 'A Persian e-commerce shop (Next.js + Postgres) for handmade goods. Payments through Zibal, deployed on a VPS with pm2. The user is the founder, prefers short answers in Persian and wants mobile-first, RTL-ready screens. Current focus: checkout and the launch campaign.',
      memory: [mem('preference', 'The user wants short answers in Persian.', 5), mem('direction', 'Launch is planned for next month; marketing pages come after checkout.', 2), mem('decision', 'Postgres over MongoDB (decided in week one).', 3), mem('pitfall', 'The VPS has 1 GB RAM: builds must run locally, not on the server.', 2)],
      tasks: 14, lastReflectTask: 12, reflections: 2, rev: 6,
    },
    actions: [{ id: 'a1', text: 'Create a Zibal merchant key and put it in .env.local as ZIBAL_MERCHANT.', employee: 'backend', status: 'open', createdAt: now - 1 * H, closedAt: null, note: '' }],
    log: [
      { at: now - 0.2 * H, op: 'reflect', text: 'aminDamon reflected on the project and consolidated the team\'s memory.', by: 'aminDamon' },
      { at: now - 1 * H, op: 'ask_user', text: 'Asked the user: Create a Zibal merchant key…', by: 'aminDamon' },
      { at: now - 5 * H, op: 'hire', text: 'Hired copywriter (Persian copywriter) in Growth — launch campaign needs copy.', by: 'aminDamon' },
      { at: now - 5 * H, op: 'dept_add', text: 'Department “Growth” created.', by: 'aminDamon' },
      { at: now - 10 * H, op: 'fire', text: 'Let planner (Planner) go — aminDamon plans himself now.', by: 'aminDamon' },
      { at: now - 20 * H, op: 'skill_write', text: 'Wrote skill “react-conventions” for frontend.', by: 'aminDamon' },
    ],
  };
}

export function createFounderStub() {
  const states = new Map();
  const listeners = new Set();
  const of = (p) => { if (!states.has(p)) states.set(p, demoState(p)); return states.get(p); };
  const changed = (projectPath) => listeners.forEach((fn) => fn({ projectPath }));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const copy = (v) => JSON.parse(JSON.stringify(v));
  return {
    get: async (p) => ({ ok: true, state: states.has(p) ? copy(of(p)) : null, limits: { EMPLOYEES: 24, DIRECTOR_MEMORY: 60, EMPLOYEE_MEMORY: 30 } }),
    setMode: async (p, enabled) => { of(p).enabled = !!enabled; changed(p); return { ok: true, state: copy(of(p)) }; },
    explain: async (p, agentId, lang) => {
      await wait(900);
      const e = of(p).employees.find((x) => x.id === agentId);
      const who = e ? `${e.id}، ${e.title}` : agentId;
      const text = lang === 'fa'
        ? `سلام، من ${who} هستم.\nاین متن نمونه‌ی پیش‌نمایش مرورگر است.\nدر اپ دسکتاپ، خودم را از روی نقش، ابزارها، اسکیل‌ها و چیزهایی که در این پروژه یاد گرفته‌ام معرفی می‌کنم.\n${(e?.memory || []).map((m) => `• ${m.text}`).join('\n')}`
        : `Hi, I am ${who}.\nThis is sample text in the browser preview.\nIn the desktop app I introduce myself from my role, tools, skills and what I have learned in this project.\n${(e?.memory || []).map((m) => `• ${m.text}`).join('\n')}`;
      return { ok: true, text, cached: false, at: Date.now() };
    },
    reflect: async (p) => { await wait(800); const st = of(p); st.director.reflections++; st.log.unshift({ at: Date.now(), op: 'reflect', text: 'aminDamon reflected on the project and consolidated the team\'s memory.', by: 'aminDamon' }); changed(p); return { ok: true, message: 'Memory consolidated.' }; },
    action: async (p, id, status) => { const a = of(p).actions.find((x) => x.id === id); if (a) { a.status = status; a.closedAt = Date.now(); } changed(p); return { ok: true, action: a }; },
    fire: async (p, id) => { const st = of(p); const e = st.employees.find((x) => x.id === id); st.employees = st.employees.filter((x) => x.id !== id); if (e) st.alumni.unshift({ id, title: e.title, firedAt: Date.now(), reason: 'let go by the user' }); changed(p); return { ok: true }; },
    forget: async (p, employeeId, memoryId) => { const st = of(p); const owner = employeeId ? st.employees.find((x) => x.id === employeeId) : st.director; if (owner) owner.memory = owner.memory.filter((m) => m.id !== memoryId); changed(p); return { ok: true }; },
    card: async (p, id) => {
      const st = of(p);
      const e = st.employees.find((x) => x.id === id);
      if (!e) return { ok: false, error: 'Unknown employee.' };
      return { ok: true, employee: copy(e), department: st.departments.find((d) => d.id === e.department) || null, skills: e.skills.map((name) => ({ name, title: name, description: 'Sample skill (browser preview).' })), mcp: e.mcp };
    },
    onChanged: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
  };
}
