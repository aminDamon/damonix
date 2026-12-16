#!/usr/bin/env node
'use strict';
/**
 * Minimal stdio MCP server for the video agent: stock footage / photos / music and word-timed transcription.
 * It only forwards to the Damonix media bridge (src/main/media-service.js); the provider API keys stay in the app.
 * Reads DAMON_MEDIA_URL / DAMON_MEDIA_TOKEN from its environment and the project folder from `--root <dir>`.
 * Newline-delimited JSON-RPC 2.0, no dependencies. Run with ELECTRON_RUN_AS_NODE=1 under Electron.
 */
const rootArg = process.argv.indexOf('--root');
const ROOT = rootArg > 0 && process.argv[rootArg + 1] ? process.argv[rootArg + 1] : process.cwd();

const TYPE = { type: 'string', enum: ['video', 'photo', 'music', 'sfx'] };
const PROJECT = { type: 'string', description: 'Video folder name under marketing/videos/ (letters, digits, - and _)' };

const TOOLS = [
  {
    name: 'stock_search',
    description: 'Search free stock media: video/photo (Pexels, Pixabay), music/sfx (Freesound, commercial-use licences only). Use short English keywords. Only providers with a saved API key are searched.',
    inputSchema: {
      type: 'object',
      properties: {
        type: TYPE,
        query: { type: 'string', description: 'English keywords, e.g. "city night traffic"' },
        orientation: { type: 'string', enum: ['landscape', 'portrait', 'square'], description: 'video/photo: match the output frame' },
        provider: { type: 'string', enum: ['pexels', 'pixabay', 'freesound'], description: 'Optional: one provider only' },
        per_page: { type: 'number', description: 'Results per provider (1-15, default 5)' },
        min_duration: { type: 'number', description: 'music/sfx: seconds' },
        max_duration: { type: 'number', description: 'music/sfx: seconds' },
      },
      required: ['type', 'query'],
    },
  },
  {
    name: 'stock_download',
    description: 'Download one search result into marketing/videos/<project>/assets/ and record its attribution in assets/credits.json. Use provider, type and id exactly as stock_search returned them.',
    inputSchema: {
      type: 'object',
      properties: { provider: { type: 'string', enum: ['pexels', 'pixabay', 'freesound'] }, type: TYPE, id: { type: 'string' }, project: PROJECT },
      required: ['provider', 'type', 'id', 'project'],
    },
  },
  {
    name: 'transcribe_audio',
    description: 'Word-timed transcription with ElevenLabs speech-to-text (uploads the file to ElevenLabs and uses the user\'s credits). Writes marketing/videos/_kit/src/<project>/captions.json for the kit CaptionTrack.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Project-relative path of an audio/video file under marketing/videos/' },
        project: PROJECT,
        language: { type: 'string', description: 'ISO code, e.g. fa or en (recommended)' },
        overwrite: { type: 'boolean', description: 'Replace an existing captions.json' },
      },
      required: ['file', 'project'],
    },
  },
];

async function callBridge(tool, args) {
  const url = process.env.DAMON_MEDIA_URL;
  const token = process.env.DAMON_MEDIA_TOKEN;
  if (!url || !token) return { ok: false, code: 'NOT_CONNECTED', error: 'No stock media key is saved, or the app bridge is unavailable. Add a key in Video profile -> MCP -> Stock media & captions, then start a new video chat.' };
  try {
    const res = await fetch(`${url}/${tool}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ root: ROOT, args: args || {} }) });
    return await res.json();
  } catch (e) { return { ok: false, code: 'BRIDGE_ERROR', error: e.message }; }
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'damon-media', version: '1.0.0' } } });
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === (params && params.name));
    if (!tool) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } });
    const r = await callBridge(tool.name, params.arguments);
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r) }], isError: !!r && r.ok === false } });
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
}

let buf = '';
process.stdin.setEncoding('utf8'); // keeps multi-byte (Persian) characters intact across chunks
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)).catch(() => {}); } catch { /* ignore malformed */ }
  }
});
process.stdin.on('end', () => process.exit(0));
