'use strict';
/**
 * Stock media (Pexels, Pixabay, Freesound) and speech-to-text (ElevenLabs) for the video agent. Runs in the MAIN
 * process (behind media-service.js's local bridge), so the API keys never reach an agent process.
 *
 * Safety rules:
 *   - downloads are addressed by {provider, id}: the file URL is looked up from the provider's API here, never taken
 *     from the caller, and must be https on that provider's own media host;
 *   - everything is written inside <project>/marketing/videos/, never through a symlink/junction, never overwriting a
 *     stock file;
 *   - API requests refuse redirects, so a key is never forwarded to another host.
 */
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');

const MEDIA_HOSTS = {
  pexels: ['images.pexels.com', 'videos.pexels.com'],
  pixabay: ['pixabay.com', 'cdn.pixabay.com'],
  freesound: ['freesound.org', 'cdn.freesound.org'],
};
const TYPE_PROVIDERS = { video: ['pexels', 'pixabay'], photo: ['pexels', 'pixabay'], music: ['freesound'], sfx: ['freesound'] };
const LICENSES = {
  pexels: { license: 'Pexels License', attributionRequired: false },
  pixabay: { license: 'Pixabay Content License', attributionRequired: false },
};
const MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024;
const MAX_AUDIO_UPLOAD_BYTES = 500 * 1024 * 1024;
const API_TIMEOUT_MS = 30 * 1000;
const DOWNLOAD_TIMEOUT_MS = 240 * 1000;
const STT_TIMEOUT_MS = 270 * 1000; // just under the MCP forwarder's 300 s fetch limit
const STT_MODEL = 'scribe_v2';
const STT_EXT = /\.(mp3|wav|m4a|aac|ogg|opus|flac|mp4|mov|webm|mkv)$/i;
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ID_RE = /^\d{1,15}$/;
const SHORT_SIDE_TARGET = 1080;

class MediaError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new MediaError(code, message); };

const orientationOf = (w, h) => (!w || !h ? null : w > h * 1.1 ? 'landscape' : h > w * 1.1 ? 'portrait' : 'square');
const clampInt = (v, min, max, dflt) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Math.round(Number(v)))) : dflt);

function allowedMediaUrl(provider, url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.port && MEDIA_HOSTS[provider].includes(u.hostname);
  } catch { return false; }
}

/** Smallest rendition whose shorter side reaches 1080 px, otherwise the largest one. */
function pickRendition(list) {
  const sorted = list.filter((f) => f && f.url).sort((a, b) => (a.width || 0) * (a.height || 0) - (b.width || 0) * (b.height || 0));
  return sorted.find((f) => Math.min(f.width || 0, f.height || 0) >= SHORT_SIDE_TARGET) || sorted[sorted.length - 1] || null;
}

function freesoundLicense(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('zero') || s.includes('creative commons 0')) return { license: 'CC0', attributionRequired: false, commercialOk: true };
  if (s.includes('by-nc') || s.includes('noncommercial')) return { license: 'CC BY-NC', attributionRequired: true, commercialOk: false };
  if (s.includes('/by/') || s === 'attribution') return { license: 'CC BY', attributionRequired: true, commercialOk: true };
  return { license: String(raw || 'unknown').slice(0, 120), attributionRequired: true, commercialOk: false };
}

// ---------------------------------------------------------------- provider responses -> one item shape
// item = { provider, id, type, title, author, pageUrl, width?, height?, duration?, license, attributionRequired, file }
// `file` = the download URL (stripped from search results).

