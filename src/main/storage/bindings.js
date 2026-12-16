// Binding registry: which project folders are shared through a server.
// store key 'sharedProjects' = { [projectPath]: { serverUrl, projectId, role } } (the whole map is read/written at once:
// project paths contain dots/colons). A path without a binding is a local project (the default, unchanged behaviour).
const ROLES = ['owner', 'editor', 'viewer'];
const KEY = 'sharedProjects';

const normUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

class Bindings {
  constructor(store) { this.store = store; }

  _all() { const v = this.store.get(KEY); return v && typeof v === 'object' ? v : {}; }

  /** { mode: 'local' } or { mode: 'server', serverUrl, projectId, role }. */
  resolve(projectPath) {
    const b = Object.prototype.hasOwnProperty.call(this._all(), projectPath) ? this._all()[projectPath] : null;
    if (!b || !b.serverUrl || !b.projectId) return { mode: 'local' };
    return { mode: 'server', serverUrl: b.serverUrl, projectId: b.projectId, role: b.role };
  }

  /** Bind a project folder to a server project. Replaces an existing binding. Returns the stored binding. */
  bind(projectPath, { serverUrl, projectId, role = 'editor' } = {}) {
    if (!projectPath || typeof projectPath !== 'string') throw new Error('projectPath is required');
    const url = normUrl(serverUrl);
    if (!/^https?:\/\/[^/\s]+/i.test(url)) throw new Error('serverUrl must be an http(s) URL');
    if (!projectId || typeof projectId !== 'string') throw new Error('projectId is required');
    if (!ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(', ')}`);
    const b = { serverUrl: url, projectId, role };
    this.store.set(KEY, { ...this._all(), [projectPath]: b });
    return { ...b };
  }

  /** Back to local. Returns true when a binding existed. Local data is untouched. */
  unbind(projectPath) {
    const all = this._all();
    if (!Object.prototype.hasOwnProperty.call(all, projectPath)) return false;
    const next = { ...all };
    delete next[projectPath];
    this.store.set(KEY, next);
    return true;
  }

  /** Every bound project path. */
  paths() { return Object.keys(this._all()); }
}

module.exports = Bindings;
module.exports.ROLES = ROLES;
module.exports.normUrl = normUrl;
