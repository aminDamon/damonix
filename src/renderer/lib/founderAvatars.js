// Founder mode 3D: turns an employee's avatar (chosen by aminDamon from src/shared/avatar-templates.json) into an AgentDesk
// "look", and lays out aminDamon's company on the 3D floor (departments as contiguous blocks of desks).
import AVATARS from '../../shared/avatar-templates.json';

const TYPE = { a: { p: -0.5, e: -0.95 }, b: { p: -0.5, e: -0.95 } };
const POSES = {
  typing: TYPE,
  sketching: { a: { p: -0.45, e: -0.95 }, b: { p: -1.0, e: -1.6 } },
  crossed: { a: { p: -0.4, e: -1.95, y: 1.15 }, b: { p: -0.55, e: -1.95, y: -1.15 } },
  guard: { a: { p: -0.42, e: -0.9, r: 0.05 }, b: { p: -0.42, e: -0.9, r: -0.05 } },
};
const ACCESSORY_KEYS = ['glasses', 'headphones', 'hood', 'tie', 'earpiece', 'stripes'];

/** AgentDesk look for one avatar ({ template, skin, hair, hairStyle, outfit, accessories }). Unknown values fall back safely. */
export function lookFromAvatar(avatar = {}) {
  const t = AVATARS.templates[avatar?.template] || AVATARS.templates.engineer;
  const look = {
    skin: AVATARS.skins[avatar?.skin] || AVATARS.skins.medium,
    hair: AVATARS.hairColors[avatar?.hair] || AVATARS.hairColors.dark,
    cloth: AVATARS.outfits[avatar?.outfit] || t.outfit,
    pants: t.pants,
    style: AVATARS.hairStyles.includes(avatar?.hairStyle) ? avatar.hairStyle : t.style,
    lean: t.lean,
    build: t.build,
    arms: POSES[t.pose] || TYPE,
    monitors: t.monitors,
    crossed: !!t.crossed,
  };
  for (const k of ACCESSORY_KEYS) look[k] = !!t[k] || (Array.isArray(avatar?.accessories) && avatar.accessories.includes(k));
  return look;
}

// Desk slots on the 3D floor (same grid as the classic team), filled row by row; aminDamon keeps his platform up front.
const COLS = [-7.2, -5.4, -3.6, -1.8, 0, 1.8, 3.6, 5.4, 7.2];
const ROWS = [-4.2, -0.9, 2.4];
const EXTRA_ROWS = [-5.9]; // only used past 27 employees (the store caps the company at 24)
const CACHE = new Map(); // employee id -> { key, agent }
const AMIN = { id: 'aminDamon', label: 'aminDamon', title: 'Founder & CEO', color: '#f59e0b', pos: [70, 79], scale: 1.1, world: [0, 6.4], yaw: Math.PI };

/**
 * 3D agents of a founder company: aminDamon + one desk per employee, grouped by department (a department never splits
 * between two non-adjacent places: departments are laid out one after another along the rows).
 */
export function founder3dAgents(state) {
  const depts = state?.departments || [];
  const deptById = new Map(depts.map((d) => [d.id, d]));
  const ordered = [];
  for (const d of depts) ordered.push(...(state.employees || []).filter((e) => e.department === d.id));
  ordered.push(...(state?.employees || []).filter((e) => !deptById.has(e.department)));
  const slots = [...ROWS, ...EXTRA_ROWS].flatMap((z) => COLS.map((x) => [x, z]));
  const agents = ordered.slice(0, slots.length).map((e, i) => {
    const d = deptById.get(e.department);
    const key = JSON.stringify([e.id, e.title, d?.color, d?.name, slots[i], e.avatar]);
    // Same object while nothing visible changed: AgentDesk builds materials per agent object (useMemo on `agent`).
    if (CACHE.has(e.id) && CACHE.get(e.id).key === key) return CACHE.get(e.id).agent;
    const agent = {
      id: e.id, label: e.id, title: e.title, color: d?.color || '#f59e0b',
      world: slots[i], founder: true, department: d?.name || 'General', look: lookFromAvatar(e.avatar),
    };
    CACHE.set(e.id, { key, agent });
    return agent;
  });
  return [AMIN, ...agents];
}

/** Floor labels: one per department, placed in front of its first desk. */
export function departmentLabels(agents) {
  const seen = new Map();
  for (const a of agents) if (a.founder && !seen.has(a.department)) seen.set(a.department, { name: a.department, color: a.color, world: a.world });
  return [...seen.values()];
}

export { AVATARS };
