// Minimal HTTP client for the Damon server's cabinet API.
const { normUrl } = require('./bindings');

class ServerError extends Error {
  constructor(status, message, current) { super(message); this.name = 'ServerError'; this.status = status; if (current) this.current = current; }
}
/** 409 (stale version / id taken) or the row vanished (404 on patch). The store retries the whole operation on this. */
class ConflictError extends ServerError {
  constructor(message, current) { super(409, message, current); this.name = 'ConflictError'; this.code = 'CONFLICT'; }
}

const RES = {
  cabinet: { path: 'cabinet', list: 'docs', item: 'doc' },
};

class ServerClient {
  /** credentials: { get(serverUrl) -> { serverUrl, token } }. fetchImpl is injectable for tests. */
  constructor({ credentials, fetchImpl } = {}) {
    this.credentials = credentials;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  }

  async request(serverUrl, method, path, body) {
    const { serverUrl: base, token } = await this.credentials.get(normUrl(serverUrl));
    const res = await this.fetch(`${normUrl(base)}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty / non-JSON body */ }
    if (res.status >= 200 && res.status < 300) return json || {};
    const msg = (json && json.error) || `server returned ${res.status}`;
    if (res.status === 409) throw new ConflictError(msg, json && json.current);
    throw new ServerError(res.status, msg);
  }

  async list(serverUrl, kind, projectId) {
    const r = RES[kind];
    return (await this.request(serverUrl, 'GET', `/projects/${encodeURIComponent(projectId)}/${r.path}`))[r.list] || [];
  }
  async create(serverUrl, kind, projectId, body) {
    const r = RES[kind];
    return (await this.request(serverUrl, 'POST', `/projects/${encodeURIComponent(projectId)}/${r.path}`, body))[r.item];
  }
  async patch(serverUrl, kind, projectId, id, body) {
    const r = RES[kind];
    try {
      return (await this.request(serverUrl, 'PATCH', `/projects/${encodeURIComponent(projectId)}/${r.path}/${encodeURIComponent(id)}`, body))[r.item];
    } catch (err) {
      if (err instanceof ServerError && err.status === 404) throw new ConflictError('document no longer exists');
      throw err;
    }
  }
  async remove(serverUrl, kind, projectId, id) {
    const r = RES[kind];
    try { await this.request(serverUrl, 'DELETE', `/projects/${encodeURIComponent(projectId)}/${r.path}/${encodeURIComponent(id)}`); } catch (err) {
      if (!(err instanceof ServerError && err.status === 404)) throw err; // already gone = deleted
    }
  }
}

module.exports = { ServerClient, ServerError, ConflictError };