const MAP = {
  pexels: {
    video: (v) => {
      const best = pickRendition((v.video_files || []).filter((f) => f.file_type === 'video/mp4' && allowedMediaUrl('pexels', f.link)).map((f) => ({ url: f.link, width: f.width, height: f.height })));
      return best && { provider: 'pexels', id: String(v.id), type: 'video', title: slugTitle(v.url), author: v.user && v.user.name, pageUrl: v.url, width: best.width, height: best.height, duration: v.duration, ...LICENSES.pexels, file: best.url };
    },
    photo: (p) => {
      const url = p.src && (p.src.large2x || p.src.original);
      return url && { provider: 'pexels', id: String(p.id), type: 'photo', title: p.alt || slugTitle(p.url), author: p.photographer, pageUrl: p.url, width: p.width, height: p.height, ...LICENSES.pexels, file: url };
    },
  },
  pixabay: {
    video: (v) => {
      const best = pickRendition(Object.values(v.videos || {}).filter((f) => f && f.url && allowedMediaUrl('pixabay', f.url)));
      return best && { provider: 'pixabay', id: String(v.id), type: 'video', title: v.tags, author: v.user, pageUrl: v.pageURL, width: best.width, height: best.height, duration: v.duration, ...LICENSES.pixabay, file: best.url };
    },
    photo: (p) => {
      const url = p.largeImageURL || p.webformatURL;
      return url && { provider: 'pixabay', id: String(p.id), type: 'photo', title: p.tags, author: p.user, pageUrl: p.pageURL, width: p.imageWidth, height: p.imageHeight, ...LICENSES.pixabay, file: url };
    },
  },
  freesound: {
    audio: (s, type) => {
      const url = s.previews && (s.previews['preview-hq-mp3'] || s.previews['preview-lq-mp3']);
      const lic = freesoundLicense(s.license);
      return url && { provider: 'freesound', id: String(s.id), type, title: s.name, author: s.username, pageUrl: s.url, duration: s.duration, ...lic, file: url };
    },
  },
};

function slugTitle(url) {
  const parts = String(url || '').split('/').filter(Boolean);
  return (parts[parts.length - 1] || '').replace(/-\d+$/, '').replace(/-/g, ' ');
}

const FREESOUND_FIELDS = 'id,name,username,license,duration,previews,url';

