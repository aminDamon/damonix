const { v4: uuid } = require('uuid');
const { createRuntime, transaction } = require('./storage');
const { LocalCabinetBackend, ServerCabinetBackend } = require('./storage/backends');

// 'qa' = user-only bug/problem reports. Agents can neither read, propose nor apply anything on them.
const KINDS = ['checklist', 'qa', 'note', 'article'];
const AGENT_KINDS = ['checklist', 'note', 'article'];
const OPS = ['add', 'update', 'delete'];
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const ARTICLE_BODY_MAX = 200 * 1024;
const bodyMax = (kind) => (kind === 'article' ? ARTICLE_BODY_MAX : 20000);

/**
 * Article docs keep the BLOG_ARTICLE JSON (as a string) in `body` and a small `articleMeta`
 * { slug, metaDescription, keywords[], wordCount } next to it. Missing meta fields are derived from the body JSON.
 */
function cleanArticleMeta(raw, body) {
  let parsed = null;
  try { const v = JSON.parse(body); if (v && typeof v === 'object' && !Array.isArray(v)) parsed = v; } catch { /* body is not JSON */ }
  const src = { ...(parsed || {}), ...(raw && typeof raw === 'object' ? raw : {}) };
  const kw = Array.isArray(src.keywords) ? src.keywords : [];
  const keywords = [];
  for (const k of kw) {
    const t = clip(k, 60).trim();
    if (t && !keywords.some((x) => x.toLowerCase() === t.toLowerCase())) keywords.push(t);
    if (keywords.length >= 20) break;
  }
  const wc = Number(src.wordCount);
  return {
    slug: clip(src.slug, 100).trim(),
    metaDescription: clip(src.metaDescription, 160).trim(),
    keywords,
    wordCount: Number.isFinite(wc) && wc >= 0 ? Math.floor(wc) : 0,
  };
}
const toMs = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(n) ? n : null;
};
const norm = (s) => String(s || '').trim().toLowerCase().replace(/[_\-\s]+/g, ' ');

const PRIORITIES = ['low', 'normal', 'high'];

