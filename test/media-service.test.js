'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMediaService } = require('../src/main/media-service');

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
  decryptString: (b) => Buffer.from(String(b).slice(4), 'base64').toString('utf8'),
};
const KEY = 'k'.repeat(40);

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const bytes = (text, type) => new Response(Buffer.from(text), { headers: { 'content-type': type } });

function mk(route = () => json({})) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'damon-media-')));
  const calls = [];
  let record = null;
  const service = createMediaService({
    getRecord: () => record,
    setRecord: (r) => { record = r; },
    safeStorage,
    fetchImpl: async (url, init = {}) => { calls.push({ url: String(url), init }); return route(String(url), init); },
    isProjectRoot: (p) => p === root,
  });
  return { root, calls, service, record: () => record };
}

const pexelsVideo = (link) => ({ id: 7, url: 'https://www.pexels.com/video/city-night-7/', duration: 12, user: { name: 'Ann' }, video_files: [
  { file_type: 'video/mp4', width: 3840, height: 2160, link: 'https://videos.pexels.com/video-files/7/uhd.mp4' },
  { file_type: 'video/mp4', width: 1920, height: 1080, link },
  { file_type: 'video/mp4', width: 640, height: 360, link: 'https://videos.pexels.com/video-files/7/sd.mp4' },
] });

test('keys: stored encrypted, never returned, a rejected key is not saved', async () => {
  const { service, record } = mk((url) => (url.includes('pixabay') ? json({}, 400) : json({})));
  assert.equal((await service.saveKey({ provider: 'pexels', key: KEY })).providers.pexels, true);
  assert.ok(!JSON.stringify(record()).includes(KEY));
  assert.ok(!JSON.stringify(service.status()).includes(KEY));
  assert.equal((await service.saveKey({ provider: 'pixabay', key: KEY })).ok, false);
  assert.equal(service.status().providers.pixabay, false);
  assert.equal((await service.saveKey({ provider: '__proto__', key: KEY })).ok, false);
  assert.equal((await service.saveKey({ provider: 'pexels', key: 'bad key' })).ok, false);
  assert.equal(service.removeKey({ provider: 'pexels' }).providers.pexels, false);
  assert.equal(record(), null);
});

test('keys: an unreachable provider saves the key with a warning', async () => {
  const { service } = mk(() => { throw new Error('offline'); });
  const r = await service.saveKey({ provider: 'freesound', key: KEY });
  assert.equal(r.ok, true);
  assert.match(r.warning, /not verified/);
});

test('download: the file URL comes from the provider by id, lands in assets/ with credits, and is not fetched twice', async () => {
  const link = 'https://videos.pexels.com/video-files/7/hd.mp4';
  const { service, root, calls } = mk((url) => (url.startsWith('https://api.pexels.com') ? json(pexelsVideo(link)) : bytes('MP4DATA', 'video/mp4')));
  await service.saveKey({ provider: 'pexels', key: KEY });
  const args = { provider: 'pexels', type: 'video', id: '7', project: 'promo', url: 'https://evil.example/x.mp4' };
  const r = await service.runTool('stock_download', args, root);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.file, 'marketing/videos/promo/assets/pexels-7.mp4');
  assert.equal(fs.readFileSync(path.join(root, r.file), 'utf8'), 'MP4DATA');
  assert.ok(calls.some((c) => c.url === link), 'the 1080p rendition is chosen');
  assert.ok(!calls.some((c) => c.url.includes('evil.example')));
  assert.equal((await service.runTool('stock_download', args, root)).already, true);
  const credits = JSON.parse(fs.readFileSync(path.join(root, 'marketing/videos/promo/assets/credits.json'), 'utf8'));
  assert.equal(credits.length, 1);
  assert.equal(credits[0].author, 'Ann');
  assert.deepEqual(fs.readdirSync(path.join(root, 'marketing/videos/promo/assets')).sort(), ['credits.json', 'pexels-7.mp4']);
});