function createMediaTools({ getKey, fetchImpl = fetch, now = () => new Date() }) {
  const keyOf = (provider) => getKey(provider) || fail('NO_KEY', `No ${provider} API key is saved. The user adds it in Video profile -> MCP -> Stock media & captions.`);

  async function apiJson(provider, url, headers = {}) {
    let res;
    try {
      res = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    } catch (e) {
      // Never echo the URL: Pixabay carries the key in the query string.
      fail('NETWORK', `Could not reach ${provider} (${e.name === 'TimeoutError' ? 'timed out' : 'network error'}).`);
    }
    if (res.status === 401 || res.status === 403) fail('KEY_REJECTED', `${provider} rejected the saved API key (HTTP ${res.status}).`);
    if (res.status === 429) fail('RATE_LIMIT', `${provider} rate limit reached. Wait before searching again.`);
    if (res.status === 404) fail('NOT_FOUND', `${provider} has no item with that id.`);
    if (!res.ok) fail(`HTTP_${res.status}`, `${provider} API error (HTTP ${res.status}).`);
    try { return await res.json(); } catch { return fail('BAD_REPLY', `${provider} sent an unreadable reply.`); }
  }

  async function searchOne(provider, q) {
    const key = keyOf(provider);
    const { type, query, orientation, perPage, minDuration, maxDuration } = q;
    if (provider === 'pexels') {
      const p = new URLSearchParams({ query, per_page: String(perPage) });
      if (orientation) p.set('orientation', orientation);
      const base = type === 'video' ? 'https://api.pexels.com/v1/videos/search' : 'https://api.pexels.com/v1/search';
      const j = await apiJson(provider, `${base}?${p}`, { Authorization: key });
      return (type === 'video' ? j.videos || [] : j.photos || []).map(MAP.pexels[type]);
    }
    if (provider === 'pixabay') {
      // per_page minimum is 3; the video API has no orientation parameter, so over-fetch and filter here.
      const p = new URLSearchParams({ key, q: query.slice(0, 100), safesearch: 'true', per_page: String(orientation ? 50 : Math.max(3, perPage)) });
      if (type === 'photo') {
        p.set('image_type', 'photo');
        if (orientation === 'landscape') p.set('orientation', 'horizontal');
        if (orientation === 'portrait') p.set('orientation', 'vertical');
      }
      const j = await apiJson(provider, `https://pixabay.com/api/${type === 'video' ? 'videos/' : ''}?${p}`);
      return (j.hits || []).map(MAP.pixabay[type]);
    }
    // freesound: commercial-use licences only (marketing videos), NonCommercial is excluded at the source
    const min = clampInt(minDuration, 0, 3600, type === 'music' ? 15 : 0);
    const max = clampInt(maxDuration, 1, 3600, type === 'music' ? 600 : 15);
    const p = new URLSearchParams({
      query, page_size: String(perPage), fields: FREESOUND_FIELDS,
      filter: `license:("Creative Commons 0" OR "Attribution") duration:[${min} TO ${max}]`,
    });
    const j = await apiJson(provider, `https://freesound.org/apiv2/search/?${p}`, { Authorization: `Token ${key}` });
    return (j.results || []).map((s) => MAP.freesound.audio(s, type)).filter((s) => s && s.commercialOk);
  }

  async function search(args = {}) {
    const type = String(args.type || '');
    const providers = TYPE_PROVIDERS[type] || fail('BAD_TYPE', 'type must be video, photo, music or sfx.');
    const query = String(args.query || '').trim().slice(0, 200);
    if (!query) fail('BAD_QUERY', 'query is required (use short English keywords).');
    const orientation = ['landscape', 'portrait', 'square'].includes(args.orientation) ? args.orientation : null;
    const perPage = clampInt(args.per_page, 1, 15, 5);
    const wanted = args.provider ? providers.filter((p) => p === args.provider) : providers.filter((p) => getKey(p));
    if (args.provider && !wanted.length) fail('BAD_PROVIDER', `${args.provider} does not offer ${type}. Use ${providers.join(' or ')}.`);
    if (!wanted.length) keyOf(providers[0]);
    const q = { type, query, orientation, perPage, minDuration: args.min_duration, maxDuration: args.max_duration };
    const results = [];
    const errors = [];
    for (const provider of wanted) {
      try {
        let items = (await searchOne(provider, q)).filter(Boolean);
        if (orientation && (type === 'video' || type === 'photo')) items = items.filter((i) => !i.width || orientationOf(i.width, i.height) === orientation);
        results.push(...items.slice(0, perPage).map(({ file, commercialOk, ...rest }) => ({ ...rest, title: String(rest.title || '').slice(0, 100) })));
      } catch (e) {
        if (wanted.length === 1) throw e;
        errors.push({ provider, code: e.code || 'ERROR', error: e.message });
      }
    }
    return { ok: results.length > 0 || errors.length < wanted.length, results, ...(errors.length ? { errors } : {}) };
  }

  async function resolveItem(provider, type, id) {
    const key = keyOf(provider);
    let item = null;
    if (provider === 'pexels') {
      const url = type === 'video' ? `https://api.pexels.com/v1/videos/videos/${id}` : `https://api.pexels.com/v1/photos/${id}`;
      item = MAP.pexels[type](await apiJson(provider, url, { Authorization: key }));
    } else if (provider === 'pixabay') {
      const p = new URLSearchParams({ key, id });
      const j = await apiJson(provider, `https://pixabay.com/api/${type === 'video' ? 'videos/' : ''}?${p}`);
      item = (j.hits || []).length ? MAP.pixabay[type](j.hits[0]) : null;
    } else {
      const j = await apiJson(provider, `https://freesound.org/apiv2/sounds/${id}/?fields=${FREESOUND_FIELDS}`, { Authorization: `Token ${key}` });
      item = MAP.freesound.audio(j, type);
      if (item && !item.commercialOk) fail('LICENSE', `This sound is licensed ${item.license}: not usable in a commercial video.`);
    }
    return item || fail('NOT_FOUND', `${provider} has no downloadable ${type} with id ${id}.`);
  }

  /** <realRoot>/<parts...>, created segment by segment; any symlink or junction on the way is refused. */
  function safeDir(root, parts) {
    let dir = fs.realpathSync.native(root);
    for (const part of parts) {
      dir = path.join(dir, part);
      let st = null;
      try { st = fs.lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (!st) fs.mkdirSync(dir);
      else if (st.isSymbolicLink() || !st.isDirectory()) fail('BAD_PATH', `${parts.join('/')} must be a normal folder (no links).`);
    }
    return dir;
  }

  const checkProject = (project) => (typeof project === 'string' && PROJECT_RE.test(project) ? project
    : fail('BAD_PROJECT', 'project must be the video folder name under marketing/videos/ (letters, digits, - and _).'));

  async function fetchToFile(provider, url, type, target) {
    if (!allowedMediaUrl(provider, url)) fail('BAD_HOST', `${provider} returned a file on an unexpected host.`);
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const tmp = `${target}.part-${randomBytes(4).toString('hex')}`;
    let fd = null;
    try {
      const res = await fetchImpl(url, { signal });
      if (!res.ok) fail(`HTTP_${res.status}`, `Download failed (HTTP ${res.status}).`);
      const mime = String(res.headers.get('content-type') || '').toLowerCase();
      const wanted = type === 'video' ? /^(video\/|application\/octet-stream|binary\/octet-stream)/ : type === 'photo' ? /^image\/(jpeg|png|webp)/ : /^(audio\/|application\/octet-stream|binary\/octet-stream)/;
      if (!wanted.test(mime)) fail('BAD_CONTENT', `The download is not a ${type} file (${mime.slice(0, 60) || 'no content type'}).`);
      if (Number(res.headers.get('content-length')) > MAX_DOWNLOAD_BYTES) fail('TOO_LARGE', 'The file is larger than 250 MB.');
      fd = fs.openSync(tmp, 'wx');
      let total = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_DOWNLOAD_BYTES) { reader.cancel().catch(() => {}); fail('TOO_LARGE', 'The file is larger than 250 MB.'); }
        fs.writeSync(fd, value);
      }
      if (!total) fail('BAD_CONTENT', 'The download is empty.');
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, target);
      return total;
    } catch (e) {
      if (e instanceof MediaError) throw e;
      return fail('NETWORK', `Download from ${provider} failed (${e.name === 'TimeoutError' ? 'timed out' : e.code || 'network error'}).`);
    } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
      try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    }
  }

  /** assets/credits.json: one entry per downloaded file (attribution for the report and the end card). */
  function addCredit(dir, entry) {
    const file = path.join(dir, 'credits.json');
    let list = [];
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile()) fail('BAD_PATH', 'assets/credits.json is not a normal file.');
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) list = parsed;
    } catch (e) {
      if (e instanceof MediaError) throw e;
      if (e.code !== 'ENOENT') fs.renameSync(file, `${file}.bak-${Date.now()}`); // unreadable: keep it aside
    }
    if (list.some((c) => c && c.file === entry.file)) return;
    const tmp = `${file}.part-${randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify([...list, entry], null, 2), { flag: 'wx' });
    fs.renameSync(tmp, file);
  }

  async function download(args = {}, root) {
    const provider = String(args.provider || '');
    const type = String(args.type || '');
    if (!(TYPE_PROVIDERS[type] || []).includes(provider)) fail('BAD_PROVIDER', 'Use the provider and type exactly as stock_search returned them.');
    const id = String(args.id || '');
    if (!ID_RE.test(id)) fail('BAD_ID', 'id must be the numeric id from stock_search.');
    const project = checkProject(args.project);
    const item = await resolveItem(provider, type, id);
    const fallback = type === 'video' ? 'mp4' : type === 'photo' ? 'jpg' : 'mp3';
    const found = /\.(mp4|mov|webm|jpe?g|png|webp|mp3|ogg)$/i.exec(new URL(item.file).pathname);
    const name = `${provider}-${id}.${found ? found[1].toLowerCase() : fallback}`;
    const dir = safeDir(root, ['marketing', 'videos', project, 'assets']);
    const target = path.join(dir, name);
    let already = false;
    try { already = fs.lstatSync(target).isFile() || fail('BAD_PATH', `${name} exists and is not a normal file.`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const bytes = already ? fs.statSync(target).size : await fetchToFile(provider, item.file, type, target);
    addCredit(dir, {
      file: name, provider, id, type, title: item.title, author: item.author, pageUrl: item.pageUrl,
      license: item.license, attributionRequired: !!item.attributionRequired, downloadedAt: now().toISOString(),
    });
    return {
      ok: true, already, file: `marketing/videos/${project}/assets/${name}`, staticFile: name, bytes,
      width: item.width, height: item.height, duration: item.duration,
      license: item.license, attributionRequired: !!item.attributionRequired, author: item.author, pageUrl: item.pageUrl,
    };
  }

  async function transcribe(args = {}, root) {
    const key = keyOf('elevenlabs');
    const project = checkProject(args.project);
    const rel = String(args.file || '');
    if (!rel || !STT_EXT.test(rel)) fail('BAD_FILE', 'file must be an audio or video file under marketing/videos/.');
    const realRoot = fs.realpathSync.native(root);
    let real;
    try { real = fs.realpathSync.native(path.resolve(realRoot, rel)); } catch { fail('BAD_FILE', `File not found: ${rel}`); }
    const inside = path.relative(path.join(realRoot, 'marketing', 'videos'), real);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !STT_EXT.test(real)) fail('BAD_FILE', 'Only media inside marketing/videos/ can be transcribed (copy it into the video\'s assets folder first).');
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > MAX_AUDIO_UPLOAD_BYTES) fail('BAD_FILE', 'The file must be a normal file of at most 500 MB.');
    const language = args.language ? String(args.language).toLowerCase() : '';
    if (language && !/^[a-z]{2,3}$/.test(language)) fail('BAD_LANGUAGE', 'language must be an ISO code such as fa or en.');
    const outDir = safeDir(root, ['marketing', 'videos', '_kit', 'src', project]);
    const out = path.join(outDir, 'captions.json');
    const relOut = `marketing/videos/_kit/src/${project}/captions.json`;
    let exists = false;
    try { const o = fs.lstatSync(out); if (!o.isFile()) fail('BAD_PATH', `${relOut} is not a normal file.`); exists = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (exists && args.overwrite !== true) fail('EXISTS', `${relOut} already exists (it may hold manual fixes). Pass overwrite: true to replace it.`);

    const form = new FormData();
    form.set('model_id', STT_MODEL);
    form.set('timestamps_granularity', 'word');
    form.set('tag_audio_events', 'false');
    if (language) form.set('language_code', language);
    form.set('file', new Blob([fs.readFileSync(real)]), path.basename(real));
    let res;
    try {
      res = await fetchImpl('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': key }, body: form, redirect: 'error', signal: AbortSignal.timeout(STT_TIMEOUT_MS) });
    } catch (e) { fail('NETWORK', `Could not reach ElevenLabs (${e.name === 'TimeoutError' ? 'timed out' : 'network error'}).`); }
    if (res.status === 401 || res.status === 403) fail('KEY_REJECTED', 'ElevenLabs rejected the API key (it needs the speech-to-text permission).');
    if (!res.ok) {
      let detail = '';
      try { detail = JSON.stringify((await res.json()).detail || '').slice(0, 200); } catch { /* no body */ }
      fail(`HTTP_${res.status}`, `ElevenLabs transcription failed (HTTP ${res.status}) ${detail}`.trim());
    }
    const j = await res.json();
    const words = (j.words || [])
      .filter((w) => w && w.type === 'word' && String(w.text || '').trim() && Number.isFinite(w.start) && Number.isFinite(w.end))
      .map((w) => ({ text: String(w.text).trim(), startMs: Math.round(w.start * 1000), endMs: Math.round(w.end * 1000) }));
    if (!words.length) fail('NO_SPEECH', 'No spoken words were found in this file.');
    const doc = { version: 1, engine: 'elevenlabs', language: j.language_code || language || null, words };
    const tmp = `${out}.part-${randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), { flag: 'wx' });
    fs.renameSync(tmp, out);
    return { ok: true, file: relOut, words: words.length, language: doc.language, durationMs: words[words.length - 1].endMs, preview: words.map((w) => w.text).join(' ').slice(0, 600) };
  }

  return { search, download, transcribe };
}

module.exports = { createMediaTools, MediaError, allowedMediaUrl, pickRendition, freesoundLicense, MEDIA_HOSTS };
