const fs = require('fs');

/**
 * In-memory front for electron-store: it re-reads and re-parses the whole file on every get, which froze the main
 * process once the file reached several MB. The file is read once (again only when it changed on disk, checked with a
 * cheap stat); changes are written together after `delayMs`. Call flush() when the app quits.
 */
function createCachedStore(underlying, { delayMs = 250, onError = (e) => console.warn('[store] write failed:', e.message) } = {}) {
  let data = null;
  let dirty = false;
  let timer = null;
  let seen = null; // mtime+size of the file as we last read or wrote it
  const signature = () => {
    if (!underlying.path) return null;
    try { const st = fs.statSync(underlying.path); return `${st.mtimeMs}:${st.size}`; } catch { return null; }
  };
  const load = () => {
    if (data && dirty) return data; // our pending changes win
    const now = signature();
    if (!data || now !== seen) { data = underlying.store; seen = now; }
    return data;
  };
  const parts = (k) => String(k).split('.');
  const lookup = (k) => {
    let v = load();
    for (const p of parts(k)) {
      if (v == null || typeof v !== 'object') return undefined;
      v = v[p];
    }
    return v;
  };
  const put = (k, value) => {
    const json = JSON.stringify(value);
    if (json === undefined) throw new TypeError(`Cannot store a value of type ${typeof value} at "${k}"`);
    const keys = parts(k);
    let o = load();
    for (const p of keys.slice(0, -1)) {
      if (o[p] == null || typeof o[p] !== 'object') o[p] = {};
      o = o[p];
    }
    o[keys[keys.length - 1]] = JSON.parse(json);
    dirty = true; // before the next load(), which would otherwise drop it for a newer file
  };

  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty) return;
    try {
      underlying.store = data;
      dirty = false;
      seen = signature();
    } catch (err) {
      onError(err);
      schedule();
    }
  };
  // Not restarted by later changes, so a steady stream of them cannot postpone the write for ever.
  function schedule() {
    dirty = true;
    if (!timer) timer = setTimeout(flush, delayMs);
  }

  return {
    get(k, def) {
      const v = lookup(k);
      if (v === undefined) return def;
      return v !== null && typeof v === 'object' ? structuredClone(v) : v;
    },
    set(k, value) {
      if (k && typeof k === 'object') for (const [kk, vv] of Object.entries(k)) put(kk, vv);
      else put(k, value);
      schedule();
    },
    delete(k) {
      const keys = parts(k);
      const parent = keys.length > 1 ? lookup(keys.slice(0, -1).join('.')) : load();
      if (parent && typeof parent === 'object') { delete parent[keys[keys.length - 1]]; schedule(); }
    },
    has: (k) => lookup(k) !== undefined,
    flush,
  };
}

module.exports = { createCachedStore };
