// Visual metadata for each agent. Positions are % of the floor (x, y of desk centre).
//   [docs]   [seo]   [analyze] [github]
//  [flow] [testing] [coding]
//  [idea] [security] [aminDamon] [asking]
export const AGENTS = [
  { id: 'docs', label: 'docs', title: 'Documentation', color: '#f97316', pos: [22, 18], world: [-3.6, -4.2] },
  { id: 'seo', label: 'seo', title: 'SEO Specialist', color: '#10b981', pos: [50, 18], world: [0, -4.2] },
  { id: 'marketing', label: 'marketing', title: 'Marketing', color: '#d946ef', pos: [67, 48], world: [3.6, -4.2] },
  { id: 'video', label: 'video', title: 'Video Producer', color: '#b45309', pos: [56, 64], world: [-1.8, 2.4] },
  { id: 'blog', label: 'blog', title: 'Blog Writer', color: '#f43f5e', pos: [64, 79], world: [7.2, -4.2] },
  { id: 'analyze', label: 'analyze', title: 'Analyst', color: '#3b82f6', pos: [78, 18], world: [-5.4, 2.4] },
  { id: 'github', label: 'github', title: 'Git & GitHub', color: '#e6edf3', pos: [93, 18], world: [1.8, 2.4] },
  { id: 'flow', label: 'flow', title: 'Planner', color: '#3b82f6', pos: [16, 48], world: [-7.2, -4.2] },
  { id: 'testing', label: 'testing', title: 'QA Engineer', color: '#ec4899', pos: [50, 48], world: [1.8, -0.9] },
  { id: 'coding', label: 'coding', title: 'Developer', color: '#3b82f6', pos: [84, 48], world: [-1.8, -0.9] },
  { id: 'idea', label: 'idea', title: 'Innovation', color: '#f59e0b', pos: [12, 79], world: [-5.4, -0.9] },
  { id: 'security', label: 'security', title: 'Security', color: '#f97316', pos: [38, 79], world: [5.4, -0.9] },
  { id: 'asking', label: 'asking', title: 'Quick Answer', color: '#f59e0b', pos: [93, 79], world: [5.4, 2.4] },
  { id: 'aminDamon', label: 'aminDamon', title: 'Director', color: '#f59e0b', pos: [70, 79], scale: 1.1, world: [0, 6.4], yaw: Math.PI }, // up front, facing the team
];
export const AGENT_BY_ID = Object.fromEntries(AGENTS.map((a) => [a.id, a]));

// ── Goal-mode agents ──────────────────────────────────────────────────────────
// aminDamon creates custom agents per chat while a goal runs, so ids are NOT limited to AGENTS above. AGENT_BY_ID only
// knows the built-in ones: components that can meet any agent name (status rows, trail badges, questions, the floor) must
// use agentMeta(id) instead, which also resolves the agents of the active goal (set by App through setDynamicAgents).
const DYNAMIC_PALETTE = ['#f59e0b', '#a3e635', '#fb7185', '#3b82f6', '#facc15', '#34d399', '#60a5fa', '#f97316'];
const DYNAMIC = new Map();

/** Visual metadata for one goal-mode agent definition ({ id, role, model? }). */
export function dynamicAgentMeta(def, index = 0) {
  return { id: def.id, label: def.id, title: def.role || 'Goal agent', color: DYNAMIC_PALETTE[index % DYNAMIC_PALETTE.length], dynamic: true, model: def.model || null };
}

/** Replace the registered goal agents (call with [] when the goal ends: the floor returns to its normal look). */
export function setDynamicAgents(defs) {
  DYNAMIC.clear();
  (Array.isArray(defs) ? defs : []).forEach((d, i) => { if (d && d.id && !AGENT_BY_ID[d.id]) DYNAMIC.set(d.id, dynamicAgentMeta(d, i)); });
}

export const dynamicAgents = () => [...DYNAMIC.values()];

// ── Founder-mode employees ────────────────────────────────────────────────────
// In a Founder-mode project aminDamon hires his own employees (founder-store.js). Their ids never clash with built-in ids.
const FOUNDER = new Map();

/** Replace the founder employees from a founder state ({ enabled, employees, departments }); a classic project clears them. */
export function setFounderAgents(state) {
  FOUNDER.clear();
  if (!state || !state.enabled) return;
  const depts = new Map((state.departments || []).map((d) => [d.id, d]));
  (state.employees || []).forEach((e, i) => {
    const d = depts.get(e.department);
    FOUNDER.set(e.id, { id: e.id, label: e.id, title: e.title || e.role || 'Employee', color: d?.color || DYNAMIC_PALETTE[i % DYNAMIC_PALETTE.length], founder: true, department: d?.name || 'General', reviews: !!e.reviews });
  });
}

export const founderAgents = () => [...FOUNDER.values()];

/** Built-in agent meta, else a founder employee, else the active goal's agent meta, else null. */
export const agentMeta = (id) => AGENT_BY_ID[id] || FOUNDER.get(id) || DYNAMIC.get(id) || null;