function cleanTags(v) {
  const src = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const out = [];
  for (const t of src) {
    const tag = clip(t, 30).trim().replace(/^#/, '').trim();
    if (tag && !out.some((x) => x.toLowerCase() === tag.toLowerCase())) out.push(tag);
    if (out.length >= 10) break;
  }
  return out;
}

/** Sanitize only the optional extra fields that are present in `o` (description / priority / tags). */
function cleanItemFields(o) {
  const r = {};
  if (!o || typeof o !== 'object') return r;
  if ('description' in o) r.description = clip(o.description, 2000).trim();
  if ('priority' in o) r.priority = PRIORITIES.includes(o.priority) ? o.priority : 'normal';
  if ('tags' in o) r.tags = cleanTags(o.tags);
  return r;
}

/** Build a full, safe item (always has description/priority/tags). Returns null when text is empty. */
function normalizeItem(it) {
  const o = typeof it === 'string' ? { text: it } : it || {};
  const text = clip(o.text, 500).trim();
  if (!text) return null;
  return {
    id: uuid(), text, done: !!o.done, doneAt: o.done ? Date.now() : null, dueAt: toMs(o.dueAt), assign: null,
    description: '', priority: 'normal', tags: [],
    ...cleanItemFields(o),
  };
}

function cleanItems(arr) {
  return (Array.isArray(arr) ? arr : []).slice(0, 100).map(normalizeItem).filter(Boolean);
}

const IMG_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
/** Project-relative image path ('' when missing/invalid). Existence/containment is checked by fs-guard in the IPC layer. */
function cleanImage(v) {
  const rel = clip(v, 1024).split(String.fromCharCode(92)).join('/').replace(/^\.\//, '').trim();
  if (!rel || rel.includes(String.fromCharCode(0)) || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return '';
  if (rel.split('/').some((seg) => seg === '..' || seg === '') || !IMG_RE.test(rel)) return '';
  return rel;
}

/** QA item = { id, text (title), description, image (rel|''), done, doneAt, priority }. No tags, due date or assignment. */
function cleanQaFields(o) {
  const r = {};
  if (!o || typeof o !== 'object') return r;
  if ('description' in o) r.description = clip(o.description, 2000).trim();
  if ('priority' in o) r.priority = PRIORITIES.includes(o.priority) ? o.priority : 'normal';
  if ('image' in o) r.image = cleanImage(o.image);
  return r;
}
function normalizeQaItem(it) {
  const o = typeof it === 'string' ? { text: it } : it || {};
  const text = clip(o.text, 500).trim();
  if (!text) return null;
  return { id: uuid(), text, done: !!o.done, doneAt: o.done ? Date.now() : null, description: '', image: '', priority: 'normal', ...cleanQaFields(o) };
}
function cleanQaItems(arr) {
  return (Array.isArray(arr) ? arr : []).slice(0, 200).map(normalizeQaItem).filter(Boolean);
}

/** Item shape inside agent proposals (no id/done state). */
function proposalItem(i) {
  if (typeof i === 'string') return { text: clip(i, 500) };
  return { text: clip(i && i.text, 500), dueAt: toMs(i && i.dueAt), ...cleanItemFields(i) };
}

/** One "editItems" entry of an agent proposal: the item key plus only the fields to change. Null when nothing changes. */
function editItem(e) {
  if (!e || typeof e !== 'object') return null;
  const item = clip(e.item ?? e.id ?? e.match, 500).trim();
  if (!item) return null;
  const out = { item };
  if (typeof e.text === 'string' && e.text.trim()) out.text = clip(e.text, 500).trim();
  if ('dueAt' in e) out.dueAt = toMs(e.dueAt);
  Object.assign(out, cleanItemFields(e));
  return Object.keys(out).length > 1 ? out : null;
}

const MAX_ATTACHMENTS = 20;

/**
 * Attachment = a reference to a file inside the project: { id, name, rel (posix, project-relative), addedAt }.
 * Only the path is validated syntactically here; existence/containment is checked by fs-guard in the IPC layer.
 * Returns null for anything that is not a plain relative path.
 */
function normalizeAttachment(a) {
  const o = typeof a === 'string' ? { rel: a } : a || {};
  const rel = clip(o.rel, 1024).split(String.fromCharCode(92)).join('/').replace(/^\.\//, '').trim();
  if (!rel || rel.includes(String.fromCharCode(0)) || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return null;
  if (rel.split('/').some((seg) => seg === '..' || seg === '')) return null;
  const name = clip(o.name, 200).trim() || rel.split('/').pop();
  return { id: uuid(), name, rel, addedAt: Date.now() };
}

function cleanAttachments(arr) {
  const out = [];
  for (const a of Array.isArray(arr) ? arr : []) {
    const att = normalizeAttachment(a);
    if (att && !out.some((x) => x.rel.toLowerCase() === att.rel.toLowerCase())) out.push(att);
    if (out.length >= MAX_ATTACHMENTS) break;
  }
  return out;
}

function cleanDoc(raw, by) {
  const r = raw && typeof raw === 'object' ? raw : {};
  // Only the user may create QA docs; any other author gets a checklist instead.
  const isQa = r.kind === 'qa' && by === 'user';
  const items = isQa ? cleanQaItems(r.items) : cleanItems(r.items);
  let kind = isQa ? 'qa' : AGENT_KINDS.includes(r.kind) ? r.kind : items.length ? 'checklist' : 'note';
  if (kind === 'note' && items.length) kind = 'checklist';
  const now = Date.now();
  const body = clip(r.body, bodyMax(kind));
  const doc = {
    id: uuid(),
    kind,
    title: clip(r.title, 120).trim() || 'Untitled',
    body,
    items: kind === 'note' || kind === 'article' ? [] : items,
    attachments: kind === 'note' ? cleanAttachments(r.attachments) : [],
    createdBy: clip(by, 40) || 'user',
    createdAt: now,
    updatedAt: now,
  };
  if (kind === 'article') doc.articleMeta = cleanArticleMeta(r.articleMeta, body);
  return doc;
}

/**
 * Pull every `MARKER: { ...json... }` block out of an agent reply (balanced-brace scan, string aware).
 * Returns { objects: [parsed...], cleaned: text-without-the-blocks }.
 */
function extractMarked(text, marker) {
  const src = String(text || '');
  const re = new RegExp(`${marker}:\\s*`, 'g');
  const objects = [];
  const cut = [];
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    if (src[start] !== '{') continue;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < src.length; i++) {
      const ch = src[i];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; }
      else if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) { end = i; break; }
    }
    if (end < 0) break;
    try { objects.push(JSON.parse(src.slice(start, end + 1))); cut.push([m.index, end + 1]); } catch { /* ignore malformed block */ }
    re.lastIndex = end + 1;
  }
  let cleaned = '';
  let pos = 0;
  for (const [a, b] of cut) { cleaned += src.slice(pos, a); pos = b; }
  cleaned += src.slice(pos);
  return { objects, cleaned: cleaned.replace(/\n{3,}/g, '\n\n').trim() };
}

/** Validate an agent-supplied proposal. Returns a safe proposal object or null. */
function normalizeProposal(raw) {
  if (!raw || typeof raw !== 'object' || !OPS.includes(raw.op)) return null;
  const p = { op: raw.op, reason: clip(raw.reason, 300).trim(), docId: clip(raw.docId, 64) || null, docTitle: clip(raw.docTitle || raw.title, 120) || null };
  if (raw.op === 'add') {
    const doc = raw.doc && typeof raw.doc === 'object' ? raw.doc : raw;
    p.doc = {
      kind: AGENT_KINDS.includes(doc.kind) ? doc.kind : undefined,
      title: clip(doc.title, 120), body: clip(doc.body, bodyMax(doc.kind)),
      items: (Array.isArray(doc.items) ? doc.items : []).slice(0, 100).map(proposalItem),
    };
    if (doc.kind === 'article') p.doc.articleMeta = doc.articleMeta && typeof doc.articleMeta === 'object' ? doc.articleMeta : undefined;
    if (!p.doc.title.trim() && !p.doc.body.trim() && !p.doc.items.length) return null;
  } else if (raw.op === 'update') {
    const c = raw.changes && typeof raw.changes === 'object' ? raw.changes : {};
    const list = (v) => (Array.isArray(v) ? v.slice(0, 100).map((x) => clip(x, 500)) : []);
    p.changes = {
      title: c.title ? clip(c.title, 120) : undefined,
      // Target kind is unknown here, so allow the article maximum; apply() clamps per kind.
      // appendBody is accepted for every kind but ignored for articles (their body is a JSON string: replace only).
      body: typeof c.body === 'string' ? clip(c.body, ARTICLE_BODY_MAX) : undefined,
      appendBody: typeof c.appendBody === 'string' ? clip(c.appendBody, ARTICLE_BODY_MAX) : undefined,
      addItems: (Array.isArray(c.addItems) ? c.addItems : []).slice(0, 100).map(proposalItem),
      completeItems: list(c.completeItems),
      uncompleteItems: list(c.uncompleteItems),
      removeItems: list(c.removeItems),
      // Edit an existing item in place (keeps its id, done state and assignment): {item:"id or text", text?, description?, priority?, dueAt?, tags?}
      editItems: (Array.isArray(c.editItems) ? c.editItems : []).slice(0, 100).map(editItem).filter(Boolean),
    };
    if (!p.docId && !p.docTitle) return null;
  } else if (!p.docId && !p.docTitle) return null;
  return p;
}

/**
 * Cabinet documents per project folder, kept under one `cabinet` key of the electron-store as
 * { [projectPath]: Doc[] } (whole map read/written at once: project paths contain dots/colons).
 * Doc = { id, kind: 'checklist'|'qa'|'note'|'article', title, body, items: Item[], createdBy, createdAt, updatedAt }
 * Item = { id, text, done, doneAt, dueAt, description, priority: 'low'|'normal'|'high', tags: string[],
 *          assign: { agent, state: 'running'|'finished'|'failed' } | null }
 * Note docs also carry attachments: Attachment[] = { id, name, rel, addedAt } (project-relative file refs; legacy docs lack the field).
 * (items stored before these fields existed lack description/priority/tags; readers must default them)
 * QA docs (user-only, invisible to agents) hold QaItem = { id, text, description, image (project-relative rel | ''), done, doneAt, priority }.
 * Legacy 'reminder' docs are read as 'checklist' (the kind was removed).
 *
 * Storage is async and routed per project: a project bound to a server (storage/bindings.js) reads/writes through
 * ServerCabinetBackend, every other path through LocalCabinetBackend (the electron-store map above). QA docs always
 * stay local. Server docs additionally carry `remoteVersion` (optimistic concurrency). Read-modify-write operations
 * are serialised per project and retried as a whole when the server answers 409 (see storage/retry.js).
 */
class CabinetStore {
  /** opts (optional): { bindings, credentials, client, fetchImpl } — see storage/index.js. No opts = all local. */
  constructor(store, opts) {
    this.store = store;
    this.rt = createRuntime(store, opts);
    this.local = new LocalCabinetBackend(store);
  }

  _backend(p) {
    const b = this.rt.bindings.resolve(p);
    if (b.mode !== 'server') return this.local;
    return new ServerCabinetBackend({ client: this.rt.client, serverUrl: b.serverUrl, projectId: b.projectId, local: this.local });
  }
  _docs(p) { return this._backend(p).load(p); }
  _save(p, docs, prev) { return this._backend(p).save(p, docs, prev); }

  /** Where this project's cabinet actually lives right now: 'local' | 'server' | 'offline' (server bound but unreachable). */
  async source(p) {
    const b = this.rt.bindings.resolve(p);
    if (b.mode !== 'server') return { mode: 'local' };
    try { await this._backend(p).load(p); return { mode: 'server', serverUrl: b.serverUrl }; }
    catch { return { mode: 'offline', serverUrl: b.serverUrl }; }
  }

  /**
   * First share of a folder: copy its existing local docs (not user-only QA, which never leave the machine) to the server
   * project it was just bound to. Per doc and best effort; returns how many could not be copied (e.g. over the server body limit).
   */
  async adoptLocal(p) {
    if (this.rt.bindings.resolve(p).mode !== 'server') return { skipped: 0 };
    const localDocs = (await this.local.load(p)).filter((d) => d.kind !== 'qa');
    let skipped = 0;
    await transaction(this.rt, p, async () => {
      for (const d of localDocs) {
        try {
          const prev = await this._docs(p);
          if (prev.some((x) => x.id === d.id)) continue;
          await this._save(p, [...prev, d], prev);
        } catch { skipped += 1; }
      }
    });
    return { skipped };
  }

  async list(p) { return [...(await this._docs(p))].sort((a, b) => b.updatedAt - a.updatedAt); }

  /** Agent-facing lookup: QA docs are never found. */
  async find(p, idOrTitle, title) {
    const docs = (await this._docs(p)).filter((d) => d.kind !== 'qa');
    if (idOrTitle) {
      const hit = docs.find((d) => d.id === idOrTitle) || (idOrTitle.length >= 6 ? docs.find((d) => d.id.startsWith(idOrTitle)) : null);
      if (hit) return hit;
    }
    const t = norm(title || idOrTitle);
    return t ? docs.find((d) => norm(d.title) === t) || docs.find((d) => norm(d.title).includes(t)) || null : null;
  }

  async create(p, data, by = 'user', canApply) {
    const doc = cleanDoc(data, by);
    // The doc (and its id) is built once, outside the retry: a retried attempt must not create a second copy.
    return transaction(this.rt, p, async () => {
      const prev = await this._docs(p);
      const existing = prev.find((d) => d.id === doc.id);
      if (existing) return existing;
      if (canApply && !canApply()) return null;
      const saved = await this._save(p, [...prev, doc], prev);
      return saved.find((d) => d.id === doc.id);
    });
  }

  _mutate(p, docId, fn, canApply) {
    return transaction(this.rt, p, () => this._mutateOnce(p, docId, fn, canApply));
  }

  async _mutateOnce(p, docId, fn, canApply) {
    let found = null;
    const prev = await this._docs(p);
    const docs = prev.map((d) => {
      if (d.id !== docId) return d;
      found = { ...d, items: d.items.map((i) => ({ ...i })), attachments: (d.attachments || []).map((a) => ({ ...a })) };
      if (d.articleMeta) found.articleMeta = { ...d.articleMeta, keywords: [...(d.articleMeta.keywords || [])] };
      fn(found);
      found.updatedAt = Date.now();
      return found;
    });
    if (!found || (canApply && !canApply())) return null;
    const saved = await this._save(p, docs, prev);
    return saved.find((d) => d.id === docId) || found;
  }

  updateDoc(p, docId, patch = {}) {
    return this._mutate(p, docId, (d) => {
      if (patch.title != null) d.title = clip(patch.title, 120).trim() || d.title;
      if (patch.body != null) d.body = clip(patch.body, bodyMax(d.kind));
      if (d.kind === 'article' && (patch.body != null || patch.articleMeta != null)) d.articleMeta = cleanArticleMeta({ ...(patch.body != null ? {} : d.articleMeta), ...(patch.articleMeta || {}) }, d.body);
    });
  }

  deleteDoc(p, docId) {
    return transaction(this.rt, p, async () => {
      const prev = await this._docs(p);
      await this._save(p, prev.filter((d) => d.id !== docId), prev);
    });
  }

  addItem(p, docId, data) {
    return this._mutate(p, docId, (d) => {
      if (d.kind === 'qa') d.items.push(...cleanQaItems([data]).slice(0, 1));
      else if (d.kind !== 'note') d.items.push(...cleanItems([data]).slice(0, 1));
    });
  }

  updateItem(p, docId, itemId, patch = {}) {
    return this._mutate(p, docId, (d) => {
      const it = d.items.find((i) => i.id === itemId);
      if (!it) return;
      if (patch.text != null) it.text = clip(patch.text, 500).trim() || it.text;
      if (patch.done != null) { it.done = !!patch.done; it.doneAt = it.done ? Date.now() : null; }
      if (d.kind === 'qa') { Object.assign(it, cleanQaFields(patch)); return; }
      if ('dueAt' in patch) it.dueAt = toMs(patch.dueAt);
      Object.assign(it, cleanItemFields(patch));
      if ('assign' in patch) it.assign = patch.assign && patch.assign.agent ? { agent: clip(patch.assign.agent, 40), state: ['running', 'finished', 'failed'].includes(patch.assign.state) ? patch.assign.state : 'running' } : null;
    });
  }

  /** Notes only. Duplicate paths (case-insensitive) are ignored; max MAX_ATTACHMENTS per note. */
  addAttachment(p, docId, data) {
    return this._mutate(p, docId, (d) => {
      if (d.kind !== 'note' || d.attachments.length >= MAX_ATTACHMENTS) return;
      const att = normalizeAttachment(data);
      if (att && !d.attachments.some((x) => x.rel.toLowerCase() === att.rel.toLowerCase())) d.attachments.push(att);
    });
  }

  removeAttachment(p, docId, attachmentId) {
    return this._mutate(p, docId, (d) => { d.attachments = d.attachments.filter((a) => a.id !== attachmentId); });
  }

  deleteItem(p, docId, itemId) {
    return this._mutate(p, docId, (d) => { d.items = d.items.filter((i) => i.id !== itemId); });
  }

  /** What the user will see in the approval dialog for a (validated) proposal. */
  async describe(p, proposal) {
    const target = proposal.op === 'add' ? null : await this.find(p, proposal.docId, proposal.docTitle);
    return { op: proposal.op, reason: proposal.reason, doc: proposal.doc || null, changes: proposal.changes || null, target: target ? { id: target.id, kind: target.kind, title: target.title } : null, missing: proposal.op !== 'add' && !target };
  }

  /** Apply an APPROVED proposal. Returns { ok, message, doc? }. */
  async apply(p, proposal, by, canApply) {
    if (proposal.op === 'add') {
      const doc = await this.create(p, proposal.doc, by, canApply);
      if (!doc) return { ok: false, stopped: true };
      return { ok: true, doc, message: `added “${doc.title}”` };
    }
    const target = await this.find(p, proposal.docId, proposal.docTitle);
    if (canApply && (!canApply() || target?.kind === 'qa' || proposal.op === 'delete')) return { ok: false, stopped: true };
    if (!target) return { ok: false, message: `could not find the document “${proposal.docTitle || proposal.docId}”` };
    if (proposal.op === 'delete') {
      await this.deleteDoc(p, target.id);
      return { ok: true, message: `deleted “${target.title}”` };
    }
    const c = proposal.changes || {};
    const matches = (item, key) => item.id === key || (String(key).length >= 6 && String(item.id).startsWith(key)) // short ids from index({full})
      || norm(item.text) === norm(key) || (norm(key).length >= 4 && norm(item.text).includes(norm(key)));
    const doc = await this._mutate(p, target.id, (d) => {
      if (c.title) d.title = c.title.trim() || d.title;
      if (d.kind === 'article') {
        // article body is a JSON string: replace only, never append
        if (c.body != null) { d.body = clip(c.body, ARTICLE_BODY_MAX); d.articleMeta = cleanArticleMeta(null, d.body); }
        return;
      }
      if (c.body != null) d.body = clip(c.body, bodyMax(d.kind));
      if (c.appendBody) d.body = clip(`${d.body}${d.body ? '\n\n' : ''}${c.appendBody}`, 20000);
      if (d.kind !== 'note') {
        for (const key of c.removeItems || []) d.items = d.items.filter((i) => !matches(i, key));
        for (const key of c.completeItems || []) d.items.forEach((i) => { if (!i.done && matches(i, key)) { i.done = true; i.doneAt = Date.now(); } });
        for (const key of c.uncompleteItems || []) d.items.forEach((i) => { if (i.done && matches(i, key)) { i.done = false; i.doneAt = null; } });
        for (const { item: key, ...fields } of c.editItems || []) {
          const i = d.items.find((x) => matches(x, key)); // first match only: an edit targets one item
          if (i) Object.assign(i, fields);
        }
        d.items.push(...cleanItems(c.addItems || []));
      }
    }, canApply);
    if (!doc) return { ok: false, stopped: !!canApply, message: 'Document unavailable' };
    return { ok: true, doc, message: `updated “${target.title}”` };
  }

  /**
   * Compact index for aminDamon's context (ids are shortened to 8 chars; lookup accepts prefixes).
   * { full: true } (Founder mode): every document and every checklist item, done ones too, each with its short id,
   * so the director can tick, untick, edit and remove any item precisely.
   */
  async index(p, { full = false } = {}) {
    if (full) return this._fullIndex(p);
    const docs = (await this.list(p)).filter((d) => d.kind !== 'qa').slice(0, 6); // QA is user-only: never shown to agents
    if (!docs.length) return '';
    let out = 'Cabinet documents (user-approved notes; only propose changes when the user asks or it is clearly worth remembering):';
    for (const d of docs) {
      const open = d.items.filter((i) => !i.done);
      if (d.kind === 'article') { out += `\n- [${d.id.slice(0, 8)}] article "${clip(d.title, 60)}"`; continue; }
      const head = d.kind === 'note' ? 'note' : `${d.kind} ${d.items.length - open.length}/${d.items.length} done`;
      const tail = open.length ? ` — open: ${open.slice(0, 4).map((i) => clip(i.text, 50)).join(' | ')}` : '';
      out += `\n- [${d.id.slice(0, 8)}] ${head} "${clip(d.title, 60)}"${tail}`;
    }
    return clip(out, 1400);
  }

  async _fullIndex(p) {
    const docs = (await this.list(p)).filter((d) => d.kind !== 'qa').slice(0, 30); // QA is user-only: never shown to agents
    if (!docs.length) return '';
    let out = 'Cabinet documents (user-approved; [doc id] and [item id] are short ids you can use as docId / item keys):';
    for (const d of docs) {
      const done = d.items.filter((i) => i.done).length;
      const head = d.kind === 'checklist' ? `checklist ${done}/${d.items.length} done` : d.kind;
      out += `\n- [${d.id.slice(0, 8)}] ${head} "${clip(d.title, 80)}"`;
      if (d.kind === 'note' && d.body) out += ` — ${clip(d.body.replace(/\s+/g, ' '), 160)}`;
      for (const i of d.kind === 'checklist' ? d.items.slice(0, 60) : []) {
        const extra = [i.priority && i.priority !== 'normal' ? i.priority : '', i.dueAt ? `due ${new Date(i.dueAt).toISOString().slice(0, 16)}` : ''].filter(Boolean).join(', ');
        out += `\n    ${i.done ? '[x]' : '[ ]'} [${String(i.id).slice(0, 8)}] ${clip(i.text, 90)}${extra ? ` (${extra})` : ''}`;
      }
      if (d.kind === 'checklist' && d.items.length > 60) out += `\n    … ${d.items.length - 60} more items`;
    }
    return clip(out, 8000);
  }
}

module.exports = CabinetStore;
module.exports.extractMarked = extractMarked;
module.exports.normalizeProposal = normalizeProposal;
module.exports.normalizeItem = normalizeItem;
module.exports.normalizeAttachment = normalizeAttachment;
module.exports.MAX_ATTACHMENTS = MAX_ATTACHMENTS;
module.exports.cleanItemFields = cleanItemFields;
module.exports.cleanImage = cleanImage;
module.exports.normalizeQaItem = normalizeQaItem;
