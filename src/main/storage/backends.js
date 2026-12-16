// Storage backends. Interface (per domain): load(p) -> Promise<Item[]>, save(p, next, prev) -> Promise<Item[]>.
//   Local*  : the electron-store maps exactly as before ({ [projectPath]: Item[] } under 'cabinet').
//   Server* : one server row per cabinet doc, through ServerClient. Rows carry `remoteVersion` (optimistic
//             concurrency); a stale write surfaces as ConflictError and the store retries the whole operation.
// Cabinet 'qa' docs are user-only: ServerCabinetBackend never sends them, they stay in the local store.

// ── local ──
class LocalCabinetBackend {
  constructor(store) { this.store = store; }
  _all() { return this.store.get('cabinet') || {}; }
  async load(p) { return (this._all()[p] || []).map((d) => (d.kind === 'reminder' ? { ...d, kind: 'checklist' } : d)); }
  async save(p, next) { this.store.set('cabinet', { ...this._all(), [p]: next }); return next; }
  /** Project paths that have local data. */
  keys() { return Object.keys(this._all()); }
}

// ── mappers (local item <-> server row) ──
const CAB_COLUMNS = ['id', 'kind', 'title', 'body', 'items', 'updatedAt', 'remoteVersion'];

/** Local doc -> request body { id, kind, title, body, items, meta }. Everything else (createdBy, createdAt, attachments, articleMeta) goes to `meta`. */
function cabinetToRemote(doc) {
  const meta = {};
  for (const [k, v] of Object.entries(doc)) if (!CAB_COLUMNS.includes(k)) meta[k] = v;
  return { id: doc.id, kind: doc.kind, title: doc.title, body: doc.body || '', items: doc.items || [], meta };
}
/** Server row -> local doc (carries remoteVersion). */
function cabinetFromRemote(row) {
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  return {
    id: row.id, kind: row.kind, title: row.title, body: row.body, items: row.items || [],
    ...meta,
    createdBy: meta.createdBy || 'user',
    createdAt: meta.createdAt != null ? meta.createdAt : row.createdAt,
    updatedAt: row.updatedAt,
    remoteVersion: row.version,
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Shared server sync: diff next vs prev by id -> create / patch / delete rows. Returns next with server-assigned
 * fields (remoteVersion, updatedAt) merged in. Not atomic across rows: callers retry the whole operation on CONFLICT.
 */
async function syncRows({ client, serverUrl, projectId, kind, toRemote, fromRemote, next, prev }) {
  const prevById = new Map(prev.map((d) => [d.id, d]));
  const nextIds = new Set(next.map((d) => d.id));
  const result = [];
  for (const doc of next) {
    const old = prevById.get(doc.id);
    if (!old) {
      result.push(fromRemote(await client.create(serverUrl, kind, projectId, toRemote(doc))));
    } else if (same(toRemote(doc), toRemote(old))) {
      result.push(doc);
    } else {
      const { id, ...body } = toRemote(doc);
      result.push(fromRemote(await client.patch(serverUrl, kind, projectId, id, { ...body, version: old.remoteVersion })));
    }
  }
  for (const old of prev) if (!nextIds.has(old.id)) await client.remove(serverUrl, kind, projectId, old.id);
  return result;
}

// ── server ──
class ServerCabinetBackend {
  /** local: the LocalCabinetBackend that keeps the user-only QA docs of this project. */
  constructor({ client, serverUrl, projectId, local }) { Object.assign(this, { client, serverUrl, projectId, local }); }

  async load(p) {
    const rows = await this.client.list(this.serverUrl, 'cabinet', this.projectId);
    const qa = (await this.local.load(p)).filter((d) => d.kind === 'qa');
    return [...rows.filter((r) => r.kind !== 'qa').map(cabinetFromRemote), ...qa];
  }

  async save(p, next, prev) {
    if (!prev) prev = await this.load(p);
    const isQa = (d) => d.kind === 'qa';
    const qaNext = next.filter(isQa);
    if (!same(qaNext, prev.filter(isQa))) await this.local.save(p, qaNext);
    const remote = await syncRows({
      client: this.client, serverUrl: this.serverUrl, projectId: this.projectId, kind: 'cabinet',
      toRemote: cabinetToRemote, fromRemote: cabinetFromRemote, next: next.filter((d) => !isQa(d)), prev: prev.filter((d) => !isQa(d)),
    });
    const byId = new Map(remote.map((d) => [d.id, d]));
    return next.map((d) => (isQa(d) ? d : byId.get(d.id)));
  }
}

module.exports = {
  LocalCabinetBackend, ServerCabinetBackend,
  cabinetToRemote, cabinetFromRemote,
};
