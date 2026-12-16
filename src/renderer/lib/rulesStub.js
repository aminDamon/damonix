// In-memory stand-in for window.damon.rules so the Rules UI works in a plain browser (no Electron).
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const cleanName = (v) => {
  const n = String(v || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/\.md$/i, '').trim().slice(0, 77);
  return n ? `${n}.md` : '';
};

export function createRulesStub() {
  const now = Date.now();
  let global = [{ id: uid(), name: 'Coding style.md', body: '# Coding style\n\n- Prefer small functions\n- No new dependencies without asking\n', createdBy: 'user', createdAt: now, updatedAt: now }];
  const project = {};
  const bucket = (scope, p) => (scope === 'global' ? global : (project[p] = project[p] || []));
  const view = (p) => {
    const s = (l, scope) => [...l].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ ...r, scope }));
    return { global: s(global, 'global'), project: s(project[p] || [], 'project') };
  };
  return {
    list: async (p) => view(p),
    mutate: async ({ projectPath, action, scope, id, data = {} }) => {
      const list = bucket(scope, projectPath);
      let result = null;
      if (action === 'create') {
        const name = cleanName(data.name);
        if (!name) return { ok: false, error: 'A rule needs a name.' };
        if (list.some((r) => r.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `A rule named “${name}” already exists in this scope.` };
        result = { id: uid(), name, body: String(data.body || ''), createdBy: 'user', createdAt: Date.now(), updatedAt: Date.now() };
        list.push(result);
      } else if (action === 'update') {
        const r = list.find((x) => x.id === id);
        if (!r) return { ok: false, error: 'Rule not found.' };
        if (data.name != null) {
          const name = cleanName(data.name);
          if (!name) return { ok: false, error: 'A rule needs a name.' };
          if (list.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `A rule named “${name}” already exists in this scope.` };
          r.name = name;
        }
        if (data.body != null) r.body = String(data.body);
        r.updatedAt = Date.now();
        result = r;
      } else if (action === 'delete') {
        const i = list.findIndex((x) => x.id === id);
        if (i >= 0) list.splice(i, 1);
        result = i >= 0;
      }
      return { ok: !!result, result: result && result.id ? { ...result, scope } : result, rules: view(projectPath) };
    },
    answer: async () => ({ ok: true }),
    onProposals: () => () => {},
    onChanged: () => () => {},
  };
}