test('download: unknown project folder, traversal, foreign host, wrong content and linked folders are refused', async () => {
  let reply = () => bytes('<html>', 'text/html');
  const { service, root } = mk((url) => (url.startsWith('https://api.pexels.com') ? json(pexelsVideo('https://videos.pexels.com/a.mp4')) : reply()));
  await service.saveKey({ provider: 'pexels', key: KEY });
  const args = { provider: 'pexels', type: 'video', id: '7', project: 'promo' };
  assert.equal((await service.runTool('stock_download', args, os.tmpdir())).code, 'UNKNOWN_ROOT');
  for (const project of ['..', '../x', 'a/b', '_kit', '']) assert.equal((await service.runTool('stock_download', { ...args, project }, root)).code, 'BAD_PROJECT', project);
  assert.equal((await service.runTool('stock_download', { ...args, id: '7/../8' }, root)).code, 'BAD_ID');
  assert.equal((await service.runTool('stock_download', args, root)).code, 'BAD_CONTENT');
  assert.deepEqual(fs.readdirSync(path.join(root, 'marketing/videos/promo/assets')), [], 'no partial file stays');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-outside-'));
  fs.symlinkSync(outside, path.join(root, 'marketing/videos/linked'), 'junction');
  reply = () => bytes('MP4', 'video/mp4');
  assert.equal((await service.runTool('stock_download', { ...args, project: 'linked' }, root)).code, 'BAD_PATH');
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('search: Freesound asks for commercial licences only, drops NonCommercial and hides download URLs', async () => {
  const sound = (id, license) => ({ id, name: `s${id}`, username: 'u', license, duration: 40, url: `https://freesound.org/s/${id}/`, previews: { 'preview-hq-mp3': `https://cdn.freesound.org/previews/${id}.mp3` } });
  const { service, root, calls } = mk(() => json({ results: [sound(1, 'https://creativecommons.org/licenses/by/4.0/'), sound(2, 'https://creativecommons.org/licenses/by-nc/4.0/'), sound(3, 'Creative Commons 0')] }));
  await service.saveKey({ provider: 'freesound', key: KEY });
  const r = await service.runTool('stock_search', { type: 'music', query: 'calm piano' }, root);
  assert.deepEqual(r.results.map((x) => [x.id, x.license, x.attributionRequired]), [['1', 'CC BY', true], ['3', 'CC0', false]]);
  assert.ok(r.results.every((x) => !('file' in x)));
  const call = calls[calls.length - 1];
  assert.match(decodeURIComponent(call.url).replace(/\+/g, ' '), /license:\("Creative Commons 0" OR "Attribution"\)/);
  assert.equal(call.init.redirect, 'error');
  assert.equal((await service.runTool('stock_search', { type: 'video', query: 'city' }, root)).code, 'NO_KEY');
});

test('transcribe: only media under marketing/videos; writes captions.json without overwriting', async () => {
  const { service, root, calls } = mk(() => json({ language_code: 'fas', words: [
    { type: 'word', text: 'سلام', start: 0.1, end: 0.5 }, { type: 'spacing', text: ' ', start: 0.5, end: 0.6 }, { type: 'word', text: 'دنیا', start: 0.6, end: 1.0 },
  ] }));
  await service.saveKey({ provider: 'elevenlabs', key: KEY });
  fs.mkdirSync(path.join(root, 'marketing/videos/promo/assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'marketing/videos/promo/assets/voice.mp3'), 'x');
  fs.writeFileSync(path.join(root, 'secret.mp3'), 'x');
  const args = { file: 'marketing/videos/promo/assets/voice.mp3', project: 'promo', language: 'fa' };
  for (const file of ['secret.mp3', 'marketing/videos/../../secret.mp3']) assert.equal((await service.runTool('transcribe_audio', { ...args, file }, root)).code, 'BAD_FILE', file);
  assert.equal(calls.length, 0, 'nothing is uploaded for a refused file');
  const r = await service.runTool('transcribe_audio', args, root);
  assert.equal(r.ok, true, r.error);
  const doc = JSON.parse(fs.readFileSync(path.join(root, r.file), 'utf8'));
  assert.deepEqual(doc.words, [{ text: 'سلام', startMs: 100, endMs: 500 }, { text: 'دنیا', startMs: 600, endMs: 1000 }]);
  assert.equal(calls[0].init.headers['xi-api-key'], KEY);
  assert.equal((await service.runTool('transcribe_audio', args, root)).code, 'EXISTS');
  assert.equal((await service.runTool('transcribe_audio', { ...args, overwrite: true }, root)).ok, true);
});

test('bridge: needs the bearer token; the agent env carries no provider key', async () => {
  const { service, root } = mk();
  const bridge = await service.startBridge();
  try {
    assert.deepEqual(service.agentEnv(), {}, 'nothing without a saved key');
    await service.saveKey({ provider: 'elevenlabs', key: KEY });
    const env = service.agentEnv();
    assert.ok(!JSON.stringify(env).includes(KEY));
    const post = (token) => fetch(`${env.DAMON_MEDIA_URL}/stock_search`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ root, args: { type: 'nope' } }) });
    assert.equal((await post('wrong')).status, 401);
    assert.equal((await (await post(bridge.token)).json()).code, 'BAD_TYPE');
  } finally { service.stop(); }
});
