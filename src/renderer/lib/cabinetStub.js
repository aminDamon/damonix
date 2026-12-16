// In-memory stand-in for window.damon.cabinet so the cabinet can be developed/tested in a plain browser
// (no Electron). Mirrors the main-process CabinetStore semantics for the user's own edits.
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const now = Date.now();
const PRI = ["low", "normal", "high"];
const pick = (o) => { const r = {}; if ("description" in o) r.description = String(o.description || "").slice(0, 2000); if ("priority" in o) r.priority = PRI.includes(o.priority) ? o.priority : "normal"; if ("tags" in o) r.tags = (Array.isArray(o.tags) ? o.tags : String(o.tags || "").split(",")).map((t) => String(t).trim().replace(/^#/, "")).filter(Boolean).slice(0, 10); return r; };
const item = (text, extra = {}) => ({ id: uid(), text, done: false, doneAt: null, dueAt: null, assign: null, description: "", priority: "normal", tags: [], ...extra });
const qaItem = (text, extra = {}) => ({ id: uid(), text, done: false, doneAt: null, description: "", image: "", priority: "normal", ...extra });
const qaPick = (o) => { const r = {}; if ("description" in o) r.description = String(o.description || "").slice(0, 2000); if ("priority" in o) r.priority = PRI.includes(o.priority) ? o.priority : "normal"; if ("image" in o) r.image = String(o.image || ""); return r; };
const articleMeta =(body, raw) => {
  let parsed = {};
  try { const v = JSON.parse(body); if (v && typeof v === "object" && !Array.isArray(v)) parsed = v; } catch { /* not JSON */ }
  const s = { ...parsed, ...(raw || {}) };
  const wc = Number(s.wordCount);
  return { slug: String(s.slug || "").slice(0, 100), metaDescription: String(s.metaDescription || "").slice(0, 160), keywords: (Array.isArray(s.keywords) ? s.keywords : []).map((k) => String(k).trim()).filter(Boolean).slice(0, 20), wordCount: Number.isFinite(wc) && wc >= 0 ? Math.floor(wc) : 0 };
};

export function createCabinetStub() {
  let docs = [
    { id: uid(), kind: 'checklist', title: 'Pre-launch checklist', body: '', createdBy: 'aminDamon', createdAt: now - 864e5, updatedAt: now - 36e5,
      items: [item('Verify robots.txt and sitemap.xml'), item('Run Lighthouse on the landing page', { done: true, doneAt: now - 5e6 }), item('Rotate the production API keys', { dueAt: now + 864e5 }), item('Write the rollback plan')] },
    { id: uid(), kind: 'qa', title: 'Reported problems', body: '', createdBy: 'user', createdAt: now - 2e6, updatedAt: now - 2e6,
      items: [qaItem('Login button does nothing on Safari', { priority: 'high', description: 'Clicking Sign in shows no error.' }), qaItem('Footer link is misaligned')] },
    { id: uid(), kind: 'note', title: 'Architecture decisions', attachments: [{ id: uid(), name: 'README.md', rel: 'README.md', addedAt: now }], body: '## Why Electron + Claude CLI\n\n- Each agent is a **persistent process**\n- Hand-offs always go through `aminDamon`\n\n> Revisit the context-recycling threshold after the next release.\n\n```js\nconst LOOP = { FREE_PASSES: 1, EXTRA_PASSES_AFTER_CONFIRM: 2 };\n```\n', items: [], createdBy: 'docs', createdAt: now - 5e8, updatedAt: now - 3e8 },
    { id: uid(), kind: 'article', title: 'Sample article', items: [], attachments: [], createdBy: 'blog', createdAt: now - 4e6, updatedAt: now - 4e6,
      body: JSON.stringify({ title: 'Sample article', slug: 'sample-article', metaDescription: 'A short demo article.', body: '# Sample\n\nHello **world**.', keywords: ['demo'], wordCount: 3 }),
      articleMeta: { slug: 'sample-article', metaDescription: 'A short demo article.', keywords: ['demo'], wordCount: 3 } },
  ];
  const sorted = () => [...docs].sort((a, b) => b.updatedAt - a.updatedAt);
  const touch = (id, fn) => { let hit = null; docs = docs.map((d) => { if (d.id !== id) return d; hit = { ...d, items: d.items.map((i) => ({ ...i })) }; fn(hit); hit.updatedAt = Date.now(); return hit; }); return hit; };
  return {
    list: async () => sorted(),
    mutate: async ({ action, docId, itemId, data = {} }) => {
      let result = null;
      if (action === 'createDoc') {
        result = { id: uid(), kind: data.kind || 'note', title: data.title || 'Untitled', body: data.body || '', items: (data.items || []).map((i) => (data.kind === 'qa' ? qaItem(i.text || i, typeof i === "object" ? qaPick(i) : {}) : item(i.text || i, typeof i === "object" ? pick(i) : {}))), attachments: [], createdBy: 'user', createdAt: Date.now(), updatedAt: Date.now() };
        if (result.kind === 'article') { result.items = []; result.body = String(result.body).slice(0, 200 * 1024); result.articleMeta = articleMeta(result.body, data.articleMeta); }
        docs = [...docs, result];
      } else if (action === 'updateDoc') result = touch(docId, (d) => { if (data.title != null) d.title = data.title || d.title; if (data.body != null) { d.body = d.kind === 'article' ? String(data.body).slice(0, 200 * 1024) : data.body; if (d.kind === 'article') d.articleMeta = articleMeta(d.body, d.articleMeta); } });
      else if (action === 'deleteDoc') { docs = docs.filter((d) => d.id !== docId); result = true; }
      else if (action === 'addItem') result = touch(docId, (d) => { if (d.kind === 'qa') { if (data.text) d.items.push(qaItem(data.text, qaPick(data))); return; } if (d.kind !== 'note' && d.kind !== 'article' && data.text) d.items.push(item(data.text, { dueAt: data.dueAt || null, ...pick(data) })); });
      else if (action === 'updateItem') result = touch(docId, (d) => {
        const it = d.items.find((i) => i.id === itemId);
        if (!it) return;
        if (data.text != null) it.text = data.text || it.text;
        if (data.done != null) { it.done = !!data.done; it.doneAt = it.done ? Date.now() : null; }
        if (d.kind === 'qa') { Object.assign(it, qaPick(data)); return; }
        if ('dueAt' in data) it.dueAt = data.dueAt || null;
        Object.assign(it, pick(data));
        if ('assign' in data) it.assign = data.assign;
      });
      else if (action === 'addAttachment') result = touch(docId, (d) => { const rel = String(data.rel || '').replace(/^\.\//, ''); if (d.kind !== 'note' || !rel || rel.split('/').includes('..') || rel.startsWith('/')) return; d.attachments = d.attachments || []; if (d.attachments.length < 20 && !d.attachments.some((a) => a.rel.toLowerCase() === rel.toLowerCase())) d.attachments.push({ id: uid(), name: data.name || rel.split('/').pop(), rel, addedAt: Date.now() }); });
      else if (action === 'removeAttachment') result = touch(docId, (d) => { d.attachments = (d.attachments || []).filter((a) => a.id !== data.attachmentId); });
      else if (action === 'deleteItem') result = touch(docId, (d) => { d.items = d.items.filter((i) => i.id !== itemId); });
      return { ok: !!result, result, docs: sorted() };
    },
    answer: async () => ({ ok: true }),
    onProposals: () => () => {},
    onChanged: () => () => {},
  };
}
